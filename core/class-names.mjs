/**
 * Issue #368 — class tokens as `unknown-utility` and `contradicting-utilities` read them
 * (core/utility-classes.mjs): how a token splits into its variants and its utility, which
 * class names a stylesheet defines, and how near one class name is to another (the
 * suggestion: `text-heding → did you mean text-heading?`). Pure functions, no I/O and no
 * imports: the child process that asks the project's Tailwind
 * (core/utility-classes-child.mjs), the parent and the tests share them.
 */

/** One variant as Tailwind writes it (#481): `*` / `**`; or an optional `@` (a container query),
 *  a name (`md`, `2xl`, `group-hover`, `data-`), a bracketed or parenthesized value (`data-[state=open]`,
 *  `[&_svg]`, `has-(--x)`, `@[17.5rem]`) and a `/label` (`group-hover/item`, `group-hover/[x]`, the
 *  empty `group-hover/`), at least one of the
 *  name and the value. The value is checked as balanced by `splitVariants`; here it only has to
 *  close the segment (before its label). */
const VARIANT_SEGMENT_RE = /^(?:\*\*?|@?(?:[a-z0-9][a-z0-9-]*(?:[[(].*[\])])?|[[(].*[\])])(?:\/(?:[A-Za-z0-9_-]*|\[[^\]]*\]))?)$/
/** What may follow a variant's bracketed value: nothing, or its `/label` — a name, an arbitrary
 *  `[label]`, or empty (`group-hover/:`), each of which Tailwind 3.4 and 4.1 make (#481 review). */
const LABEL_RE = /^(?:\/(?:[A-Za-z0-9_-]*|\[[^\]]*\]))?$/
/** Where the bracket or parenthesis at `from` in `seg` closes (-1: it does not). */
function groupEnd(seg, from) {
  let depth = 0, quote = null
  for (let i = from; i < seg.length; i++) {
    const ch = seg[i]
    if (ch === '\\') { i++; continue }
    if (quote) { if (ch === quote) quote = null; continue }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '[' || ch === '(') depth++
    else if ((ch === ']' || ch === ')') && --depth === 0) return i
  }
  return -1
}

/**
 * Issue #481 — THE variant stripper, the one place a class token is split into its variants and
 * the rest: `classifyClass` (core/resolvers.mjs) and so every rule, `dna start` and `dna check
 * --fix`, the #469 theme-stem rewrite and `unknown-utility` / `contradicting-utilities` (through
 * `splitClassToken`) all read a token's variants here. Splits at every `:` outside brackets
 * `[…]`, parentheses `(…)` and the quotes inside them, so `data-[state=open]:`, `has-[>svg]:`,
 * `supports-[display:grid]:`, `[&_svg]:`, `[&[data-x='a:b']]:`, `has-(--x):`, `group-hover/item:`,
 * `*:`, `**:`, `@md:` and `@[17.5rem]:` are each one variant. → `{ variants, rest, problem }`:
 * `variants` every variant with its colon, byte for byte as written (`''` for none), `rest`
 * what follows them (`!p-2`, `p-2!`, `-mt-2` as written), `problem` null, or why dna cannot
 * tell the variants from the class — `'unbalanced'` (a bracket, parenthesis or quote that does
 * not close, in a token with a `:`), `'empty-segment'` (`hover::p-2`, `:p-2`, `hover:`) or
 * `'unknown-form'` (a segment that is no variant form above, `!hover:p-2`). A token with a
 * `problem` is never classified; the reader counts it (`classStringReader`, kind `variant`).
 */
export function splitVariants(raw) {
  const s = String(raw)
  const cuts = []
  let depth = 0, quote = null, stray = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch === '\\') { i++; continue }
    if (quote) { if (ch === quote) quote = null; continue }
    if (depth > 0 && (ch === '"' || ch === "'")) { quote = ch; continue }
    if (ch === '[' || ch === '(') depth++
    else if (ch === ']' || ch === ')') { if (depth > 0) depth--; else stray = true }
    else if (ch === ':' && depth === 0) cuts.push(i)
  }
  const last = cuts.length ? cuts[cuts.length - 1] + 1 : 0
  const out = { variants: s.slice(0, last), rest: s.slice(last), problem: null }
  if ((depth || quote || stray) && s.includes(':')) { out.problem = 'unbalanced'; return out }
  if (!cuts.length) return out
  let from = 0
  for (const at of [...cuts, s.length]) {
    const seg = s.slice(from, at)
    if (!seg) { out.problem = 'empty-segment'; return out }
    if (at !== s.length && !variantSegmentOk(seg)) { out.problem = 'unknown-form'; return out }
    from = at + 1
  }
  return out
}
function variantSegmentOk(seg) {
  if (!VARIANT_SEGMENT_RE.test(seg)) return false
  // the bracketed / parenthesized value closes where the regex says it does (before the label),
  // not earlier: `data-[a]x[b]` is no variant
  const open = seg.search(/[[(]/)
  if (open < 0) return true
  const end = groupEnd(seg, open)
  return end >= 0 && LABEL_RE.test(seg.slice(end + 1))
}

/**
 * Issue #2: `body` (a class without its variants and its `!`) without the project's Tailwind 3
 * class prefix, its `-` kept in front (`-tw-mt-2` → `-mt-2`), or null when it does not carry the
 * prefix: Tailwind then makes nothing for it, so it is no utility. As Tailwind 3.4 reads it: the
 * sign stands before a prefix that ends in `-` or after any prefix (`-tw-mt-2`, `tw--mt-2`; with
 * the prefix `tw`, `tw-mt-2` is the negative margin and `-twmt-2` is no class). Plain string
 * comparison: a prefix may hold any character. No prefix: `body` as it is.
 */
export function stripClassPrefix(body, prefix) {
  if (!prefix) return body
  if (prefix.endsWith('-') && body.startsWith(`-${prefix}`)) return `-${body.slice(prefix.length + 1)}`
  return body.startsWith(prefix) ? body.slice(prefix.length) : null
}

/**
 * One class token as written → `{ raw, variants, important, negative, base, lead, trail }`:
 *   - `variants` every variant before the utility, with its colon (`md:hover:`), split at a
 *     colon outside brackets and parentheses (`splitVariants`, #481), so `[&>*]:p-2` and
 *     `data-[state=open]:p-2` keep their arbitrary variants whole;
 *   - `important` `'!'` for `!p-2` (Tailwind 3 and 4), `'!end'` for `p-2!` (Tailwind 4);
 *   - `negative` the `-` of `-mt-2`;
 *   - `base` the utility with all of that taken off (`mt-2`);
 *   - `lead` / `trail` what stands before and after `base` in `raw`, so a suggestion for the
 *     base is written back in the token's own form (`lead + base + trail === raw`).
 * `null` for an empty token or one that is only variants.
 * #2: `prefix`, the project's Tailwind 3 class prefix: `base` is then the utility without it, and
 * `lead` holds it where it is written (`hover:-tw-mt-2` → lead `hover:-tw-`, base `mt-2`), so a
 * suggestion keeps the prefix. A token without the prefix is no Tailwind class: `null`. An
 * arbitrary property (`[mask-type:alpha]`) takes no prefix and is read as it is.
 */
export function splitClassToken(raw, prefix = '') {
  let { variants, rest: base } = splitVariants(raw)
  let important = ''
  if (base.startsWith('!')) { important = '!'; base = base.slice(1) } else if (base.endsWith('!')) { important = '!end'; base = base.slice(0, -1) }
  if (prefix && !base.startsWith('[')) {
    const bare = stripClassPrefix(base, prefix)
    const negative = bare != null && bare.startsWith('-')
    const utility = negative ? bare.slice(1) : bare
    if (!utility) return null
    const trail = important === '!end' ? '!' : ''
    return { raw: String(raw), variants, important, negative, base: utility, lead: variants + (important === '!' ? '!' : '') + base.slice(0, base.length - utility.length), trail }
  }
  let negative = false
  if (base.startsWith('-')) { negative = true; base = base.slice(1) }
  if (!base) return null
  const lead = variants + (important === '!' ? '!' : '') + (negative ? '-' : '')
  const trail = important === '!end' ? '!' : ''
  return { raw: String(raw), variants, important, negative, base, lead, trail }
}

/**
 * Issue #487 — THE reader of a class's two other modifiers, on top of `splitClassToken` (which
 * separates the important modifier: `!p-2` and `md:!p-2` in Tailwind 3 and 4, `p-2!` in 4) and
 * `splitVariants`: the trailing arbitrary slash modifier `/[.3]` (`bg-[#2f79da]/[.3]`) and Tailwind 4's `/(--o)`. After a
 * colour utility it is an opacity, after `text-*` a line height; the class is judged without it either way. A bare `/30` is
 * not read here (`readClass` takes it off as it always did). → `{ variants, important, body,
 * slash, problem }`:
 *   - `important` `''`, `'!'` or `'!end'` (`splitClassToken`'s);
 *   - `body` the class without the variants, the `!` and the `/[…]` (`-mt-2`, `bg-[#2f79da]`);
 *   - `slash` the `/[…]` as written, `''` for none;
 *   - `problem` null, or why dna cannot tell the class from its modifiers: `'important'` (a second
 *     `!`: `!!p-2`, `!p-2!`, `-!p-2`), `'unbalanced'` (a bracket, parenthesis or quote that does
 *     not close in a token with a `/[`, a `/(` or a `!`), `'slash'` (`/[]`, `/()`, a `/[` inside the `/[…]`,
 *     a control or format character in it (ESC, a line break, a bidi mark), text after its `]`, or two `/[…]`). A token the variants cannot be told
 *     apart in (`splitVariants`' `problem`) is the variant reader's: `problem` null here.
 * One linear pass over the token (`groupEnd` runs once, from the one `/[`): no backtracking, no
 * rescan. A token with no `!` and no `/[` is returned as it is, so a project without these
 * shapes reads nothing differently.
 */
export function splitModifiers(raw) {
  const s = String(raw)
  const none = (variants, body) => ({ variants, important: '', body, slash: '', problem: null })
  const sv = splitVariants(s)
  if (sv.problem) return none(sv.variants, sv.rest)
  if (!sv.rest.includes('!') && !sv.rest.includes('/[') && !sv.rest.includes('/(')) return none(sv.variants, sv.rest)
  const t = splitClassToken(s)
  // a lone `!` (or `-`, or only variants): nothing to read, as before
  if (!t) return none(sv.variants, sv.rest)
  const out = { variants: sv.variants, important: t.important, body: (t.negative ? '-' : '') + t.base, slash: '', problem: null }
  if (t.base.startsWith('!') || t.base.endsWith('!')) { out.problem = 'important'; return out }
  const base = t.base
  let depth = 0, quote = null, stray = false, at = -1, many = false
  for (let i = 0; i < base.length; i++) {
    const ch = base[i]
    if (ch === '\\') { i++; continue }
    if (quote) { if (ch === quote) quote = null; continue }
    if (depth > 0 && (ch === '"' || ch === "'")) { quote = ch; continue }
    if (ch === '[' || ch === '(') depth++
    else if (ch === ']' || ch === ')') { if (depth > 0) depth--; else stray = true }
    else if (ch === '/' && depth === 0 && (base[i + 1] === '[' || base[i + 1] === '(')) { if (at >= 0) many = true; else at = i }
  }
  if ((depth || quote || stray) && (at >= 0 || base.includes('/[') || base.includes('/(') || t.important)) { out.problem = 'unbalanced'; return out }
  if (at < 0) return out
  const end = groupEnd(base, at + 1)
  const inner = end < 0 ? '' : base.slice(at + 2, end)
  if (many || end !== base.length - 1 || !inner || inner.includes('[') || /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(inner)) { out.problem = 'slash'; return out }
  out.slash = base.slice(at)
  out.body = (t.negative ? '-' : '') + base.slice(0, at)
  return out
}

/** #487 — a token whose `!` or `/[…]` dna cannot tell from the class (`splitModifiers`' `problem`), else null. */
export const modifierProblem = (t) => (t.includes('!') || t.includes('/[') || t.includes('/(') ? splitModifiers(t).problem : null)

/** A token as `dna check` echoes it in a line that names it: at most 80 characters, control and
 *  format characters (a CR, U+2028, a bidi mark) written `\uXXXX` (`\u{XXXXX}` above U+FFFF), counted by code point. */
export function showToken(t) {
  const out = []
  let n = 0
  for (const ch of String(t)) { // by code point: an astral character is never cut in two
    if (n++ === 80) { out.push('…'); break }
    if (!/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(ch)) { out.push(ch); continue }
    const cp = ch.codePointAt(0)
    out.push(cp > 0xffff ? `\\u{${cp.toString(16).toUpperCase()}}` : `\\u${cp.toString(16).padStart(4, '0')}`)
  }
  return out.join('')
}

/** A base that carries an arbitrary value or property (`p-[13px]`, `[mask-type:alpha]`,
 *  Tailwind 4's `bg-(--brand)`): never a typo — Tailwind takes what is in the brackets. */
export const isArbitraryBase = (base) => /[[(]/.test(base)

/** `bg-primry/50` → `{ stem: 'bg-primry', modifier: '/50' }`: the part after the last `/`
 *  outside brackets is an opacity or line-height modifier. `w-1/2` reads as `w-1` + `/2`
 *  here too; the caller asks Tailwind about the whole token first, so that is harmless. */
export function splitModifier(base) {
  let depth = 0
  for (let i = base.length - 1; i >= 0; i--) {
    const ch = base[i]
    if (ch === ']' || ch === ')') depth++
    else if ((ch === '[' || ch === '(') && depth > 0) depth--
    else if (ch === '/' && depth === 0 && i > 0) return { stem: base.slice(0, i), modifier: base.slice(i) }
  }
  return { stem: base, modifier: '' }
}

/**
 * The class names one stylesheet defines, read from a parsed PostCSS root (any syntax
 * PostCSS parses: CSS, SCSS, LESS): every `.name` in a rule's selector — nested SCSS/LESS
 * selectors resolved against their parents (`.btn { &-primary {} }` defines `btn-primary`),
 * escapes undone (`.hover\:x` defines `hover:x`) — and Tailwind 4's `@utility name`.
 * `@utility tab-*` defines a family: its `tab-` goes into `prefixes`.
 * → `{ names: Set<string>, prefixes: Set<string> }`. The selector is text the parser already
 * pulled out; this only reads the class names in it.
 */
export function cssClassNamesOf(root, into = { names: new Set(), prefixes: new Set() }) {
  const CLASS_RE = /\.((?:\\[0-9a-fA-F]{1,6}\s?|\\[^0-9a-fA-F\n]|[\w-]|[^\x00-\x7f])+)/g
  const unescape = (s) => s.replace(/\\([0-9a-fA-F]{1,6})\s?|\\(.)/g, (_, hex, ch) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : ch))
  const selectorsOf = (rule) => {
    const own = String(rule.selector ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    let parent = rule.parent
    while (parent && parent.type !== 'rule' && parent.type !== 'root') parent = parent.parent
    if (!parent || parent.type !== 'rule') return own
    const outer = selectorsOf(parent)
    return own.flatMap((s) => (s.includes('&') ? outer.map((o) => s.split('&').join(o)) : outer.map((o) => `${o} ${s}`)))
  }
  try {
    root.walkRules((rule) => {
      for (const sel of selectorsOf(rule)) {
        CLASS_RE.lastIndex = 0
        let m
        while ((m = CLASS_RE.exec(sel))) into.names.add(unescape(m[1]))
      }
    })
    root.walkAtRules('utility', (at) => {
      const name = String(at.params ?? '').trim()
      if (!name) return
      if (name.endsWith('-*')) into.prefixes.add(name.slice(0, -1))
      else into.names.add(name)
    })
  } catch { /* a root the walker cannot walk defines nothing it can read */ }
  return into
}

/** The CSS properties a utility's CSS sets (`root` a parsed PostCSS root of it): its
 *  declarations' properties (custom properties only when it sets nothing else), never an
 *  `@property` rule's descriptors (`syntax`, `inherits`, `initial-value`), which register a
 *  custom property and set nothing (#368 review). */
export function propsOfRoot(root) {
  const all = new Set()
  const inProperty = (d) => { for (let p = d.parent; p; p = p.parent) if (p.type === 'atrule' && String(p.name).toLowerCase() === 'property') return true; return false }
  try { root.walkDecls((d) => { if (!inProperty(d)) all.add(d.prop) }) } catch { /* nothing readable */ }
  const plain = [...all].filter((p) => !p.startsWith('--'))
  return new Set(plain.length ? plain : all)
}

/** The edit distance (Levenshtein: one insertion, deletion or substitution each counts 1)
 *  between `a` and `b`, or `max + 1` as soon as it is known to be larger than `max`. */
export function boundedDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      cur.push(v)
      if (v < rowMin) rowMin = v
    }
    if (rowMin > max) return max + 1
    prev = cur
  }
  return prev[b.length]
}

/** The furthest a suggestion may be from the class as written (the Lead's pre-brief, #368). */
export const SUGGESTION_DISTANCE = 2

/** How many suggestions one finding names at most. */
export const SUGGESTION_CAP = 3

/** The names of `names` (an iterable of class names) nearest to `name`, all at the smallest
 *  distance found, and only within `max`: names sharing `name`'s first segment (`text` of
 *  `text-heding`) first, then in code-unit order; at most `cap`. `[]` when none is that near. */
export function nearestNames(name, names, { max = SUGGESTION_DISTANCE, cap = SUGGESTION_CAP } = {}) {
  let best = max + 1
  let found = []
  for (const n of names) {
    if (n === name) continue
    const d = boundedDistance(name, n, Math.min(max, best))
    if (d > max || d > best) continue
    if (d < best) { best = d; found = [] }
    found.push(n)
  }
  const head = (s) => s.split('-')[0]
  const same = head(name)
  found.sort((x, y) => (head(x) === same ? 0 : 1) - (head(y) === same ? 0 : 1) || (x < y ? -1 : x > y ? 1 : 0))
  return found.slice(0, cap)
}

// ── reading class strings ────────────────────────────────────────────────────

/** The functions whose string arguments are class strings inside a `className`. `cva` / `tv`
 *  are not among them since #473: a `cva(…)` / `tv(…)` call is read wherever it is, by its own
 *  positions (`forEachVariantClassString`), and only when it is imported from its package. */
export const BUILTIN_CLASS_HELPERS = Object.freeze(['cn', 'clsx', 'classnames', 'classNames', 'cx', 'twMerge', 'twJoin'])
const CLASS_HELPERS = new Set(BUILTIN_CLASS_HELPERS)
/** The helpers that MERGE (drop the earlier of two conflicting classes). A `classHelpers`
 *  entry (#473) merges only when it says so (`{ "name", "merges": true }`). */
const MERGING_HELPERS = new Set(['cn', 'twMerge'])
const NO_NAMES = new Set()
/** The variant functions and the packages they are read from (#473): `cva` from
 *  class-variance-authority or cva (1.x), `tv` from tailwind-variants. A subpath
 *  (`tailwind-variants/lite`) is the same package. */
const VARIANT_PACKAGES = { cva: ['class-variance-authority', 'cva'], tv: ['tailwind-variants'] }
/** The factories that make a configured variant function (`defineConfig` of cva 1.x returns
 *  `{ cva, cx, compose }`; `createTV` of tailwind-variants returns a `tv`). */
const VARIANT_FACTORIES = { defineConfig: { kind: 'cva', pkgs: VARIANT_PACKAGES.cva }, createTV: { kind: 'tv', pkgs: VARIANT_PACKAGES.tv } }

/** The helper names a className is read with: the built-in ones and `extra` (the validated
 *  `classHelpers` config key, `readClassHelpers`: `[{ name, merges }]`). `read` every name read,
 *  `merge` the ones that merge, `unknown` the ones whose merging is not known (a bare name). */
function helperSet(extra) {
  if (!extra || !extra.length) return { read: CLASS_HELPERS, merge: MERGING_HELPERS, unknown: NO_NAMES }
  const entries = extra.map((e) => (typeof e === 'string' ? { name: e, merges: null } : e))
  return {
    read: new Set([...CLASS_HELPERS, ...entries.map((e) => e.name)]),
    merge: new Set([...MERGING_HELPERS, ...entries.filter((e) => e.merges === true).map((e) => e.name)]),
    unknown: new Set(entries.filter((e) => e.merges == null).map((e) => e.name)),
  }
}
const DEFAULT_HELPERS = helperSet(null)

/** A JS identifier name a `classHelpers` entry must be. */
const IDENTIFIER_RE = /^[A-Za-z_$][\w$]*$/
const HELPER_ENTRY_KEYS = ['name', 'merges']

/**
 * Issue #473 — the `classHelpers` config key: a list of extra helpers read inside a `className` /
 * `class`, each written as its name (`"myCn"`: read like `cn`, but whether it merges is not known)
 * or as `{ "name": "myCn", "merges": true }` (it merges like `cn`: the later of two conflicting
 * classes applies) / `"merges": false` (it does not: like `clsx`). → `{ helpers: [{ name, merges }],
 * problems }` (`merges` null for a bare name): `problems` names what is not used — a value that is
 * not a list, an entry that is not a function name or such an object, a `merges` that is not a
 * boolean, a key nothing reads — never ignored silently. Absent → `{ helpers: [], problems: [] }`.
 */
export function readClassHelpers(cfg) {
  const v = cfg?.classHelpers
  const out = { helpers: [], problems: [] }
  if (v === undefined) return out
  const shown = (x) => JSON.stringify(x) ?? String(x)
  if (!Array.isArray(v)) {
    out.problems.push(`config "classHelpers" is ${shown(v)}, not a list of function names like ["myCn"] — no extra helper is read`)
    return out
  }
  const add = (name, merges) => { if (!out.helpers.some((h) => h.name === name)) out.helpers.push({ name, merges }) }
  v.forEach((entry, i) => {
    const at = `config "classHelpers" entry ${i + 1}`
    if (typeof entry === 'string') {
      if (IDENTIFIER_RE.test(entry)) add(entry, null)
      else out.problems.push(`${at} is ${shown(entry)}, not a function name — it is not read`)
      return
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      out.problems.push(`${at} is ${shown(entry)}, not a function name or { "name", "merges" } — it is not read`)
      return
    }
    const unknown = Object.keys(entry).filter((k) => !HELPER_ENTRY_KEYS.includes(k))
    if (unknown.length) out.problems.push(`${at} has ${unknown.length === 1 ? 'a key' : 'keys'} nothing reads: ${unknown.map((k) => JSON.stringify(k)).join(', ')} — the keys are name, merges`)
    if (typeof entry.name !== 'string' || !IDENTIFIER_RE.test(entry.name)) {
      out.problems.push(`${at} has "name" ${entry.name === undefined ? 'missing' : shown(entry.name)}, not a function name — it is not read`)
      return
    }
    if (entry.merges !== undefined && typeof entry.merges !== 'boolean') {
      out.problems.push(`${at} (${entry.name}) has "merges" ${shown(entry.merges)}, not true or false — it is read as not known to merge`)
      add(entry.name, null)
      return
    }
    add(entry.name, entry.merges === undefined ? null : entry.merges)
  })
  return out
}

/**
 * Issue #482 — the `variantModules` config key: an object mapping a module specifier, exactly as
 * written in the import (`"@/lib/tv"`, `"~/utils/cva"`), to `"cva"` or `"tv"` — the project's own
 * module that defines (or re-exports) that variant function. A file's import from a listed module
 * is read like an import from the package. → `{ modules: Map<specifier, 'cva'|'tv'>, problems }`:
 * `problems` names a value that is not an object, a specifier that is empty, and a value that is not
 * `"cva"` or `"tv"` (that entry is not read) — never ignored silently. The specifier is matched as
 * written: dna resolves no path alias and follows no re-export. Absent → no modules, no problems.
 */
export function readVariantModules(cfg) {
  const v = cfg?.variantModules
  const out = { modules: new Map(), problems: [] }
  if (v === undefined) return out
  const shown = (x) => JSON.stringify(x) ?? String(x)
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    out.problems.push(`config "variantModules" is ${shown(v)}, not an object like { "@/lib/tv": "tv" } — no module is read`)
    return out
  }
  for (const [spec, kind] of Object.entries(v)) {
    const at = `config "variantModules" entry ${shown(spec)}`
    if (!spec.trim()) { out.problems.push(`${at} is not a module specifier — it is not read`); continue }
    if (spec !== spec.trim()) { out.problems.push(`${at} has whitespace around the specifier, so it can never match an import — it is not read`); continue }
    const pkg = Object.keys(VARIANT_PACKAGES).find((k) => matchesPackage(spec, VARIANT_PACKAGES[k]))
    if (pkg) { out.problems.push(`${at} is a package dna already reads as ${pkg} — it is not used`); continue }
    if (kind !== 'cva' && kind !== 'tv') { out.problems.push(`${at} is ${shown(kind)}, not "cva" or "tv" — it is not read`); continue }
    out.modules.set(spec, kind)
  }
  return out
}

/** Whitespace-separated tokens of `text`; a token that touches an interpolation or a `+` on the
 *  side `openStart` / `openEnd` names is not a whole class and is left out. `dropped` (#481) is
 *  set to `{ start, end }` — which side left a token out — when one was. */
function wholeTokens(text, openStart, openEnd, dropped = null) {
  const tokens = String(text).split(/\s+/).filter(Boolean)
  if (tokens.length && openStart && !/^\s/.test(text)) { tokens.shift(); if (dropped) dropped.start = true }
  if (tokens.length && openEnd && !/\s$/.test(text)) { tokens.pop(); if (dropped) dropped.end = true }
  return tokens
}

/**
 * Whether the string `node` inside the JSX `className` initializer `initializer` is a class
 * string: `{ merge }` when it is (`merge` the name of the innermost `cn()` / `twMerge()` call it
 * is in, else null), null when it is not — a string compared (`===`, `!==`, `==`, `!=`, `case`),
 * an element-access key, a tagged template, a string passed to a call that is not a class
 * helper, or (#470) the VALUE of an object property (`clsx({ 'p-2': on })` reads the key, never
 * the value). The one test of the one walk, `forEachClassString`. `helpers` (#473): the
 * helper names to read with (`helperSet`), the built-in ones by default.
 */
export function classStringContext(ts, initializer, node, helpers = DEFAULT_HELPERS) {
  const c = contextOf(ts, initializer, node, helpers)
  return c.refused === undefined ? c : null
}
/** `classStringContext`, saying why a string is not read: `{ merge, mergeUnknown }` when it is
 *  read (`mergeUnknown` the innermost `classHelpers` name not known to merge, when no merging
 *  helper encloses the string — #473 review), `{ refused: <helper name> }` when it is an argument
 *  of a call that is not a class helper (`refused: null` for a callee with no plain name),
 *  `{ refused: false }` for anything else. */
function contextOf(ts, initializer, node, helpers) {
  const COMPARE = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken])
  let merge = null, unknown = null
  for (let n = node, p = node.parent; p && n !== initializer; n = p, p = p.parent) {
    if (ts.isBinaryExpression(p) && COMPARE.has(p.operatorToken.kind)) return { refused: false }
    if (ts.isCaseClause(p) && p.expression === n) return { refused: false }
    if (ts.isElementAccessExpression(p) && p.argumentExpression === n) return { refused: false }
    if (ts.isTaggedTemplateExpression(p)) return { refused: false }
    if (ts.isPropertyAssignment(p) && p.initializer === n) return { refused: false }
    if (ts.isCallExpression(p) && p.arguments.includes(n)) {
      const name = calleeName(ts, p)
      if (!name || !helpers.read.has(name)) return { refused: name ?? null }
      if (helpers.merge.has(name) && !merge) merge = name
      if (helpers.unknown.has(name) && !unknown) unknown = name
    }
  }
  return merge || !unknown ? { merge } : { merge, mergeUnknown: unknown }
}
const calleeName = (ts, call) => (ts.isIdentifier(call.expression) ? call.expression.text : ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : null)

const isJsx = (ts, n) => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)

/** Which sides of `node` a `+` joins to something else: `{ start, end }` (#470). Only the side
 *  that touches the other operand is open — `'p-2 bg-x ' + tone` keeps `p-2` (only its end
 *  touches `tone`); before #470 both sides were taken as open, so the first class of the left
 *  operand was left out too. A parenthesis is looked through. */
function plusSides(ts, node) {
  const isPlus = (p) => !!p && ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.PlusToken
  const up = (n) => { let p = n.parent; while (p && ts.isParenthesizedExpression(p)) { n = p; p = p.parent } return [n, p] }
  // is something joined before (`'left'`) / after (`'right'`) `node`?
  const touches = (side) => {
    let [n, p] = up(node)
    while (isPlus(p) && (side === 'left' ? p.left === n : p.right === n)) [n, p] = up(p)
    return isPlus(p)
  }
  return { start: touches('left'), end: touches('right') }
}

/**
 * THE walk over the class strings of one JSX `className` initializer (`ts` the TypeScript in
 * use, `sf` the source file), #470. Every rule reads its classes through it: the IR rules
 * (`prefer-token-class`, `color-family-allowlist`, `arbitrary-values`, `off-grid-spacing`, …)
 * through the JS/TS file reader (core/reader-jsts.mjs `fileClassStrings`), `unknown-utility` /
 * `contradicting-utilities` through `classStringsOf` (#368), `dna check --fix` (core/fix.mjs,
 * #369), and `dna start`'s observed values (it reads the resolver's items) — so no two of them
 * can disagree about which strings hold classes.
 *
 * Not entered: JSX inside the value (`iconClass={<Icon className="p-2" />}`, #5), whose own attributes
 * are read by themselves.
 * Read: the initializer's string or template literal and every one below it — `cn()` /
 * `clsx()`-style helper arguments, both branches of `?:`, both sides of `&&` / `||` /
 * `??`, array elements, object KEYS (`clsx({ 'p-2': on })`), and the strings inside a
 * template's `${…}`. Not read: what `classStringContext` says is not a class string.
 * #473 — the same walk reads each position of a `cva(…)` / `tv(…)` call
 * (`forEachVariantClassString`); `opts.helpers` is the helper set (`helperSet`: the built-in
 * names and the `classHelpers` config key), `opts.onRefused(name, node)` hears of a string with
 * a whole class left unread only because `name()` is not a class helper.
 * The file-level entry point is `classStringReader` / `forEachFileClassString`.
 *
 * `fn({ node, line, tokens, merge, plus, glued })` is called once per string read, in source order:
 * `line` is the string's own line (1-based); `tokens` its whole classes — a template's static
 * parts are one string, and a token that touches a `${…}` or a `+` is not a whole class and is
 * left out; `merge` the innermost `cn()` / `twMerge()` it is in, else null; `plus` whether the
 * string is joined to other text — by a `+`, or (a string inside a `${…}`) by the template's
 * static text touching that `${…}` — so it is not the whole class and `--fix` never rewrites it.
 * A string with no whole class is handed over too (`tokens: []`). `glued` (#481) says what a token
 * it left out was joined to — `'${…}'` or `'+'` — and is null when it left none out.
 *
 * A string inside a `${…}` is glued to the static text on either side of it when there is no
 * whitespace between (#470 review): in `` `${on ? 'bg-[#2f79da]' : ''}/50` `` the class is
 * `bg-[#2f79da]/50` and in `` `hover:${on ? 'bg-x' : ''}` `` it is `hover:bg-x`, so the token
 * at that edge of every string below the `${…}` is not a whole class and is left out.
 */
export function forEachClassString(ts, sf, initializer, fn, opts = {}) {
  const helpers = opts.helpers ?? DEFAULT_HELPERS
  // #473 — `onRefused(name, node)`: a string with a whole class that is not read only because
  // it is an argument of `name()`, which is not a class helper
  const onRefused = opts.onRefused ?? null
  const lineAt = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
  const NONE = { start: false, end: false }
  // `glued` — the sides an enclosing `${…}` glues every string below it to
  const sidesOf = (node, glued) => { const p = plusSides(ts, node); return { start: p.start || glued.start, end: p.end || glued.end, plusStart: p.start, plusEnd: p.end } }
  // #481 — what a token left out of a read string was joined to: `'${…}'`, `'+'`, or null (none)
  const glueOf = (dropped, side) => (dropped.start ? (side.plusStart ? '+' : '${…}') : dropped.end ? (side.plusEnd ? '+' : '${…}') : null)
  const visit = (node, glued) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const c = contextOf(ts, initializer, node, helpers)
      const side = sidesOf(node, glued)
      const dropped = { start: false, end: false }
      const tokens = wholeTokens(node.text, side.start, side.end, dropped)
      if (c.refused === undefined) fn({ node, line: lineAt(node), tokens, merge: c.merge, mergeUnknown: c.mergeUnknown ?? null, plus: side.start || side.end, glued: glueOf(dropped, side) })
      else if (onRefused && c.refused !== false && tokens.length) onRefused(c.refused, node)
      return
    }
    if (ts.isTemplateExpression(node)) {
      const c = contextOf(ts, initializer, node, helpers)
      const side = sidesOf(node, glued)
      const pieces = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)]
      // a token left out at a `${…}` of this template, or at its own ends (a `+`, an outer `${…}`)
      let glue = null
      // #481 review — a `${…}` that only ever adds a space-led (or space-ended) class, or nothing,
      // does not glue the static token beside it: `` `card${on ? ' on' : ''}` `` reads `card`.
      // Only a `?:` whose two branches are strings (or templates whose own edge text is spaced) counts;
      // an empty branch also needs the
      // text on the far side of the `${…}` to be separated (`` `a${c ? '' : ' x'}b` `` is `ab`) —
      // a whitespace, the template's end, or another such `${…}` (`` `a${p ? ' x' : ''}${q ? ' y' : ''}` ``).
      const n = pieces.length
      const farSide = (j, dir) => {
        const t = pieces[j]
        if (t) return dir === 'after' ? /^\s/.test(t) : /\s$/.test(t)
        // empty: the template's own end, or the next `${…}`, which must be spaced the same way
        if (dir === 'after') return j === n - 1 ? !side.end : spaced(j, 'after')
        return j === 0 ? !side.start : spaced(j - 1, 'before')
      }
      const spaced = (k, dir) => { // the `${…}` of span k, seen from the token before it ('after') or after it ('before')
        let e = node.templateSpans[k].expression
        while (ts.isParenthesizedExpression(e)) e = e.expression
        if (!ts.isConditionalExpression(e)) return false
        const branches = [e.whenTrue, e.whenFalse].map((b) => { while (ts.isParenthesizedExpression(b)) b = b.expression; return b })
        // a branch is a plain string, or a template with its own `${…}` (#481 review): its static text
        // at the edge (the head for 'after', the tail for 'before') decides — an empty one is
        // a `${…}` of unknown text there, never a whole edge. Its own strings are read as usual.
        const plain = (b) => ts.isStringLiteral(b) || ts.isNoSubstitutionTemplateLiteral(b)
        if (!branches.every((b) => plain(b) || ts.isTemplateExpression(b))) return false
        const edge = dir === 'after' ? /^\s/ : /\s$/
        const edgeText = (b) => (plain(b) ? b.text : dir === 'after' ? b.head.text : b.templateSpans[b.templateSpans.length - 1].literal.text)
        if (!branches.every((b) => (plain(b) ? b.text === '' || edge.test(b.text) : edge.test(edgeText(b))))) return false
        return branches.every((b) => !plain(b) || b.text !== '') || farSide(dir === 'after' ? k + 1 : k, dir)
      }
      const tokens = pieces.flatMap((t, i) => {
        const dropped = { start: false, end: false }
        const out = wholeTokens(t, i > 0 ? !spaced(i - 1, 'before') : side.start, i < n - 1 ? !spaced(i, 'after') : side.end, dropped)
        if (!glue) glue = (dropped.start && i > 0) || (dropped.end && i < pieces.length - 1) ? '${…}' : glueOf(dropped, side)
        return out
      })
      if (c.refused === undefined) fn({ node, line: lineAt(node), tokens, merge: c.merge, mergeUnknown: c.mergeUnknown ?? null, plus: side.start || side.end, glued: glue })
      else if (onRefused && c.refused !== false && tokens.length) onRefused(c.refused, node)
      node.templateSpans.forEach((s, i) => {
        const before = i === 0 ? node.head.text : node.templateSpans[i - 1].literal.text
        const after = s.literal.text
        const last = i === node.templateSpans.length - 1
        visit(s.expression, {
          // empty text before: the template's own start (span 0), or the previous `${…}` (glued,
          // unless it only ever ends with whitespace or nothing — #481 review, `spaced`)
          start: before ? !/\s$/.test(before) : (i === 0 ? side.start : !spaced(i - 1, 'before')),
          // empty text after: the template's own end (last span), or the next `${…}` (likewise)
          end: after ? !/^\s/.test(after) : (last ? side.end : !spaced(i + 1, 'after')),
        })
      })
      return
    }
    if (isJsx(ts, node)) return
    node.forEachChild((n) => visit(n, glued))
  }
  visit(initializer, NONE)
}

/** The class strings of one JSX `className` initializer: `[{ line, tokens, merge }]`, one per
 *  string `forEachClassString` reads that holds a whole class. */
export function classStringsOf(ts, sf, initializer) {
  const out = []
  forEachClassString(ts, sf, initializer, (s) => { if (s.tokens.length) out.push({ line: s.line, tokens: s.tokens, merge: s.merge }) })
  return out
}

// ── #473 — cva / tv, `class=`, and what is not read ─────────────────────────────

const matchesPackage = (spec, pkgs) => pkgs.some((p) => spec === p || spec.startsWith(p + '/'))
/** A property name written as a name or a literal; null for a computed one. */
function propName(ts, name) {
  if (!name) return null
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text
  return null
}

/**
 * The local names this file binds to `cva` / `tv` from their packages (`VARIANT_PACKAGES`):
 * `{ names: Map<local, 'cva'|'tv'>, namespaces: Map<local, 'cva'|'tv'> }`. Read from the file's
 * own statements: a named import (`import { cva as v } from 'class-variance-authority'`, not a
 * type-only one), a namespace import (`CVA.cva(…)`), a `const` that is another name for one
 * (`const variants = cva`), and the configured function a factory of the package returns in
 * the same file (`const { cva } = defineConfig(…)` of cva 1.x, `const tv = createTV(…)`). A
 * `cva` imported from anywhere else (a project's own re-export module) is not one: dna cannot
 * see what it is — unless the config lists that module (`variantModules`, #482: `modules`, a
 * Map of specifier → kind, matched as written): a named `cva` / `tv` (or an alias of it) and a
 * namespace import of a listed module are read like the package's. A default import is not: it
 * can be any function of the module.
 */
export function variantBindings(ts, sf, modules = null) {
  const names = new Map(), namespaces = new Map(), factories = new Map(), imports = new Map()
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier) && st.importClause && !st.importClause.isTypeOnly) {
      const spec = st.moduleSpecifier.text
      if (!Object.values(VARIANT_PACKAGES).some((pk) => matchesPackage(spec, pk))) { // #482 — where a local name came from (the unread site's `from`)
        const ic = st.importClause, nb0 = ic.namedBindings
        if (ic.name) imports.set(ic.name.text, { spec, via: 'default' })
        if (nb0 && ts.isNamespaceImport(nb0)) imports.set(nb0.name.text, { spec, via: 'namespace' })
        if (nb0 && ts.isNamedImports(nb0)) for (const el of nb0.elements) if (!el.isTypeOnly) imports.set(el.name.text, { spec, via: 'named' })
      }
      const pkgKind = Object.keys(VARIANT_PACKAGES).find((k) => matchesPackage(spec, VARIANT_PACKAGES[k]))
      const kind = pkgKind ?? modules?.get(spec)
      if (!kind) continue
      const nb = st.importClause.namedBindings
      if (nb && ts.isNamespaceImport(nb)) namespaces.set(nb.name.text, kind)
      if (nb && ts.isNamedImports(nb)) {
        for (const el of nb.elements) {
          if (el.isTypeOnly) continue
          const imported = (el.propertyName ?? el.name).text
          if (imported === kind) names.set(el.name.text, kind)
          const f = VARIANT_FACTORIES[imported]
          if (f && f.kind === kind) factories.set(el.name.text, kind)
        }
      }
      continue
    }
    if (!ts.isVariableStatement(st)) continue
    for (const d of st.declarationList.declarations) {
      const init = d.initializer
      if (!init) continue
      if (ts.isIdentifier(d.name)) {
        if (ts.isIdentifier(init) && names.has(init.text)) names.set(d.name.text, names.get(init.text))
        else if (ts.isPropertyAccessExpression(init) && ts.isIdentifier(init.expression) && namespaces.get(init.expression.text) === init.name.text) names.set(d.name.text, init.name.text)
        else if (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && factories.get(init.expression.text) === 'tv') names.set(d.name.text, 'tv')
      } else if (ts.isObjectBindingPattern(d.name) && ts.isCallExpression(init) && ts.isIdentifier(init.expression) && factories.get(init.expression.text) === 'cva') {
        for (const el of d.name.elements) {
          if (el.dotDotDotToken || !ts.isIdentifier(el.name)) continue
          if ((el.propertyName ? propName(ts, el.propertyName) : el.name.text) === 'cva') names.set(el.name.text, 'cva')
        }
      }
    }
  }
  return { names, namespaces, imports }
}

/**
 * The class strings of one `cva(…)` / `tv(…)` call (`kind`), through the one walk
 * (`forEachClassString`) at each position, so every exclusion of #368 / #470 holds inside
 * each: the base (cva's first argument; the config's `base`, as tv and cva 1.x write it),
 * every value under `variants.<name>.<value>` — for tv a value may be an object of slots, each
 * slot's value read — the top-level `slots.<slot>` (tv), and `class` / `className` of each
 * `compoundVariants[]` / `compoundSlots[]` entry (an object of slots read the same way). Never
 * read: a variant's name, a value's key, `defaultVariants`, a compound entry's conditions
 * (every key but `class` / `className`), `extend`, and anything that is not written in the
 * call itself. A variant name or value key written as a computed key is not read, but the
 * classes under it are.
 *
 * #473 review — returns true when a read position holds something dna does not follow: an
 * identifier (but `undefined`), a property or element access, a spread, a shorthand property,
 * a computed config key, or a call of a function that is not a class helper — `cva(base, {
 * variants })`, `variants: { size: sizes }`, `{ ...sizes }`, `{ sm }`, `compoundVariants: cv`,
 * `sm: foo('p-2')`. The reader counts that call once as unread (`not-followed`), never silently.
 * Checked through arrays, both branches of `?:` and the value sides of `&&` / `||` / `??`.
 */
export function forEachVariantClassString(ts, sf, call, kind, fn, helpers = DEFAULT_HELPERS) {
  let notFollowed = false
  const mark = () => { notFollowed = true }
  const unwrap = (n) => {
    while (n && (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isTypeAssertionExpression(n) || (ts.isSatisfiesExpression && ts.isSatisfiesExpression(n)))) n = n.expression
    return n
  }
  const nothing = (n) => !n || n.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(n) && n.text === 'undefined')
  const AND = ts.SyntaxKind.AmpersandAmpersandToken
  const VALUE_OPS = new Set([AND, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken])
  // is the class expression `n` written here, or does it name something written elsewhere?
  const check = (n) => {
    n = unwrap(n)
    if (nothing(n)) return
    if (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n) || ts.isNumericLiteral(n) || n.kind === ts.SyntaxKind.TrueKeyword || n.kind === ts.SyntaxKind.FalseKeyword || ts.isObjectLiteralExpression(n)) return
    if (ts.isArrayLiteralExpression(n)) { for (const e of n.elements) { if (ts.isSpreadElement(e)) mark(); else check(e) } return }
    if (ts.isConditionalExpression(n)) { check(n.whenTrue); check(n.whenFalse); return }
    if (ts.isBinaryExpression(n)) {
      // `on && 'p-2'`: the left is the condition; `a || 'p-2'`, `a ?? 'p-2'`: both are values. A `+`
      // or a comparison is read by the walk (a token touching `+` is not a whole class).
      if (VALUE_OPS.has(n.operatorToken.kind)) { check(n.right); if (n.operatorToken.kind !== AND) check(n.left) }
      return
    }
    if (ts.isCallExpression(n)) { const name = calleeName(ts, n); if (!name || !helpers.read.has(name)) mark(); return }
    mark()
  }
  const read = (expr) => { check(expr); forEachClassString(ts, sf, expr, fn, { helpers, onRefused: mark }) }
  const isObj = (n) => !!n && ts.isObjectLiteralExpression(n)
  // the properties written in `obj`: [key or null for a computed one, value]; a shorthand, a
  // spread or a method names something written elsewhere
  const entries = (obj) => {
    const out = []
    for (const p of obj.properties) {
      if (ts.isPropertyAssignment(p)) out.push([propName(ts, p.name), p.initializer])
      else mark()
    }
    return out
  }
  // `f(obj)` when `v` is an object written here; `undefined` / `null` hold nothing; else not followed
  const objectAt = (v, f) => { v = unwrap(v); if (isObj(v)) f(v); else if (!nothing(v)) mark() }
  const slotValues = (obj) => { for (const [, v] of entries(obj)) read(v) }
  const classValue = (v) => { const u = unwrap(v); if (isObj(u)) slotValues(u); else read(v) }
  const [a0, a1] = call.arguments.map(unwrap)
  let config = null
  if (isObj(a0)) config = a0
  else if (kind === 'tv') { if (!nothing(a0)) mark() } // tv's one argument is its config
  else {
    if (a0) read(call.arguments[0])
    if (isObj(a1)) config = a1
    else if (!nothing(a1)) mark()
  }
  if (call.arguments.some((a) => ts.isSpreadElement(a))) mark()
  if (!config) return notFollowed
  for (const [key, v] of entries(config)) {
    if (key === null) { mark(); continue }
    if (key === 'base') classValue(v)
    else if (key === 'slots' && kind === 'tv') objectAt(v, slotValues)
    else if (key === 'variants') objectAt(v, (vs) => { for (const [, values] of entries(vs)) objectAt(values, (vals) => { for (const [, cls] of entries(vals)) classValue(cls) }) })
    else if (key === 'compoundVariants' || key === 'compoundSlots') {
      const arr = unwrap(v)
      if (arr && ts.isArrayLiteralExpression(arr)) {
        for (const el of arr.elements) {
          if (ts.isSpreadElement(el)) { mark(); continue }
          objectAt(el, (o) => { for (const [k, cls] of entries(o)) if (k === 'class' || k === 'className') classValue(cls) })
        }
      } else if (!nothing(arr)) mark()
    }
  }
  return notFollowed
}

/** Whether a string with a whole class sits anywhere in `node`'s arguments (a not-imported
 *  `cva` with only empty strings loses nothing). */
function holdsClassText(ts, call) {
  let found = false
  const visit = (n) => {
    if (found) return
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && /\S/.test(n.text)) { found = true; return }
    if (ts.isTemplateExpression(n) && [n.head, ...n.templateSpans.map((s) => s.literal)].some((l) => /\S/.test(l.text))) { found = true; return }
    n.forEachChild(visit)
  }
  for (const a of call.arguments) visit(a)
  return found
}

/** The attributes read as a class list in JSX: React's `className` and (#473) `class`, as
 *  Solid and Preact write it. */
export const CLASS_ATTRIBUTES = new Set(['className', 'class'])

/** The token-axis utility prefixes `unknown-utility` reads (`<prefix>-…`): colour, spacing,
 *  radius and type. A class of any other prefix is never one of its findings. */
export const AXIS_PREFIXES = Object.freeze([
  'bg', 'text', 'border', 'border-x', 'border-y', 'border-t', 'border-r', 'border-b', 'border-l', 'border-s', 'border-e',
  'ring', 'ring-offset', 'outline', 'divide', 'fill', 'stroke', 'shadow', 'decoration', 'accent', 'caret', 'placeholder', 'from', 'via', 'to',
  'p', 'px', 'py', 'pt', 'pr', 'pb', 'pl', 'ps', 'pe', 'm', 'mx', 'my', 'mt', 'mr', 'mb', 'ml', 'ms', 'me',
  'gap', 'gap-x', 'gap-y', 'space-x', 'space-y',
  'rounded', 'rounded-t', 'rounded-r', 'rounded-b', 'rounded-l', 'rounded-s', 'rounded-e', 'rounded-tl', 'rounded-tr', 'rounded-br', 'rounded-bl', 'rounded-ss', 'rounded-se', 'rounded-es', 'rounded-ee',
  'font', 'leading', 'tracking',
].sort((a, b) => b.length - a.length))

/** #5: a prop that passes classes on to a part of a component: `iconClassName`, `containerClassName`. */
const CLASS_NAME_PROP_RE = /^[a-z][A-Za-z0-9]*ClassName$/
/** #5: a prop that may hold classes (`valueClass`) or a value of the domain (`assetClass="residential"`). */
const CLASS_PROP_RE = /^[a-z][A-Za-z0-9]*Class$/
/** #5: a JSX attribute name, as a `classAttributes` entry must be. */
const ATTRIBUTE_NAME_RE = /^[A-Za-z_$][\w$-]*(?::[A-Za-z_$][\w$-]*)?$/

/** #5: how the JSX attribute `name` is read: `'class'` like `className` (`listed`: the
 *  `classAttributes` names), `'guessed'` only when a class in it has a utility's form, null not at all. */
function classAttributeKind(name, listed) {
  if (CLASS_ATTRIBUTES.has(name) || CLASS_NAME_PROP_RE.test(name) || listed?.includes(name)) return 'class'
  return CLASS_PROP_RE.test(name) ? 'guessed' : null
}

/** #5: whether `text` holds a class with the prefix of a utility dna judges (`p-4`, `md:text-sm`,
 *  `rounded-[3px]`). `residential`, `A` and `tier-1` are none. */
function holdsUtility(text, prefix) {
  return String(text).split(/\s+/).some((t) => {
    const base = t && splitClassToken(t, prefix)?.base
    return !!base && AXIS_PREFIXES.some((p) => base.startsWith(`${p}-`))
  })
}

/**
 * #5: the `classAttributes` config key: JSX attribute names read exactly like `className`
 * (`["classes", "tw"]`). → `{ names, problems }`; `loadConfig` (core/lint.mjs) refuses a config with
 * a problem. Absent → none.
 */
export function readClassAttributes(cfg) {
  const v = cfg?.classAttributes
  if (v === undefined) return { names: [], problems: [] }
  const shown = (x) => { const s = JSON.stringify(x) ?? String(x); return s.length > 80 ? `${s.slice(0, 80)}…` : s }
  if (!Array.isArray(v)) return { names: [], problems: [`"classAttributes" is ${shown(v)}, not a list of attribute names`] }
  const ok = (x) => typeof x === 'string' && ATTRIBUTE_NAME_RE.test(x)
  return { names: [...new Set(v.filter(ok))], problems: v.flatMap((x, i) => (ok(x) ? [] : [`"classAttributes" entry ${i + 1} is ${shown(x)}, not an attribute name`])) }
}

/**
 * Issue #473 — THE reader of a JS/TS file's class strings, node by node: `at(node)` is called
 * for every node of the file in source order (the JS/TS resolver calls it from its own walk,
 * so its items keep their order), and hands each class string to `fn` exactly as
 * `forEachClassString` does. It reads:
 *   - every JSX `className` / `class` attribute (`CLASS_ATTRIBUTES`), with the built-in helpers
 *     and the `classHelpers` config names (`opts.helpers`, validated by `readClassHelpers`);
 *     #5: likewise `*ClassName` and the `classAttributes` names (`opts.attributes`), and `*Class` when
 *     it holds a class in a utility's form (its strings then carry `guessed: true`);
 *   - every `cva(…)` / `tv(…)` call this file imports from its package (`variantBindings`),
 *     wherever it is — `const buttonVariants = cva(…)` at module level included
 *     (`forEachVariantClassString`).
 * `unread` lists what it saw and could not read, one entry per expression, never per string:
 *   - `{ line, kind: 'helper', name }` — a `className` / `class` expression with a class string
 *     passed to a function that is not a class helper (`myCn('p-2')`); `name` null for a call
 *     with no plain name; the first such function of the expression names it;
 *   - `{ line, kind: 'not-imported', name }` — a `cva(…)` / `tv(…)` call holding class text
 *     whose `cva` / `tv` this file does not import from the package (a local function, or a
 *     re-export dna cannot see into); `from` / `via` (#482) the module it is imported from and how (`default`, `named`, `namespace`), when it is
 *     imported from one that is not a variant package;
 *   - `{ line, kind: 'not-followed', name }` (#473 review) — an imported `cva(…)` / `tv(…)` call
 *     with a position written by reference (`variants: { size: sizes }`), once per call;
 *   - `{ line, kind: 'glued', name }` (#481) — a `className` / `class` expression or a read `cva(…)`
 *     / `tv(…)` call with a class joined to a `${…}` or a `+` (`` `bg-${tone}` ``, `'bg-' + tone`,
 *     `` `${on ? 'bg-x' : ''}/50` ``): not a whole class, so not read; `name` `'${…}'` or `'+'`,
 *     the first such join of the expression;
 *   - `{ line, kind: 'variant', name }` (#481) — the same, with a class whose variants dna cannot
 *     tell from the class (`splitVariants`' `problem`: an unbalanced bracket, an empty segment, a
 *     segment that is no variant form); `name` the first such token;
 *   - `{ line, kind: 'modifier', name }` (#487) — the same, with a class whose `!` or `/[…]`
 *     modifier dna cannot tell from the class (`splitModifiers`' `problem`: `!!p-2`, `bg-[#fff]/[]`,
 *     `bg-[#fff/[.3`); `name` the first such token, as `showToken` writes it.
 *   - `{ line, kind: 'object', name }` (#5): a `*ClassName`, `*Class` or listed attribute whose value
 *     is, or may be, an object (`classes={{ root: 'p-2' }}`); `name` the attribute's.
 * One entry per kind per expression, at the attribute's or the call's line.
 */
export function classStringReader(ts, sf, opts = {}, fn) {
  const helpers = helperSet(opts.helpers)
  const bound = variantBindings(ts, sf, opts.variantModules)
  const unread = []
  const lineAt = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
  const variantKind = (call) => {
    const e = call.expression
    if (ts.isIdentifier(e)) return bound.names.get(e.text) ?? null
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)) { const k = bound.namespaces.get(e.expression.text); return k && e.name.text === k ? k : null }
    return null
  }
  // a cva / tv call is read where it is (below) when it is imported, and named there when not
  const isVariantName = (name) => name === 'cva' || name === 'tv' || bound.names.has(name)
  // #481 — the strings of one expression, watched for a class joined to a `${…}` / `+` and for a
  // class whose variants cannot be told apart; `close(node)` records each once, at `node`
  const watch = (guessed = false) => {
    let glued = null, variant = null, modifier = null
    const each = (str) => {
      if (str.glued && !glued) glued = str.glued
      if (!variant) for (const t of str.tokens) if (t.includes(':') && splitVariants(t).problem) { variant = t; break }
      if (!modifier) for (const t of str.tokens) if (modifierProblem(t)) { modifier = t; break }
      fn(guessed ? { ...str, guessed } : str)
    }
    const close = (node) => {
      if (glued) unread.push({ line: lineAt(node), kind: 'glued', name: glued })
      if (variant) unread.push({ line: lineAt(node), kind: 'variant', name: variant })
      if (modifier) unread.push({ line: lineAt(node), kind: 'modifier', name: showToken(modifier) })
    }
    return { each, close }
  }
  // #5: a string literal's text, or a template's static text, its pieces apart
  const textOf = (n) => (ts.isTemplateExpression(n) ? [n.head.text, ...n.templateSpans.map((s) => s.literal.text)].join(' ') : n.text)
  const holdsString = (n, test) => ((ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) && test(n)) || (!isJsx(ts, n) && !!n.forEachChild((c) => holdsString(c, test)))
  // the objects an attribute's value may be: itself, or one side of a `?:`, `&&`, `||` or `??`
  const objectsOf = (e) => {
    if (!e) return []
    if (ts.isObjectLiteralExpression(e)) return [e]
    if (ts.isJsxExpression(e) || ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression?.(e)) return objectsOf(e.expression)
    if (ts.isConditionalExpression(e)) return [...objectsOf(e.whenTrue), ...objectsOf(e.whenFalse)]
    return ts.isBinaryExpression(e) ? [...objectsOf(e.left), ...objectsOf(e.right)] : []
  }
  const at = (node) => {
    const name = ts.isJsxAttribute(node) && node.initializer ? node.name.getText(sf) : null
    const attribute = name && classAttributeKind(name, opts.attributes)
    if (attribute) {
      const isUtility = (n) => holdsUtility(textOf(n), opts.classPrefix)
      const objects = CLASS_ATTRIBUTES.has(name) ? [] : objectsOf(node.initializer)
      if (objects.some((o) => holdsString(o, attribute === 'guessed' ? isUtility : (n) => /\S/.test(textOf(n))))) unread.push({ line: lineAt(node), kind: 'object', name })
      if (attribute === 'guessed' && !holdsString(node.initializer, isUtility)) return
      let first
      const w = watch(attribute === 'guessed')
      const inObject = (n) => objects.some((o) => n.pos >= o.pos && n.end <= o.end)
      forEachClassString(ts, sf, node.initializer, (str) => { if (!inObject(str.node)) w.each(str) }, { helpers, onRefused: (name, n) => { if (first === undefined && !inObject(n) && !(name && isVariantName(name))) first = name } })
      if (first !== undefined) unread.push({ line: lineAt(node), kind: 'helper', name: first })
      w.close(node)
      return
    }
    if (ts.isCallExpression(node)) {
      const kind = variantKind(node)
      if (kind) {
        const w = watch()
        if (forEachVariantClassString(ts, sf, node, kind, w.each, helpers)) unread.push({ line: lineAt(node), kind: 'not-followed', name: kind })
        w.close(node)
      }
      else if (ts.isIdentifier(node.expression) && (node.expression.text === 'cva' || node.expression.text === 'tv') && holdsClassText(ts, node)) unread.push({ line: lineAt(node), kind: 'not-imported', name: node.expression.text, ...(bound.imports.has(node.expression.text) ? { from: bound.imports.get(node.expression.text).spec, via: bound.imports.get(node.expression.text).via } : {}) })
    }
  }
  return { at, unread }
}

/** `classStringReader` over the whole file: `fn` per class string, in source order; returns
 *  its `unread` list. */
export function forEachFileClassString(ts, sf, opts, fn) {
  const r = classStringReader(ts, sf, opts, fn)
  const visit = (n) => { r.at(n); n.forEachChild(visit) }
  visit(sf)
  return r.unread
}

/** The one summary of unread class expressions (`[{ file, line, kind, name }]`), for `dna
 *  check`'s closing line and `dna doctor`: `{ total, counts: { '<label>': n }, summary, sites }`,
 *  null when there are none. Labels: `unknown helper <name>`, `a call with no plain name`,
 *  `<cva|tv> not imported from its package`, `<cva|tv> variants written by reference`, (#481)
 *  `a class joined to a ${…}`, `a class joined with +`, `a class whose variants dna cannot
 *  parse`, (#487) `a class whose ! or /[…] modifier dna cannot parse`, (#5) `an object in <attribute>`; most frequent first, then by label. */
export function unreadClassSummary(sites) {
  if (!sites.length) return null
  const labelOf = (s) => (s.kind === 'not-imported' ? `${s.name} not imported from its package` : s.kind === 'not-followed' ? `${s.name} variants written by reference`
    : s.kind === 'glued' ? (s.name === '+' ? 'a class joined with +' : 'a class joined to a ${…}') : s.kind === 'variant' ? 'a class whose variants dna cannot parse'
      : s.kind === 'modifier' ? 'a class whose ! or /[…] modifier dna cannot parse'
      : s.kind === 'object' ? `an object in ${s.name}`
      : s.name ? `unknown helper ${s.name}` : 'a call with no plain name')
  const counts = new Map()
  for (const s of sites) counts.set(labelOf(s), (counts.get(labelOf(s)) ?? 0) + 1)
  const ordered = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const n = sites.length
  const summary = `${n} class expression${n === 1 ? '' : 's'} dna could not read (${ordered.map(([l, c]) => `${l} ×${c}`).join(', ')})`
  const sorted = [...sites].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line)).map((s) => ({ file: s.file, line: s.line, kind: s.kind, name: s.name, label: labelOf(s), ...(s.from !== undefined ? { from: s.from, via: s.via } : {}), ...(s.listed ? { listed: s.listed } : {}) }))
  return { total: n, counts: Object.fromEntries(ordered), summary, sites: sorted }
}

/** The class string of one `@apply` at-rule's parameters: its whole tokens, without
 *  `!important` and without a token holding a preprocessor interpolation or variable. */
export function applyClassString(params) {
  return String(params).split(/\s+/).filter((t) => t && t !== '!important' && !/#\{|@\{|\$/.test(t))
}
