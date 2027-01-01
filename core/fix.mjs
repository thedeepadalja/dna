/**
 * Issue #369 — `dna check --fix`: rewrite the findings that have exactly ONE exact token answer.
 *
 * What is rewritten (founder decision 2026-10-24, exact matches only):
 *   - a `prefer-token-class` arbitrary colour class whose value one palette token holds:
 *     `bg-[#2f79da]` → `bg-border-info` (variants and an opacity modifier kept:
 *     `hover:bg-[#2f79da]/50` → `hover:bg-border-info/50`);
 *   - a `prefer-token` CSS declaration whose WHOLE value is a colour literal one palette token
 *     holds, declared as a CSS custom property: `color: #2f79da` → `color: var(--border-info)`.
 *     (`prefer-token` is `off` by default: with it off there is no such finding to fix.)
 *
 * A finding is rewritten only when every one of these holds; otherwise it is listed, once,
 * with the reason (`NOT_FIXED`), and nothing about it is written:
 *   - one token holds the value (#408 — several holders: the human chooses);
 *   - the token is one the CODE declares — a CSS custom property, a theme colour, a DTCG
 *     palette token (`model.declaredColorNames`) — never a display name `dna start` gave an
 *     observed colour (packages/dna/CLAUDE.md: a synthetic name is not a codebase identifier);
 *   - its identity entry is `from: code` (a value kept by hand may differ from the code);
 *   - every definition of the custom property of that name is written as this colour (a token
 *     that is another colour under `.dark` or another scope would change what renders there; a
 *     definition dna does not read as a colour, such as a bare channel triple, is named as such);
 *   - #497, for a `var(--x)` rewrite only: `--x` is defined where the declaration is — on `:root`,
 *     `html`, in `@theme`, or in the declaration's own scope — not only under another selector or
 *     only in a dark theme (`scoped-definition`); no file in scope sets `--x` at runtime
 *     (`setProperty`, a `style` attribute or object, a `<style>` block: `runtime-override`); and
 *     an in-scope stylesheet that is not a token source defines it as this colour only
 *     (core/fix-scope.mjs). A class rewrite is not affected;
 *   - for a class: dna reads the new class back as that token (the second `--fix` is a fixed
 *     point), and the project's own Tailwind makes that EXACT class, variants and opacity
 *     modifier included (`askTailwindClasses`, the #368 child) — when Tailwind cannot be asked,
 *     nothing is written for it, and that is said;
 *   - the file is written under its own path: a symbolic link, a path below a linked directory
 *     and a second path to a file already planned (a hard link) are refused (`linkProblem`);
 *   - the class is in a plain string literal: not a template literal with `${…}`, not a string
 *     joined with `+`, and a string whose source text is its text (no escape sequences). A plain
 *     literal anywhere the one class-string walk reads (`forEachClassString`, #470) qualifies — a
 *     `cn()` argument, a branch of `?:`, the right of `&&`, a `clsx({…})` key, a string inside a
 *     template's `${…}`. A string the walk does not read (compared, an element-access key, a
 *     tagged template, an object value, an argument of a call that is not a class helper) gives
 *     no finding at all, so there is nothing to rewrite;
 *   - not a `style={{…}}` object (not rewritten in this version), and not an ignored finding.
 * Issue #469 — a Tailwind 4 theme colour (`--color-brand` in `@theme`) is written with its class
 * stem (`bg-brand`, never `bg-color-brand`); `:root { --brand }` + `@theme inline { --color-brand:
 * var(--brand) }` is one holder; a stem that is a built-in colour or another token's name is
 * refused by name (`classAnswer`).
 * A finding that is only NEAR a token (#367, `nearMatch`) is listed as such, never rewritten.
 * Spacing, type and radius `prefer-token-class` findings are listed too: their token names are
 * not known to be class names, so this version rewrites colours only.
 *
 * Every rewrite is a replacement of one span of one line by text with no line break: line
 * endings, a BOM and every other byte of the file stay as they are. A file whose bytes are not
 * valid UTF-8 is not rewritten (decoding it would change bytes). The write is atomic per file
 * (core/atomic-write.mjs), and a file whose bytes changed since dna read it is refused and named.
 */
import fs from 'node:fs'
import path from 'node:path'
import postcss from 'postcss'
import { STYLESHEET_RE, parseStylesheet, walkStyleDecls, hasInterpolation, colourHolders, colorKey, canonicalizeColor, isThemeBlock, isThemeLinkTo, declContextSegments } from './model.mjs'
import { scanVarWrites, scopeProblem, runtimeProblem } from './fix-scope.mjs'
import { classifyClass, classifyCssDecl, fileClassStrings, builtinColourFamily, TAILWIND_COLOUR_KEYWORDS } from './resolvers.mjs'
import { isColorForm } from './color-forms.mjs'
import { isCustomPropDecl, varRefNames } from './custom-props.mjs'
import { activeTypescript, scriptKindOf } from './ts-capability.mjs'
import { parsedSourceFile } from './parse-cache.mjs'
import { splitClassToken } from './class-names.mjs'
import { askTailwindClasses } from './utility-classes.mjs'
import { writeFileAtomic } from './atomic-write.mjs'
import { isYes } from './consent.mjs'
import { dnaLog, withOutputSink } from './output.mjs'
import { readProjectBytes, escapeName } from './safe-read.mjs'

/** Set by core/lint.mjs on a `prefer-token-class` / `prefer-token` finding when fixes are asked
 *  for: the IR item the finding is about. A Symbol, so it is never logged or serialised. */
export const FIX_ITEM = Symbol('fixItem')
export const FIX_RULES = new Set(['prefer-token-class', 'prefer-token'])

/** Why a finding was not rewritten: the stable name → what is printed before the detail. */
export const NOT_FIXED = {
  'several-holders': 'several holders',
  'no-holder': 'no named token',
  'near-only': 'near only',
  'style-object': 'inside a style object',
  ignored: 'ignored',
  'interpolated-string': 'inside an interpolated string',
  'escaped-string': 'inside a string with escapes',
  'not-declared': 'declared nowhere',
  'kept-by-hand': 'kept by hand',
  'other-values': 'more than one value',
  'not-a-custom-property': 'not a custom property',
  'value-not-read': 'value not read',
  'not-whole-value': 'part of a longer value',
  'not-colour': 'not a colour',
  'not-read-back': 'not read back as the token',
  'not-a-class': 'not a class your Tailwind makes',
  'stem-collision': 'class name already taken',
  'not-this-colour': 'not this colour',
  'scoped-definition': 'defined only in another scope', // #497
  'runtime-override': 'set or read at runtime', // #497 (round 2: any mention outside a parsed stylesheet)
  'non-inheriting-property': 'registered with inherits: false', // #497 review
  'tailwind-not-asked': 'Tailwind not asked',
  'not-located': 'not located exactly',
  'linked-file': 'a link',
  'same-file': 'the same file as another path',
  gone: 'no longer there',
  unresolved: 'path not resolved',
}

const isStylesheet = (file) => STYLESHEET_RE.test(file)
const quoteList = (names) => names.map((n) => JSON.stringify(n)).join(', ')

/**
 * Where `offset` is in `src`, as `{ line, column }` (both 1-based), numbered the way the finding's
 * line is: `lineStarts` are the offsets each line starts at — TypeScript's for a JS/TS file (a lone
 * CR, LS and PS end a line there too), every `\n` for a stylesheet (as postcss counts). A BOM is not
 * counted as a column.
 */
function positionAt(src, offset, lineStarts) {
  let lo = 0, hi = lineStarts.length - 1
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= offset) lo = mid; else hi = mid - 1 }
  const bom = lo === 0 && src.charCodeAt(0) === 0xfeff ? 1 : 0
  return { line: lo + 1, column: offset - lineStarts[lo] + 1 - bom }
}
function newlineStarts(src) {
  const starts = [0]
  for (let i = src.indexOf('\n'); i >= 0; i = src.indexOf('\n', i + 1)) starts.push(i + 1)
  return starts
}

/**
 * Why dna does not write `file` (root-relative), or null. A file is written only under its own
 * path: a symbolic link (to a file inside the project or outside it), or a path below a linked
 * directory, is refused — the write would land on a file dna did not read under that name,
 * possibly outside the project. `seen` (`dev:ino` → file) makes a second path to a file already
 * planned (a hard link) a refusal too, so one file is planned once.
 */
export function linkProblem(root, file, seen = null) {
  let realRoot
  try { realRoot = fs.realpathSync(root) } catch { realRoot = path.resolve(root) }
  const abs = path.join(root, file)
  let real, st
  try { real = fs.realpathSync(abs); st = fs.statSync(abs) } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return { reason: 'gone', detail: 'the file is no longer there (or its path now leads through a link to nothing)' }
    return { reason: 'unresolved', detail: `its path could not be resolved (${e.code ?? e.message})` }
  }
  if (real !== path.join(realRoot, file)) {
    const rel = path.relative(realRoot, real)
    const outside = rel === '' || rel.startsWith('..') || path.isAbsolute(rel)
    return { reason: 'linked-file', detail: outside ? `its path leads through a link to ${escapeName(real)}, outside the project; dna writes no file through a link` : `its path leads through a link to ${rel.split(path.sep).join('/')}; dna writes no file through a link (that file, when it is checked under its own path, is rewritten there)` }
  }
  if (seen) {
    const id = `${st.dev}:${st.ino}`
    if (seen.has(id) && seen.get(id) !== file) return { reason: 'same-file', detail: `it is the same file as ${seen.get(id)} (a hard link); dna rewrites it once, under that path` }
    seen.set(id, file)
  }
  return null
}

// ── where each finding is written ─────────────────────────────────────────────

/**
 * The places in `src` the resolvers read a class or a colour from, each with the IR item it
 * gives (classified by the SAME functions the resolvers call, so a site's `raw` is the raw of
 * the finding it is about) and, when it can be rewritten, its span:
 *   `{ origin, line, raw, token, start, end, reason }` — `reason` null when rewritable.
 * Walked in the order the resolvers walk, so the n-th site of a (line, raw) pair is the n-th
 * finding of it. → null when the file cannot be read this way (no TypeScript, a parse error).
 */
export function fixSitesOf(file, src, model) {
  const sites = []
  if (isStylesheet(file)) {
    let root
    try { root = parseStylesheet(file, src) } catch { return null }
    // postcss reads a stylesheet without its BOM: its offsets are then one short of `src`'s
    const bom = root.source?.input?.hasBOM ? 1 : 0
    const starts = newlineStarts(src)
    const pos = (offset) => (offset == null ? null : positionAt(src, offset, starts))
    walkStyleDecls(file, root, (decl) => {
      if (isCustomPropDecl(decl.prop)) return
      const line = decl.source?.start?.line ?? 1
      const irs = hasInterpolation(file, decl.value) ? [] : classifyCssDecl(decl.prop, decl.value, model, { file, line })
      const colours = irs.filter((it) => it.kind === 'color')
      if (!colours.length) return
      let start = null, reason = null
      const at = typeof decl.source?.start?.offset === 'number' ? decl.source.start.offset + bom : null
      // postcss keeps the value's raw text apart when it differs from the value: a comment in it
      // (never rewritten), or only whitespace after it (`color: #2f79da ;`, rewritten)
      const rawValue = decl.raws?.value ? String(decl.raws.value.raw) : null
      if (colours.length !== 1 || !isColorForm(String(decl.value).trim()) || (rawValue != null && rawValue.trim() !== decl.value)) reason = 'not-whole-value'
      else if (typeof at !== 'number') reason = 'not-located'
      else {
        start = at + decl.prop.length + String(decl.raws?.between ?? '').length
        if (src.slice(start, start + decl.value.length) !== decl.value) { start = null; reason = 'not-located' }
      }
      const segments = declContextSegments(decl) // #497: where the declaration is, for a var() rewrite's scope
      for (const it of colours) sites.push({ origin: 'decl', line, raw: it.raw, token: decl.value, start: reason ? null : start, end: reason ? null : start + decl.value.length, pos: reason ? null : pos(start), reason, segments })
    })
    root.walkAtRules('apply', (at) => {
      if (at.mixin) return
      const line = at.source?.start?.line ?? 1
      const off = typeof at.source?.start?.offset === 'number' ? at.source.start.offset + bom + 1 + at.name.length + String(at.raws?.afterName ?? '').length : null
      const located = off != null && src.slice(off, off + at.params.length) === at.params
      for (const m of String(at.params).matchAll(/\S+/g)) {
        const it = classifyClass(m[0], model, { file, line })
        if (!it) continue
        sites.push({ origin: 'class', line, raw: it.raw, token: m[0], start: located ? off + m.index : null, end: located ? off + m.index + m[0].length : null, pos: located ? pos(off + m.index) : null, reason: located ? null : 'not-located' })
      }
    })
    return sites
  }
  const { ts } = activeTypescript()
  if (!ts) return null
  const sf = parsedSourceFile(ts, file, src, scriptKindOf(file)) // #521: the file lint read, not parsed again
  if (Array.isArray(sf.parseDiagnostics) && sf.parseDiagnostics.length) return null
  const starts = sf.getLineStarts()
  // the walk the JS/TS resolver reads its items with (`fileClassStrings`), so the sites are its
  // items: the same strings, the same whole tokens, at the same line (#470 — the string's own),
  // in a `className` / `class` attribute or (#473) an imported `cva(…)` / `tv(…)` call.
  // A compared string, an element-access key, a tagged template, an object value or an
  // argument of a call that is not a class helper is not read by it, so it gives no finding.
  fileClassStrings(ts, sf, model, ({ node: n, line, tokens, plus }) => {
    let reason = null, base = null
    if (!ts.isStringLiteralLike(n) || plus) reason = 'interpolated-string'
    else {
      base = n.getStart(sf) + 1
      if (src.slice(base, n.end - 1) !== n.text) reason = 'escaped-string'
    }
    // a rewritable string has no `+` and no `${…}`: its whole tokens are every \S+ of its text
    const at = reason ? null : [...String(n.text).matchAll(/\S+/g)]
    tokens.forEach((token, i) => {
      const it = classifyClass(token, model, { file, line })
      if (!it) return
      const off = at && at[i]?.[0] === token ? base + at[i].index : null
      const why = reason ?? (off == null ? 'not-located' : null)
      sites.push({ origin: 'class', line, raw: it.raw, token, start: why ? null : off, end: why ? null : off + token.length, pos: why ? null : positionAt(src, off, starts), reason: why })
    })
  })
  return sites
}

// ── what each finding would become ────────────────────────────────────────────

// ── #469 — does the new class mean this colour? ─────────────────────────────────
const OPACITY_HELPER = /^--tw-[a-z-]*opacity$/
/** The declarations of Tailwind's CSS for one class: property → its values (whitespace collapsed,
 *  lower case), `@property` registrations and Tailwind 3's `--tw-*-opacity` helper left out; null
 *  when there is no CSS or it does not parse. */
function declsOf(css) {
  if (css == null) return null
  let root
  try { root = postcss.parse(String(css)) } catch { return null }
  const out = new Map()
  root.walkDecls((d) => {
    for (let p = d.parent; p; p = p.parent) if (p.type === 'atrule' && String(p.name).toLowerCase() === 'property') return
    if (OPACITY_HELPER.test(d.prop)) return
    if (!out.has(d.prop)) out.set(d.prop, [])
    out.get(d.prop).push(String(d.value).replace(/\s+/g, ' ').trim().toLowerCase())
  })
  return out
}
/** `prop: value; …` of a class's CSS, for a message (at most 160 characters). */
function cssSummary(css) {
  const d = declsOf(css)
  const text = d && d.size ? [...d].map(([p, vs]) => `${p}: ${vs[0]}`).join('; ') : '(no CSS dna can read)'
  return text.length > 160 ? `${text.slice(0, 157)}…` : text
}
/**
 * Issue #469 — null when Tailwind's CSS for the new class (`newCss`) is the arbitrary class's
 * (`oldCss`) with this token in place of the literal: the same properties, and every value either
 * the same as the arbitrary class's or one that reads one of the token's variables (`var(--name)`,
 * `names` the holder and, in a chain, its partner). Otherwise the summary of what the new class
 * sets instead. A class whose CSS dna cannot read is not this colour either.
 */
export function notThisColour(oldCss, newCss, names, hex = null) {
  const a = declsOf(oldCss), b = declsOf(newCss)
  if (!a || !b || !a.size || !b.size) return cssSummary(newCss)
  const refs = names.map((n) => `var(--${String(n).toLowerCase()})`)
  const same = a.size === b.size && [...a.keys()].every((k) => b.has(k))
    && [...b].every(([prop, vs]) => vs.every((v) => { const r = withThisFallback(v, names, hex); return a.get(prop).includes(v) || refs.some((ref) => r.includes(ref)) }))
  return same ? null : cssSummary(newCss)
}
/** #480 — `v` with every `var(--name, F)` of the token's `names` whose fallback `F` is this colour
 *  (`hex`) written `var(--name)`: Tailwind 4 makes a class of an `@theme reference` colour as
 *  `var(--color-x, <its value>)`, which is that colour whether `--color-x` is defined or not. A
 *  fallback that is another colour, or not a colour, is left as it is (not this colour). */
function withThisFallback(v, names, hex) {
  const key = hex == null ? null : colorKey(hex)
  if (key == null) return v
  let out = v
  for (const n of names) {
    const open = `var(--${String(n).toLowerCase()},`
    for (let i = out.indexOf(open); i >= 0; i = out.indexOf(open, i + 1)) {
      let depth = 1, j = i + open.length
      for (; j < out.length && depth; j++) { if (out[j] === '(') depth++; else if (out[j] === ')') depth-- }
      if (depth) break
      const fallback = out.slice(i + open.length, j - 1).trim()
      if (isColorForm(fallback) && colorKey(fallback) === key) out = `${out.slice(0, i)}var(--${String(n).toLowerCase()})${out.slice(j)}`
    }
  }
  return out
}

/**
 * Issue #480 — whether Tailwind's CSS for a class dna reads as the theme colour `--theme` through
 * its stem (`shadow-md` → `--color-md`) reads that colour: some declaration's value refers to
 * `var(--theme)` (a fallback allowed: `@theme reference` makes `var(--color-x, …)`) or, for an
 * `@theme inline` colour, holds its value as written (Tailwind writes it in place of the
 * variable). → null when it does; else the properties the class sets instead. `ghost-tokens`
 * counts the class as a use only on null.
 */
export function stemUseProblem(css, theme, model) {
  const d = declsOf(css)
  if (!d || !d.size) return 'CSS dna cannot read'
  const inline = (model.propDefinitions?.get(theme) ?? []).filter((def) => isThemeBlock(def.segments) && /\binline\b/.test(def.segments[0]) && !def.interpolated)
    .map((def) => String(def.value).replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean)
  const open = `var(--${String(theme).toLowerCase()}`
  const reads = (v) => {
    for (let i = v.indexOf(open); i >= 0; i = v.indexOf(open, i + 1)) { const c = v[i + open.length]; if (c === ')' || c === ',' || c === ' ') return true }
    return inline.some((x) => v.includes(x))
  }
  return [...d.values()].some((vs) => vs.some(reads)) ? null : `${[...d.keys()].join(', ')}, none of them from var(--${theme})`
}

/** #469 — a definition of the theme colour `--color-x` that is exactly `var(--x)` (no fallback):
 *  the link of the shadcn Tailwind 4 chain (core/source-tailwind-theme.mjs `isThemeLinkTo`, which #478 reads too). */
const isLinkTo = isThemeLinkTo
/** #469 — whether an `@theme` definition of the theme colour `name` is the link to `--stem`. */
const chainLink = (model, name, stem) => (model.propDefinitions?.get(name) ?? []).some((def) => isThemeBlock(def.segments) && isLinkTo(def, stem))

/** #469 review — `--theme`'s `@theme` definition that refers to `--stem` inside a function
 *  (`hsl(var(--x))`, `rgb(from var(--x) r g b)`) as a "value not read" refusal, or null. */
function wrapOf(model, theme, stem) {
  const wrap = (model.propDefinitions?.get(theme) ?? []).find((def) => isThemeBlock(def.segments) && !isLinkTo(def, stem) && varRefNames(String(def.value)).includes(stem))
  return wrap ? { reason: 'value-not-read', detail: `--${theme} is ${JSON.stringify(wrap.value)} at ${wrap.file}:${wrap.line}, under ${wrap.context}: it wraps var(--${stem}) in a function, which dna does not read as a colour, so it cannot tell the token is this colour` } : null
}

/**
 * Issue #469 — which ONE token the colour holders `names` are, and the class stem it is written
 * with: `{ holder, members, stem, theme }`, or `{ reason, detail }`.
 *   - one holder: itself; a Tailwind 4 theme colour `color-x` (`model.themeColorStems`) is written
 *     with its stem `x` (`bg-x`), any other name with its own name, as before;
 *   - two holders that are one chain — `--color-x` with an `@theme` definition `var(--x)`, and
 *     `--x` — are one holder (`members` both, `theme` the `color-x`), written `bg-x`;
 *   - any other set of two or more: several holders, the human chooses;
 *   - a stem that is also a Tailwind built-in colour (`red-500`, `white`), or the name of another
 *     token dna reads the class as, is refused and named (`stem-collision`); so is a plain
 *     holder `x` when the class `bg-x` is the theme colour `--color-x` and that is not `var(--x)`.
 * With no `@theme` colour in the project this is exactly the #369 answer.
 */
export function classAnswer(model, names) {
  const several = { reason: 'several-holders', detail: `${names.length} tokens hold this value (${quoteList(names)}) — choose one by hand` }
  const stems = model.themeColorStems
  if (!stems?.size) return names.length > 1 ? several : { holder: names[0], members: names, stem: names[0], theme: null }
  let theme = null
  if (names.length === 2) {
    theme = names.find((n) => stems.has(n) && names.includes(stems.get(n)) && chainLink(model, n, stems.get(n))) ?? null
    if (!theme) return several
  } else if (names.length > 1) return several
  else if (stems.has(names[0])) theme = names[0]
  if (theme) {
    const stem = stems.get(theme)
    // #469 review — `bg-transparent`, `bg-current`, `bg-inherit` are Tailwind keywords: Tailwind 4
    // makes them as those keywords whatever `--color-transparent` holds
    if (TAILWIND_COLOUR_KEYWORDS.has(stem)) return { reason: 'stem-collision', detail: `--${theme} makes the class stem "${stem}", which is a Tailwind keyword: bg-${stem} is always ${stem === 'current' ? 'currentColor' : stem}, never var(--${theme})` }
    const family = builtinColourFamily(stem)
    if (family) return { reason: 'stem-collision', detail: `--${theme} makes the class stem "${stem}", which is also a Tailwind built-in colour (${family}); dna reads a class of it (bg-${stem}, text-${stem}, …) as the built-in colour, not as this token` }
    // #469 review — `--color-x: hsl(var(--x))` wraps `--x`: not the chain link and not a colour
    // dna reads, so it is named as a value not read, not as a collision
    const wrap = wrapOf(model, theme, stem)
    if (wrap && !names.includes(stem)) return wrap
    if (!names.includes(stem) && model.colorTokens?.has(stem)) return { reason: 'stem-collision', detail: `--${theme} makes the class stem "${stem}", which is also the name of the token "${stem}"; dna reads a class of it (bg-${stem}, text-${stem}, …) as "${stem}", and --${theme} is not var(--${stem})` }
    return { holder: theme, members: names, stem, theme }
  }
  const holder = names[0]
  const other = model.themeColorByStem?.get(holder)
  // #480 — and a plain holder `x` whose theme colour wraps it (`--color-x: hsl(var(--x))`): the
  // class `bg-x` is that theme colour, whose value dna does not read — as in the case above
  const wrapped = other && !chainLink(model, other, holder) ? wrapOf(model, other, holder) : null
  if (wrapped) return wrapped
  if (other && !chainLink(model, other, holder)) return { reason: 'stem-collision', detail: `the class stem "${holder}" is your Tailwind 4 theme colour --${other} (@theme), which is not var(--${holder}); a class of it (bg-${holder}, text-${holder}, …) is that colour, not --${holder}` }
  return { holder, members: names, stem: holder, theme: null }
}

/** The one token that is exactly this colour, as `form` ('class' | 'var') may write it, or why
 *  there is none: `{ holder, members, stem }` | `{ reason, detail }`. A class is written with
 *  `stem` and read back as one of `members` (#469: a Tailwind 4 chain is two names, one token). */
function holderFor(d, form, model, cfg) {
  const names = [...new Set(colourHolders(model, d.hex).map((h) => h.token))]
  if (!names.length) return { reason: 'no-holder', detail: 'no palette token is named for this value' }
  const a = form === 'class' ? classAnswer(model, names)
    : names.length > 1 ? { reason: 'several-holders', detail: `${names.length} tokens hold this value (${quoteList(names)}) — choose one by hand` }
      : { holder: names[0], members: names, stem: names[0], theme: null }
  if (a.reason) return a
  for (const holder of a.members) {
    const entry = cfg.identity?.palette?.[holder]
    const from = entry && typeof entry === 'object' ? entry.from : undefined
    if (from != null && String(from) !== 'code') return { reason: 'kept-by-hand', detail: `the identity entry ${JSON.stringify(holder)} is from: ${from}, not from the code, so the code may give it another value` }
    if (form === 'class' && !model.declaredColorNames?.has(holder)) return { reason: 'not-declared', detail: `${JSON.stringify(holder)} is a name dna gave an observed colour; no CSS custom property, theme colour or token file declares it` }
    if (form === 'var' && !model.varDefs?.has(holder)) return { reason: 'not-a-custom-property', detail: `${JSON.stringify(holder)} is not declared as a CSS custom property (--${holder}) in the token sources` }
  }
  // every definition of the custom property of that name must be this colour. Only a definition
  // written as a colour (`isColorForm`) is compared: one that is another colour is "more than one
  // value"; one dna does not read as a colour at all (a bare channel triple a theme colour wraps,
  // `var()`, an interpolation) says nothing about which colour the token is, and is named as such.
  // #469 — in a chain the `var(--x)` of `--color-x` is the link, not a value: `--x`'s own
  // definitions (a `.dark` one included) are what is compared.
  const isLink = (name, def) => name === a.theme && a.members.includes(a.stem) && isLinkTo(def, a.stem)
  const defs = a.members.flatMap((name) => (model.propDefinitions?.get(name) ?? []).filter((def) => !isLink(name, def)).map((def) => ({ name, def })))
  const value = valueProblem(defs, d.hex)
  if (value) return value
  if (form === 'var' && !defs.length) return { reason: 'value-not-read', detail: `no definition of --${a.holder} was read` }
  return a
}

/** `other-values` / `value-not-read` for the first definition (`[{ name, def }]`) that is another
 *  colour than `hex`, or not one dna reads as a colour; null when every one is this colour. */
function valueProblem(defs, hex) {
  const key = colorKey(hex)
  const isColour = (def) => !def.interpolated && isColorForm(String(def.value).trim()) && canonicalizeColor(def.value) != null
  const where = (def) => `${def.file}:${def.line}${def.context ? `, under ${def.context}` : ''}`
  const other = defs.find(({ def }) => isColour(def) && colorKey(def.value) !== key)
  if (other) return { reason: 'other-values', detail: `--${other.name} is ${JSON.stringify(other.def.value)} at ${where(other.def)}, so the token is not this colour everywhere` }
  const unread = defs.find(({ def }) => !isColour(def))
  if (unread) {
    const { name, def } = unread
    const triple = /^[+-]?[\d.]+(?:deg|rad|grad|turn)?\s+[+-]?[\d.]+%?\s+[+-]?[\d.]+%?(?:\s*\/\s*[\d.]+%?)?$/i.test(String(def.value).trim())
    return { reason: 'value-not-read', detail: triple
      ? `--${name} is ${JSON.stringify(def.value)} at ${where(def)}: a bare channel triple that a theme colour wraps; dna does not read it as a colour, so it cannot tell the token is this colour`
      : `--${name} is ${JSON.stringify(def.value)} at ${where(def)}, which dna does not read as a colour, so it cannot tell the token is this colour` }
  }
  return null
}

/**
 * Issue #497 — a `var(--x)` rewrite that `holderFor` allowed, checked where it lands
 * (core/fix-scope.mjs): the in-scope stylesheets' own definitions of `--x` are this colour too
 * (`valueProblem`), one definition covers the declaration (`scoped-definition`), and nothing in
 * scope sets `--x` at runtime (`runtime-override`). → `{ reason, detail }` or null.
 */
function varUseProblem(p, scan, model) {
  const name = p.holder
  const outside = scan.defs.get(name) ?? []
  const value = valueProblem(outside.map((def) => ({ name, def })), p.hex)
  if (value) return value
  return scopeProblem(name, [...(model.propDefinitions?.get(name) ?? []), ...outside], p.segments, model.darkVariant, { file: p.file, nonInheriting: scan.nonInheriting.get(name) ?? [] })
    ?? runtimeProblem(name, scan, p.from)
}

/**
 * Issue #469 — the class a `prefer-token-class` finding names, for a colour class whose one holder
 * (or one chain) is a Tailwind 4 theme colour: `{ cls, holder, chain }` — the base class, without the
 * finding's variants (the caller asks the project's Tailwind whether it makes it) — or
 * `{ reason, detail }` when its stem is taken (`classAnswer`), or null when no theme colour is
 * the answer: the finding is then exactly what it was (several holders, a plain token, a
 * project with no `@theme` colour).
 */
export function themeClassFor(d, model) {
  if (!model.themeColorStems?.size || d?.kind !== 'color' || d.origin !== 'class' || !d.hex) return null
  const names = [...new Set(colourHolders(model, d.hex).map((h) => h.token))]
  if (!names.some((n) => model.themeColorStems.has(n) || model.themeColorByStem?.has(n))) return null
  const a = classAnswer(model, names)
  if (a.reason === 'several-holders') return null
  if (a.reason) return a
  if (!a.theme) return null
  const cls = tokenClass(d.raw, a.stem)
  const old = splitClassToken(d.raw)?.base
  return cls && old ? { cls: cls.base, old, members: a.members, holder: a.holder, hex: d.hex, chain: a.members.length > 1 ? `--${a.theme} is var(--${a.stem})` : null } : null
}

/** `hover:bg-[#2f79da]/50` + `border-info` → `{ token: 'hover:bg-border-info/50', base: 'bg-border-info' }`, or null. */
function tokenClass(token, holder) {
  const s = splitClassToken(token)
  if (!s) return null
  const i = s.base.indexOf('-[')
  if (i <= 0) return null
  let depth = 0, close = -1
  for (let j = i + 1; j < s.base.length; j++) {
    const ch = s.base[j]
    if (ch === '[') depth++
    else if (ch === ']' && --depth === 0) { close = j; break }
  }
  if (close < 0) return null
  const modifier = s.base.slice(close + 1)
  if (modifier && !/^\/\S+$/.test(modifier)) return null
  const base = `${s.base.slice(0, i)}-${holder}`
  return { token: `${s.lead}${base}${modifier}${s.trail}`, base }
}

/**
 * The fix plan of one lint run. `findings` — every reported finding (errors, then warnings);
 * `ignored` — `[{ ev, d }]`, the findings an ignore suppressed (only those `FIX_RULES` /
 * `nearMatch` ones are listed); `texts` — file → the text the run read it as; `stylesheets` —
 * the stylesheets Tailwind 4 may start from, or a function that lists them (called only when a
 * class rewrite has to ask Tailwind).
 * → `{ edits: [{ file, line, column, start, end, from, to, rule }], notFixed: [{ file, line,
 * rule, value, raw, reason, detail }] }`. Sets `ev.fix` (`{ file, line, column, from, to }`) on
 * every finding it rewrites.
 */
export async function planFixes({ root, cfg, model, findings, ignored = [], texts, stylesheets = [], tailwindTimeoutMs }) {
  const plan = collectFixes({ root, cfg, model, findings, ignored, texts })
  const classes = fixClasses(plan)
  const asked = classes.length ? await askTailwindClasses({ root, model, stylesheets: typeof stylesheets === 'function' ? stylesheets() : stylesheets, classes, ...(tailwindTimeoutMs ? { timeoutMs: tailwindTimeoutMs } : {}) }) : null
  return finishFixes(plan, asked)
}

/** #469 — `planFixes` in two halves, so a lint run asks Tailwind ONE question for everything it
 *  needs (core/lint.mjs): `collectFixes` decides every finding that needs no Tailwind answer and
 *  leaves the class rewrites pending; `fixClasses` lists the exact classes to ask about (each new
 *  class and the arbitrary class it replaces, for their CSS); `finishFixes` settles the pending
 *  rewrites with `askTailwindClasses`' answer and returns the plan. */
export function collectFixes({ root, cfg, model, findings, ignored = [], texts }) {
  const notFixed = []
  const no = (ev, reason, detail, d = ev[FIX_ITEM]) => notFixed.push({ file: ev.file ?? null, line: ev.line ?? null, rule: ev.rule, value: ev.value, raw: d?.raw ?? null, reason, detail })
  for (const { ev, d } of ignored) if (FIX_RULES.has(ev.rule) || ev.nearMatch) no(ev, 'ignored', 'a ds-lint-ignore for this rule covers the line', d)
  const byFile = new Map()
  for (const ev of findings) {
    const d = ev[FIX_ITEM]
    if (!d) { if (ev.nearMatch) no(ev, 'near-only', `no token holds this exact value — ${ev.nearMatch}`); continue }
    if (d.kind !== 'color') { no(ev, 'not-colour', 'a spacing, type or radius token\'s name is not known to be a class name, so this version rewrites colours only'); continue }
    if (d.origin === 'decl' && !isStylesheet(ev.file)) { no(ev, 'style-object', 'a style={{…}} object is not rewritten in this version'); continue }
    if (!byFile.has(ev.file)) byFile.set(ev.file, [])
    byFile.get(ev.file).push(ev)
  }
  const pending = [] // class fixes waiting for Tailwind's answer
  const varPending = [] // #497: var() fixes waiting for the scope and runtime-write scan
  const edits = []
  const seenFiles = new Map() // `dev:ino` → the one path a file is planned under
  for (const [file, evs] of [...byFile].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const link = linkProblem(root, file, seenFiles)
    if (link) { for (const ev of evs) no(ev, link.reason, link.detail); continue }
    const src = texts.get(file)
    const sites = src == null ? null : fixSitesOf(file, src, model)
    const key = (origin, line, raw) => `${origin}\0${line}\0${raw}`
    const siteGroups = new Map()
    for (const s of sites ?? []) { const k = key(s.origin, s.line, s.raw); if (!siteGroups.has(k)) siteGroups.set(k, []); siteGroups.get(k).push(s) }
    const evGroups = new Map()
    for (const ev of evs) { const d = ev[FIX_ITEM]; const k = key(d.origin, ev.line, d.raw); if (!evGroups.has(k)) evGroups.set(k, []); evGroups.get(k).push(ev) }
    for (const [k, group] of evGroups) {
      const at = siteGroups.get(k) ?? []
      if (at.length !== group.length) { for (const ev of group) no(ev, 'not-located', `dna found ${at.length} place(s) on line ${ev.line} that read as ${JSON.stringify(ev[FIX_ITEM].raw)} and ${group.length} finding(s)`); continue }
      group.forEach((ev, i) => {
        const site = at[i], d = ev[FIX_ITEM]
        if (site.reason) return no(ev, site.reason, site.reason === 'not-whole-value' ? 'the colour is part of a longer value; only a declaration whose whole value is the colour is rewritten' : site.reason === 'interpolated-string' ? 'the string has ${…} in it or is joined with +' : site.reason === 'escaped-string' ? 'the string\'s source text holds escape sequences' : 'dna could not find its exact place in the file')
        const form = d.origin === 'decl' ? 'var' : 'class'
        const h = holderFor(d, form, model, cfg)
        if (h.reason) return no(ev, h.reason, h.detail)
        if (form === 'var') return varPending.push({ ev, file, pos: site.pos, start: site.start, end: site.end, from: site.token, to: `var(--${h.holder})`, rule: ev.rule, holder: h.holder, hex: d.hex, segments: site.segments })
        const cls = tokenClass(site.token, h.stem)
        const back = cls && classifyClass(cls.token, model, { file, line: ev.line })
        if (!cls || !back || back.kind !== 'color' || !back.isToken || !h.members.includes(back.token)) return no(ev, 'not-read-back', `dna would not read ${cls ? JSON.stringify(cls.token) : 'the token class'} as the token ${JSON.stringify(h.holder)}`)
        pending.push({ ev, file, pos: site.pos, start: site.start, end: site.end, from: site.token, to: cls.token, rule: ev.rule, members: h.members, hex: d.hex })
      })
    }
  }
  // #497 — one scan of the files in scope, for the variables a var() rewrite would write, and only
  // when there is one: a run with no such rewrite reads nothing more
  if (varPending.length) {
    const scan = scanVarWrites(root, cfg, model, new Set(varPending.map((p) => p.holder)))
    for (const p of varPending) {
      const problem = varUseProblem(p, scan, model)
      if (problem) no(p.ev, problem.reason, problem.detail)
      else edits.push({ ev: p.ev, file: p.file, pos: p.pos, start: p.start, end: p.end, from: p.from, to: p.to, rule: p.rule })
    }
  }
  return { notFixed, no, edits, pending }
}
export const fixClasses = (plan) => [...new Set(plan.pending.flatMap((p) => [p.to, p.from]))]
export function finishFixes({ notFixed, no, edits, pending }, asked) {
  if (pending.length && !asked) asked = { valid: new Set(), css: new Map(), problem: { reason: 'tailwind-not-asked', detail: 'no question was put to Tailwind for these classes' } }
  // the EXACT class written — its variants and its opacity modifier included — is asked of
  // Tailwind: a colour Tailwind makes `bg-brand` of need not take `/50` (Tailwind 3 applies no
  // opacity to a `var()` colour without `<alpha-value>`), and a class Tailwind does not make
  // would remove the style without a word
  // #469 — and the class must MEAN this colour: Tailwind's CSS for it sets exactly the properties
  // the arbitrary class sets, from this token's variable or value (`notThisColour`). A colour named
  // like another utility's value (`--color-sm`, `dashed`, `2`) makes `shadow-sm`, `border-dashed`,
  // `decoration-2`: a class Tailwind makes, and not this colour.
  if (pending.length) {
    for (const p of pending) {
      if (asked.problem) no(p.ev, 'tailwind-not-asked', `Tailwind could not be asked whether it makes ${p.to} (${asked.problem.reason}): ${asked.problem.detail}`)
      else if (!asked.valid.has(p.to)) no(p.ev, 'not-a-class', `your Tailwind makes no CSS for ${p.to}, so writing it would remove the style`)
      else {
        const other = notThisColour(asked.css.get(p.from), asked.css.get(p.to), p.members, p.hex)
        if (other) no(p.ev, 'not-this-colour', `your Tailwind makes ${p.to} as ${other}, and ${p.from} as ${cssSummary(asked.css.get(p.from))}`)
        else edits.push(p)
      }
    }
  }
  // one edit per span, in file order; a span claimed twice is never written twice
  const seen = new Set()
  const out = []
  for (const e of edits.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.start - b.start))) {
    const k = `${e.file}\0${e.start}`
    if (seen.has(k)) continue
    seen.add(k)
    // where `from` starts, numbered as the file's findings are (`positionAt`): the token's own
    // line, which in a className written over several lines is not the finding's line
    const { line, column } = e.pos
    e.ev.fix = { file: e.file, line, column, from: e.from, to: e.to }
    out.push({ file: e.file, line, column, start: e.start, end: e.end, from: e.from, to: e.to, rule: e.rule })
  }
  // listed in file and line order (a finding without a file, last); the sort is stable
  const fileKey = (n) => n.file ?? '￿'
  notFixed.sort((a, b) => (fileKey(a) < fileKey(b) ? -1 : fileKey(a) > fileKey(b) ? 1 : (a.line ?? 0) - (b.line ?? 0)))
  return { edits: out, notFixed }
}

// ── preview and write ─────────────────────────────────────────────────────────

/** `text` with `edits` (of that one file) applied. */
export function applyEdits(text, edits) {
  let out = text
  for (const e of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.to + out.slice(e.end)
  return out
}

/** A unified diff of one file (`a/` and `b/` prefixes, 3 lines of context). Every edit replaces
 *  text within one line, so the two versions have the same lines, one for one. For the terminal
 *  only, a CR that does not end a line is shown as `\r` (printed, it would return the cursor and
 *  let the rest of the line overwrite what came before); the bytes written are untouched. */
export function unifiedDiff(file, before, after, context = 3) {
  const shown = (l) => l.replace(/\r(?!$)/g, '\\r')
  const a = before.split('\n'), b = after.split('\n')
  const noEol = !before.endsWith('\n') // the last element is then a line with no newline
  const last = noEol ? a.length - 1 : a.length - 2 // the index of the file's last line
  const changed = []
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) changed.push(i)
  const out = [`--- a/${file}`, `+++ b/${file}`]
  let k = 0
  while (k < changed.length) {
    let lo = Math.max(0, changed[k] - context), hi = Math.min(last, changed[k] + context)
    let j = k
    while (j + 1 < changed.length && changed[j + 1] - context <= hi + 1) { j++; hi = Math.min(last, changed[j] + context) }
    const n = hi - lo + 1
    out.push(`@@ -${lo + 1},${n} +${lo + 1},${n} @@`)
    const mark = (i) => (i === last && noEol ? ['\\ No newline at end of file'] : [])
    for (let i = lo; i <= hi; i++) {
      if (a[i] === b[i]) out.push(` ${shown(a[i])}`, ...mark(i))
      else out.push(`-${shown(a[i])}`, ...mark(i), `+${shown(b[i])}`, ...mark(i))
    }
    k = j + 1
  }
  return out
}

/** The not-fixed list, at most `cap` rows. */
export function notFixedLines(notFixed, cap = Infinity) {
  if (!notFixed.length) return []
  const lines = [`  not fixed — ${notFixed.length} finding${notFixed.length === 1 ? '' : 's'} with no exact token answer dna can write:`]
  for (const n of notFixed.slice(0, cap)) {
    const what = n.raw ?? String(n.value).split(' → ')[0]
    lines.push(`    ${n.file ? `${n.file}:${n.line}  ` : ''}${n.rule}  ${what} — ${NOT_FIXED[n.reason] ?? n.reason}: ${n.detail}`)
  }
  if (notFixed.length > cap) lines.push(`    … and ${notFixed.length - cap} more (\`--all-findings\` lists them all)`)
  return lines
}

/**
 * Settle a plan: print the preview (and the not-fixed list), then write when `yes`, or when
 * `ask` (a terminal) is answered yes; otherwise write nothing. `texts` — file → the text the
 * plan was made from. `again` — the command that writes, named when nothing was written.
 * → `{ planned, files, written: [file], refused: [{ file, why }], outcome }`, `outcome` one of
 * `none` (nothing to change), `written`, `declined` (asked, not yes), `preview` (not asked).
 */
export async function settleFixes({ root, plan, texts, yes = false, ask = null, again = 'dna check --fix --yes', cap = Infinity, log = dnaLog }) {
  const refused = []
  const byFile = new Map()
  for (const e of plan.edits) { if (!byFile.has(e.file)) byFile.set(e.file, []); byFile.get(e.file).push(e) }
  // the bytes each file had when dna read it; a file that cannot be written byte for byte is refused here
  const baseline = new Map()
  for (const file of [...byFile.keys()]) {
    const text = texts.get(file)
    let buf
    try { buf = readProjectBytes(path.join(root, file)) } catch (e) { refused.push({ file, why: `it could not be read again (${e.code ?? e.message})` }); byFile.delete(file); continue }
    if (buf.toString('utf8') !== text) { refused.push({ file, why: 'it changed since dna read it' }); byFile.delete(file); continue }
    if (!Buffer.from(text, 'utf8').equals(buf)) { refused.push({ file, why: 'its bytes are not valid UTF-8, and rewriting it would change bytes dna did not mean to touch' }); byFile.delete(file); continue }
    baseline.set(file, buf)
  }
  const planned = [...byFile.values()].reduce((n, l) => n + l.length, 0)
  const nf = notFixedLines(plan.notFixed, cap)
  const result = { planned, files: byFile.size, written: [], refused, outcome: 'none' }
  const logRefused = () => { for (const r of refused) log(`  ✗ not written: ${escapeName(r.file)} — ${r.why}; run dna check --fix again to see what it would change now`) } // #653: a repository's file name, escaped
  if (!planned) {
    if (nf.length || refused.length) log('')
    for (const l of nf) log(l)
    logRefused()
    return result
  }
  log(`\ndna check --fix — ${planned} change${planned === 1 ? '' : 's'} in ${byFile.size} file${byFile.size === 1 ? '' : 's'}:`)
  const after = new Map()
  for (const [file, edits] of byFile) {
    const next = applyEdits(texts.get(file), edits)
    after.set(file, next)
    for (const l of unifiedDiff(file, texts.get(file), next)) log(l)
  }
  for (const l of nf) log(l)
  let go = yes
  if (!go && ask) {
    const answer = await ask(`  write ${planned === 1 ? 'this change' : `these ${planned} changes`} to ${byFile.size === 1 ? 'the file' : `the ${byFile.size} files`}? [y/N] `)
    go = isYes(answer)
    if (!go) result.outcome = 'declined'
  } else if (!go) result.outcome = 'preview'
  if (!go) {
    log(`  nothing written${result.outcome === 'preview' ? ' (a preview: not an interactive terminal)' : ''} — \`${again}\` writes ${planned === 1 ? 'it' : `these ${planned} changes`}`)
    logRefused()
    return result
  }
  for (const [file, next] of after) {
    const abs = path.join(root, file)
    const link = linkProblem(root, file) // again at the write: a link made while the question was open
    if (link) { refused.push({ file, why: link.detail }); continue }
    let now
    try { now = readProjectBytes(abs) } catch (e) { refused.push({ file, why: `it could not be read again (${e.code ?? e.message})` }); continue }
    if (!now.equals(baseline.get(file))) { refused.push({ file, why: 'it changed since dna read it' }); continue }
    try { writeFileAtomic(abs, next, { root }); result.written.push(file) } catch (e) { refused.push({ file, why: e?.code === 'EDNAUNSAFEWRITE' ? `${e.why}; the file is as it was` : `the write failed (${e.code ?? e.message}); the file is as it was` }) } // #653: contained, O_NOFOLLOW
  }
  result.outcome = 'written'
  const n = result.written.reduce((s, f) => s + byFile.get(f).length, 0)
  if (result.written.length) log(`  ✓ wrote ${n} change${n === 1 ? '' : 's'} to ${result.written.length} file${result.written.length === 1 ? '' : 's'}: ${result.written.join(', ')}`)
  logRefused()
  return result
}

/**
 * `dna check --fix` after the lint step (bin/dna.mjs): settle `plan` (`settleFixes`), and when
 * anything was written, run `lint` again with the same options — silently: its report is not
 * printed a second time — and list what remains in the files that were written. `lint` is
 * core/lint.mjs's `runLint`, passed in (this module is imported by lint.mjs). `cap` — how many
 * rows a list prints. → `{ settled, recheck, unwritten }`: `recheck` the second run's result
 * (absent when nothing was written), `unwritten` true when a change was planned and not written
 * (a preview, a no, a refused file).
 */
export async function runFixes({ root, plan, yes = false, ask = null, again, cap = Infinity, lintOpts, lint, log = dnaLog }) {
  const settled = await settleFixes({ root, plan, texts: plan.texts, yes, ask, again, cap, log })
  const unwritten = settled.refused.length > 0 || (settled.planned > 0 && settled.outcome !== 'written')
  if (!settled.written.length) return { settled, unwritten }
  const recheck = await withOutputSink(() => {}, () => lint({ ...lintOpts, fixes: false }))
  const fixed = new Set(settled.written)
  const left = [...(recheck.errors ?? []).map((v) => ['ERROR', v]), ...(recheck.warnings ?? []).map((v) => ['warn ', v])].filter(([, v]) => fixed.has(v.file))
  const where = `the file${fixed.size === 1 ? '' : 's'} written`
  log(`  checked again: ${recheck.errors?.length ?? 0} error(s), ${recheck.warnings?.length ?? 0} warning(s) in this run's scope; ${left.length ? `in ${where}, ${left.length} finding${left.length === 1 ? ' remains' : 's remain'}:` : `none in ${where}`}`)
  for (const [sev, v] of left.slice(0, cap)) log(`    ${sev}  ${v.rule.padEnd(20)} ${v.file}:${v.line}  ${v.value}`)
  if (left.length > cap) log(`    … and ${left.length - cap} more (\`--all-findings\` lists them all)`)
  return { settled, recheck, unwritten }
}
