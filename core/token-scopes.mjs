/**
 * `tokenScopes` — WHICH declaration of a custom property is its value (issue #288).
 *
 * A custom property declared under more than one selector or at-rule (`:root` then
 * `.dark`, a media query, a second file) has several values, and `dna start` records
 * one. Without configuration that is the LAST one declared outside the project's declared
 * dark-mode variant (#358, THE DEFAULT RULE below). The config key
 * `tokenScopes: { "prefer": [...] }` names the contexts whose declarations are canonical.
 *
 * `chooseDefinition` is the ONE place the choice is made. `dna start` reads every axis
 * (palette, type, spacing, radius, declared scale, `var()` chains) from the values it
 * picks and writes them to `.dna/identity.yaml`; `dna check`, `dna resolve` and the MCP
 * tools read custom-property VALUES from that identity and nowhere else, so they cannot
 * disagree with it. Opt-in: with no `tokenScopes` key every name is read by the default
 * rule.
 *
 * THE GRAMMAR OF A `prefer` ENTRY. dna prints where a declaration sits as its enclosing
 * selectors and at-rules, outermost first, joined with ` › ` (`declContext`,
 * core/source-css-props.mjs): `:root`, `@layer base › .dark`, `@media (prefers-color-scheme: dark) ›
 * :root`. An entry is written the same way — one or more segments joined with ` › ` —
 * and can be copied from that printout. An entry matches a declaration when, segment by
 * segment, it is the declaration's context
 *   - as printed, or
 *   - with the context's `@layer` segments left out: a cascade layer changes which rule
 *     wins, not which scope the declaration is for, so `:root` matches `@layer base ›
 *     :root`. (An entry may still name the layer: `@layer base › :root` matches only that.)
 * and two segments match when they are equal after whitespace runs are collapsed, or —
 * for a selector segment — when the entry's segment is one selector of the context's
 * comma-separated list (`:root` matches `:root, .light`).
 * Nothing else is interpreted. No regex, no wildcard, no prefix: `:root` does not match
 * `:root.dark`, `.dark :root`, `@media (prefers-color-scheme: dark) › :root`,
 * `@supports (…) › :root` or a rule nested inside it (`:root › .card`); each of those is
 * matched only by an entry that spells it. Matching is case-sensitive and does not
 * rewrite quotes or combinator spacing (`[data-theme="dark"]` is not `[data-theme=dark]`).
 * A nested rule (SCSS, LESS, CSS nesting) is one segment per level, `&` left as written.
 *
 * PRECEDENCE. `prefer` is ordered like the cascade a person would write: a LATER entry
 * overrides an earlier one (`[":root", ".app"]` — the app scope overrides root). Among
 * several declarations in the winning entry's contexts the last declared is read, as it
 * always was. A property no entry matches is read by the default rule below: never dropped.
 *
 * THE DEFAULT RULE (issue #358, ADR-0004). Where no `prefer` entry decides, the LAST
 * definition declared is read — unless it sits under the project's DECLARED dark-mode
 * variant (`darkModeVariant`, `inDarkModeVariant`) and another definition does not: then
 * the last definition declared outside that variant is read. A property whose every
 * definition is in the variant is read as its last one. The variant is only what the
 * project declares — the selector its Tailwind `darkMode` setting names (and that selector
 * on `:root` / `html`), and `@media (prefers-color-scheme: dark)` — plus (#674) the
 * conventional dark selectors `.dark` and `[data-theme=dark]` (`CONVENTIONAL_DARK`, also on
 * `:root` / `html`), with or without a `darkMode` setting; never another name that
 * happens to contain "dark". Everything else (a scoped override such as `.app`) keeps the
 * last-declared rule exactly as before.
 */
import postcss from 'postcss'

/** Joins the segments of a context (`declContext`) and of a `prefer` entry. */
export const CONTEXT_SEP = ' › '
/** The reasons a declaration is the one read. `OUTSIDE_DARK_MODE` (#358): the last one
 *  declared was passed over because it sits under the declared dark-mode variant. */
export const LAST_DECLARED = 'last-declared'
export const TOKEN_SCOPES_PREFER = 'tokenScopes.prefer'
export const OUTSIDE_DARK_MODE = 'last-declared-outside-dark-mode'
/** The media query that is always a dark-mode variant, as the reports print it. */
export const DARK_MEDIA = '@media (prefers-color-scheme: dark)'

const squash = (s) => String(s).replace(/\s+/g, ' ').trim()
const isAtRule = (segment) => segment.startsWith('@')
const isLayer = (segment) => /^@layer(?: |$)/.test(segment)
// `postcss.list.comma` splits a selector list the way the parser does: a comma inside
// `:is(…)` or a quoted attribute value is not a separator.
const segmentMatches = (segment, want) => segment === want || (!isAtRule(segment) && postcss.list.comma(segment).includes(want))
const sequenceMatches = (segments, want) => segments.length === want.length && segments.every((s, i) => segmentMatches(s, want[i]))

/** Does a declaration whose context is `segments` (`declContextSegments`) sit in the
 *  scope `entry` names (a parsed `prefer` entry: `{ text, segments }`)? */
export function scopeMatches(segments, entry) {
  if (sequenceMatches(segments, entry.segments)) return true
  const unlayered = segments.filter((s) => !isLayer(s))
  return unlayered.length !== segments.length && sequenceMatches(unlayered, entry.segments)
}

/** The config's `tokenScopes`, validated: `{ configured, prefer: [{ text, segments }],
 *  problems: [string] }`. `configured` is whether the key is present at all; `prefer`
 *  holds the usable entries in order; every part that cannot do what its author meant is
 *  a sentence in `problems` (reported by `dna start` and `dna doctor`), never silence. */
export function readTokenScopes(cfg) {
  const raw = cfg?.tokenScopes
  if (raw === undefined) return { configured: false, prefer: [], problems: [] }
  const shape = 'use { "prefer": [":root", ".app"] }'
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { configured: true, prefer: [], problems: [`"tokenScopes" is not an object — it does nothing; ${shape}`] }
  const problems = []
  for (const k of Object.keys(raw)) if (k !== 'prefer') problems.push(`"tokenScopes.${k}" is not a known key — it does nothing (the only key is "prefer")`)
  if (!Array.isArray(raw.prefer)) {
    problems.push(`"tokenScopes.prefer" is ${raw.prefer === undefined ? 'missing' : 'not an array'} — "tokenScopes" does nothing; ${shape}`)
    return { configured: true, prefer: [], problems }
  }
  // `[]` is a well-formed list that prefers nothing: valid, and a key that does nothing is
  // said so (a tick for it, #289, read as the key working).
  if (!raw.prefer.length) problems.push(`"tokenScopes.prefer" is empty — "tokenScopes" does nothing; ${shape}`)
  const prefer = []
  raw.prefer.forEach((e, i) => {
    const segments = typeof e === 'string' ? e.split(CONTEXT_SEP.trim()).map(squash) : []
    if (typeof e !== 'string' || segments.some((s) => !s)) { problems.push(`"tokenScopes.prefer[${i}]" (${JSON.stringify(e)}) is not a context — it does nothing; an entry is a selector or at-rule as \`dna start\` prints it, e.g. ":root" or "@media (prefers-color-scheme: dark)${CONTEXT_SEP}:root"`); return }
    const text = segments.join(CONTEXT_SEP)
    if (prefer.some((p) => p.text === text)) { problems.push(`"tokenScopes.prefer[${i}]" repeats ${JSON.stringify(text)} — the repeat does nothing`); return }
    prefer.push({ text, segments })
  })
  return { configured: true, prefer, problems }
}

/** A value of a Tailwind `darkMode` setting as the reports print it, close to how it is
 *  written in the config: `['class', '[data-mode="night"]']`, `'media'`. */
export function darkModeText(v) {
  if (typeof v === 'string') return `'${JSON.stringify(v).slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'")}'`
  if (Array.isArray(v)) return `[${v.map(darkModeText).join(', ')}]`
  if (typeof v === 'function') return 'a function'
  if (v === null || typeof v !== 'object') return String(v)
  try { return JSON.stringify(v) ?? 'an object' } catch { return 'an object' }
}

/** Issue #358 — the project's DECLARED dark-mode variant, from the theme config's Tailwind
 *  `darkMode` setting. `tc` is what `loadTokenConfig` (core/source-tailwind-config.mjs) returned: `null` with
 *  no theme config among the token sources, `{ loaded: false, file }` for one that did not
 *  load, `{ loaded: true, file, darkMode: { set, value, presets, error } }` for one that did.
 *  → `{ selector, config, declared, notRead }`:
 *    - `selector`: the selector `darkMode` names, as written (`.dark` for `'class'`,
 *      `['class']`, `'selector'`, `['selector']`; `<sel>` for `['class', '<sel>']` and
 *      `['selector', '<sel>']` — Tailwind 3's own reading: `[mode, sel = '.dark'] =
 *      [].concat(darkMode)`), or null: then only `@media (prefers-color-scheme: dark)`
 *      is the variant (no `darkMode`, `'media'`, `false`, or a setting not read);
 *    - `config`: the config file it came from; `declared`: the setting as written;
 *    - `notRead`: when the config may declare a selector dna cannot know, why — a sentence
 *      the reports print (a `['variant', …]` setting, any other form, presets that may set
 *      it, a getter that throws, a config that did not load; a Tailwind 4 `@custom-variant
 *      dark` in a token source, `customVariants`). Never a guess.
 *  `customVariants` is `customDarkVariants`' records over the token-source stylesheets: a
 *  `dark` variant Tailwind 4 declares in CSS, which dna does not read as a selector. */
export function darkModeVariant(tc, customVariants = []) {
  const base = configDarkModeVariant(tc)
  if (!customVariants.length) return base
  const at = customVariants.map((v) => `${v.text} in ${v.file}:${v.line}`).join(', ')
  const sentence = `${at} ${customVariants.length === 1 ? 'is a Tailwind 4 custom variant' : 'are Tailwind 4 custom variants'}, which dna does not read`
  return { ...base, notRead: base.notRead ? `${base.notRead}; ${sentence}` : sentence, customVariants: customVariants.map(({ text, file, line }) => ({ text, file, line })) }
}

/** Issue #358 — Tailwind 4 declares its dark variant in CSS: `@custom-variant dark (…);` or
 *  `@custom-variant dark { … }`. The at-rules of that name in one parsed stylesheet (the variant
 *  Tailwind itself names `dark`, so this is not a guess from a selector), as `[{ text, file,
 *  line }]` (`text` the at-rule as written, whitespace collapsed). Never read as a selector. */
export function customDarkVariants(sheet, relFile) {
  const out = []
  sheet.walkAtRules('custom-variant', (a) => {
    if (/^dark(?![\w-])/.test(String(a.params).trim())) out.push({ text: squash(`@custom-variant ${a.params}`), file: relFile, line: a.source?.start?.line ?? 1 })
  })
  return out
}

function configDarkModeVariant(tc) {
  const none = { selector: null, config: null, declared: null, notRead: null }
  if (!tc) return none
  const config = tc.file
  if (!tc.loaded) return { ...none, config, notRead: `${config} did not load, so its Tailwind darkMode setting is not known` }
  const dm = tc.darkMode ?? { set: false }
  if (dm.error) return { ...none, config, notRead: `reading darkMode from ${config} failed (${dm.error})` }
  if (!dm.set) return dm.presets ? { ...none, config, notRead: `${config} sets no darkMode but lists presets, which can set it, and dna does not load presets` } : { ...none, config }
  const declared = darkModeText(dm.value)
  const [mode, sel = '.dark'] = [].concat(dm.value)
  if (mode === 'media' || mode === false) return { ...none, config, declared }
  if ((mode === 'class' || mode === 'selector') && typeof sel === 'string' && squash(sel)) return { selector: squash(sel), config, declared, notRead: null }
  const why = mode === 'variant' ? 'a custom variant, which dna does not read' : 'not a form dna reads (\'media\', \'class\', \'selector\', [\'class\', \'<selector>\'] or [\'selector\', \'<selector>\'])'
  return { ...none, config, declared, notRead: `${config} darkMode: ${declared} is ${why}` }
}

// The selector shapes of the variant `sel` names: `sel` itself and, for a compound selector
// (a class, attribute or pseudo-class — no combinator, no type), `:root<sel>` and `html<sel>`
// (the root element carrying it). A descendant such as `.dark .card` is a scoped rule, not
// the variant. A selector list in `darkMode` is each of its selectors.
function darkShapes(sel) {
  return postcss.list.comma(sel).map(squash).flatMap((s) => {
    const bare = s.replace(/"[^"]*"|'[^']*'/g, '""')
    return /^[.[:#]/.test(s) && !/[\s>+~]/.test(bare) ? [s, `:root${s}`, `html${s}`] : [s]
  })
}

/** Issue #674 — the selectors that are a dark theme by convention, with or without a `darkMode`
 *  setting naming them: Tailwind's default class `.dark` and the `data-theme` attribute set to
 *  `dark` (any quoting), each also on `:root` / `html` (`darkShapes`). Matched as whole selectors
 *  of a rule's list (a Set lookup, no pattern): `.dark .card` or `.darker` is not one, and no other
 *  selector containing "dark" is read as the dark theme (ADR-0004: no name guessing). */
export const CONVENTIONAL_DARK = ['.dark', '[data-theme=dark]', '[data-theme="dark"]', "[data-theme='dark']"]
const CONVENTIONAL_DARK_SHAPES = new Set(CONVENTIONAL_DARK.flatMap((s) => darkShapes(s)))

// `@media …` whose every query requires `(prefers-color-scheme: dark)`: the feature as one of
// the query's `and` terms (whitespace and case do not matter), and no `not` / `or`.
function isDarkMedia(segment) {
  const m = /^@media\s+(.*)$/is.exec(segment)
  if (!m) return false
  const queries = postcss.list.comma(m[1])
  return queries.length > 0 && queries.every((q) => {
    const s = squash(q).toLowerCase()
    if (/^not\b/.test(s)) return false
    return s.split(/\s+and\s+/).some((t) => t.replace(/\s+/g, '') === '(prefers-color-scheme:dark)')
  })
}

/** Issue #358 — is a definition whose context is `segments` under the declared dark-mode
 *  variant `dark` (`darkModeVariant`)? → `'media'` (an enclosing `@media (prefers-color-
 *  scheme: dark)`, with or without a theme config), `'selector'` (its context, `@layer`
 *  segments left out as in `scopeMatches`, is one selector segment each of whose selectors
 *  is a shape of the selector `darkMode` names), or `null`. */
export function inDarkModeVariant(segments, dark) {
  if (segments.some(isDarkMedia)) return 'media'
  const unlayered = segments.filter((s) => !isLayer(s))
  if (unlayered.length !== 1 || isAtRule(unlayered[0])) return null
  const list = postcss.list.comma(unlayered[0]).map(squash)
  if (!list.length) return null
  const shapes = dark?.selector ? darkShapes(dark.selector) : []
  if (list.every((s) => shapes.includes(s))) return 'selector'
  // Issue #674 — the conventional dark-mode selectors are the dark theme whatever `darkMode` says
  // (team-scenario b2: `:root.dark` with no `darkMode` key recorded every dark value as the token)
  return list.every((s) => shapes.includes(s) || CONVENTIONAL_DARK_SHAPES.has(s)) ? 'convention' : null
}

/** THE choice (see the module comment): which of a custom property's definitions — each
 *  `{ segments, … }`, in declaration order — is the one read. Returns `{ def, reason }`,
 *  plus `entry` (the `prefer` entry's text) when `reason` is `TOKEN_SCOPES_PREFER`, and
 *  `passed` (the later definitions passed over, each `{ context, file, line, how }`) when
 *  it is `OUTSIDE_DARK_MODE`. `dark` is the project's dark-mode variant (`darkModeVariant`);
 *  without it only `@media (prefers-color-scheme: dark)` is the variant. */
export function chooseDefinition(defs, prefer = [], dark = null) {
  for (let i = prefer.length - 1; i >= 0; i--) {
    for (let j = defs.length - 1; j >= 0; j--) {
      if (scopeMatches(defs[j].segments, prefer[i])) return { def: defs[j], reason: TOKEN_SCOPES_PREFER, entry: prefer[i].text }
    }
  }
  const passed = []
  for (let j = defs.length - 1; j >= 0; j--) {
    const how = inDarkModeVariant(defs[j].segments, dark)
    if (!how) return passed.length ? { def: defs[j], reason: OUTSIDE_DARK_MODE, passed: passed.reverse() } : { def: defs[j], reason: LAST_DECLARED }
    passed.push({ context: defs[j].context, file: defs[j].file, line: defs[j].line, how })
  }
  return { def: defs[defs.length - 1], reason: LAST_DECLARED } // every definition is in the variant: the last
}

/** Issue #358 — the dark-mode variant as the reports name it: `".dark" (tailwind.config.js
 *  darkMode: ['class']) or @media (prefers-color-scheme: dark)`. */
export function darkModeVariantText(dark) {
  // (#674: the conventional selectors are named unless the declared one is `.dark` itself)
  return dark?.selector ? `${JSON.stringify(dark.selector)} (${dark.config} darkMode: ${dark.declared})${dark.selector === '.dark' ? '' : `, ${CONVENTIONAL_TEXT}`} or ${DARK_MEDIA}` : `${CONVENTIONAL_TEXT} or ${DARK_MEDIA}`
}
/** Issue #674 — the conventional dark-mode selectors as the reports name them. */
export const CONVENTIONAL_TEXT = '.dark / [data-theme=dark] (on :root or html too)'

/** Issue #358 — the line saying a `darkMode` setting was not read (`darkModeVariant`'s
 *  `notRead`), as `dna start` and `dna doctor` print it. */
export const darkModeNotReadLine = (dark) => `darkMode not read: ${dark.notRead} — only ${dark.selector && dark.selector !== '.dark' ? `${JSON.stringify(dark.selector)}, ` : ''}${CONVENTIONAL_TEXT} and ${DARK_MEDIA} count as the dark-mode variant; to choose which value is read, set "tokenScopes"`

/** Issue #358 — why a row's value is not the last one declared: `passed over @layer base ›
 *  .dark, the Tailwind darkMode variant` (`passed`, `chooseDefinition`'s). */
export function darkModeReason(passed) {
  const parts = []
  for (const [how, what] of [['selector', 'the Tailwind darkMode variant'], ['convention', 'a conventional dark-mode selector'], ['media', 'the prefers-color-scheme: dark variant']]) {
    const ctx = [...new Set(passed.filter((p) => p.how === how).map((p) => p.context))]
    if (ctx.length) parts.push(`${ctx.join(', ')}, ${what}`)
  }
  return `passed over ${parts.join('; ')}`
}

/** Issue #262 / #349 — the custom properties declared with more than one value: one record
 *  per name with the definition that is read and every OTHER value, grouped by value with
 *  every place it is declared. `dna start` (its warning block and `redefinedTokens`) and
 *  `dna doctor` (its `token-scopes` line) both read this, so they cannot disagree about
 *  which properties have another value.
 *
 *  `definitions` is name → every definition, in declaration order (`customPropDefinitions`);
 *  `choose(name, defs)` the definition read (`{ def, reason, entry? }`, `chooseDefinition`);
 *  `key(name, def)` a definition's value as it is compared, `same(a, b)` whether two keys
 *  are one value; `shown(name, def)` the value the record carries (default: the key);
 *  `skip(name)` leaves a name out. → `[{ name, value, context, file, line, reason, entry, passed,
 *  others: [{ value, definitions: [{ context, file, line }] }] }]` in `definitions` order. */
export function redefinedRecords(definitions, { choose, key, same, shown = key, skip = () => false }) {
  const records = []
  for (const [name, defs] of definitions) {
    if (defs.length < 2 || skip(name)) continue
    const { def: read, reason, entry, passed } = choose(name, defs)
    const k = key(name, read)
    const others = []
    for (const d of defs.filter((x) => x !== read)) {
      const v = key(name, d)
      if (same(v, k)) continue
      let o = others.find((x) => same(x.key, v))
      if (!o) { o = { key: v, value: shown(name, d), definitions: [] }; others.push(o) }
      if (!o.definitions.some((x) => x.context === d.context && x.file === d.file && x.line === d.line)) o.definitions.push({ context: d.context, file: d.file, line: d.line })
    }
    if (others.length) records.push({ name, value: shown(name, read), context: read.context, file: read.file, line: read.line, reason, entry, passed, others: others.map(({ value, definitions: at }) => ({ value, definitions: at })) })
  }
  return records
}

/** Issue #349 — how the context of a declaration is written as a `prefer` entry: the forms
 *  that `readTokenScopes` accepts with no problem and that `scopeMatches` the context,
 *  shortest first — the context with its `@layer` segments left out (`@layer base › :root`
 *  is written `:root`), then the context as printed. A selector list stays as printed. A
 *  context no entry can spell (a selector holding ` › `) has no form. → `[{ text, segments }]`. */
export function preferEntryForms(segments) {
  const unlayered = segments.filter((s) => !isLayer(s))
  const texts = [...new Set([...(unlayered.length && unlayered.length !== segments.length ? [unlayered.join(CONTEXT_SEP)] : []), segments.join(CONTEXT_SEP)])]
  const forms = []
  for (const text of texts) {
    const r = readTokenScopes({ tokenScopes: { prefer: [text] } })
    if (!r.problems.length && r.prefer.length === 1 && r.prefer[0].text === text && scopeMatches(segments, r.prefer[0])) forms.push(r.prefer[0])
  }
  return forms
}

/** The config text that sets `prefer` to the one entry `text`: valid JSON for one member of
 *  the ds-lint config object (`"tokenScopes": { "prefer": [":root"] }`). */
export const preferSnippet = (text) => `"tokenScopes": { "prefer": [${JSON.stringify(text)}] }`

/** Issue #349 — WHICH `tokenScopes.prefer` entry would make `dna start` read another value:
 *  the fix the redefinition warning (`dna start`) and the `token-scopes` line (`dna doctor`)
 *  print while the key is not set. The ONE place it is worked out, so a later change to the
 *  default choice (ADR-0004) passes its own `current` and gets the same text.
 *
 *  `records` are `redefinedRecords`'; `definitions`, `key` and `same` as there; `current(name)`
 *  the definition read now; `shown(name, def)` a value as the lines print it (default: the key);
 *  `dark` the dark-mode variant (`darkModeVariant`, #358), so an entry that matches nothing for
 *  a property is run through the same default rule `dna start` reads it by.
 *
 *  Worked out per OTHER VALUE, never per spelling: for each declaration of a value other than
 *  the one read, its `preferEntryForms` are tried shortest first, and the first form whose
 *  `chooseDefinition` lands on a declaration in THAT context holding THAT value is the entry
 *  for it — so `@layer base › :root` is written `:root` unless `:root` would also match a
 *  later `:root` and read that one instead. Each entry found is then run over every record:
 *  `names` are the properties whose value it changes and `contexts` the contexts of the
 *  declarations it actually reads for them, not the contexts it was found from.
 *  A value no entry reaches is never dropped:
 *    - `unspellable`, each context no entry can spell (a selector holding ` › `);
 *    - `unreachable`, each value whose every declaration loses, under every form, to another
 *      one the same entry matches — a fallback pair in one block, a `:root` in a later file —
 *      with the declaration read instead (`[{ name, value, context, file, line, instead:
 *      { context, file, line } }]`).
 *  Also `keep`, an entry that changes NO value (it records the choice made now).
 *  → `{ suggestions: [{ entry, snippet, count, names, contexts }], keep: { entry, snippet } |
 *  null, unreachable, unspellable: [context] }`, suggestions by count, then entry. */
export function preferSuggestions(records, definitions, { current, key, same, shown = key, dark = null }) {
  const readNow = (name) => key(name, current(name))
  const changed = (entry) => {
    const names = [], contexts = []
    for (const r of records) {
      const { def } = chooseDefinition(definitions.get(r.name), [entry], dark)
      if (same(key(r.name, def), readNow(r.name))) continue
      names.push(r.name)
      if (!contexts.includes(def.context)) contexts.push(def.context)
    }
    return { names, contexts }
  }
  const entries = new Map() // text → parsed entry, in the order found
  const unspellable = [], unreachable = []
  for (const r of records) {
    const defs = definitions.get(r.name)
    const groups = [] // each other value: { key, defs }
    for (const d of defs) {
      const k = key(r.name, d)
      if (same(k, readNow(r.name))) continue
      const g = groups.find((x) => same(x.key, k))
      if (g) g.defs.push(d); else groups.push({ key: k, defs: [d] })
    }
    for (const g of groups) {
      let reached = false, instead = null, spellable = false
      for (const d of g.defs) {
        const forms = preferEntryForms(d.segments)
        if (!forms.length) { if (!unspellable.includes(d.context)) unspellable.push(d.context); continue }
        spellable = true
        for (const form of forms) {
          const { def } = chooseDefinition(defs, [form], dark)
          if (def.context === d.context && same(key(r.name, def), g.key)) { reached = true; if (!entries.has(form.text)) entries.set(form.text, form); break }
          instead ??= def
        }
        if (reached) break
      }
      if (!reached && spellable) {
        const d = g.defs.find((x) => preferEntryForms(x.segments).length)
        unreachable.push({ name: r.name, value: shown(r.name, d), context: d.context, file: d.file, line: d.line, instead: { context: instead.context, file: instead.file, line: instead.line } })
      }
    }
  }
  const suggestions = [...entries.values()].map((form) => ({ entry: form.text, snippet: preferSnippet(form.text), ...changed(form) }))
    .filter((s) => s.names.length).map(({ entry, snippet, names, contexts }) => ({ entry, snippet, count: names.length, names, contexts }))
    .sort((a, b) => b.count - a.count || (a.entry < b.entry ? -1 : a.entry > b.entry ? 1 : 0))
  let keep = null
  for (const r of records) {
    for (const form of preferEntryForms(current(r.name).segments)) if (!keep && !changed(form).names.length) keep = { entry: form.text, snippet: preferSnippet(form.text) }
  }
  return { suggestions, keep, unreachable, unspellable }
}

/** Issue #349 — the hint as the sentences `dna start` and `dna doctor` print, one per line,
 *  unindented. `config` is the ds-lint config file the key goes in; `command` what re-reads
 *  the values (`dna start --force`, or `dna start` with no identity yet). */
export function tokenScopesHintLines(hint, { config, command, cap = 8 }) {
  const names = (list) => `${list.slice(0, cap).map((n) => `--${n}`).join(', ')}${list.length > cap ? `, … and ${list.length - cap} more` : ''}`
  const prop = (n) => `${n} propert${n === 1 ? 'y' : 'ies'}`
  const at = (d) => `${d.context} (${d.file}:${d.line})`
  const lines = []
  const { suggestions: s, keep, unreachable = [], unspellable = [] } = hint
  if (s.length) {
    lines.push(`to record another value, add ${s.length === 1 ? 'this' : 'one of these'} to ${config}, then run \`${command}\`${s.length > 1 ? ' (to prefer more than one scope, list them in one "prefer" array — a later entry overrides an earlier one)' : ''}:`)
    for (const x of s) lines.push(`  ${x.snippet} — reads ${prop(x.count)} from ${x.contexts.join(', ')} instead: ${names(x.names)}`)
  }
  if (unreachable.length) {
    const rows = unreachable.slice(0, cap).map((u) => `--${u.name} ${JSON.stringify(u.value)} in ${at(u)} (read instead: ${at(u.instead)})`)
    lines.push(`no one-entry "tokenScopes.prefer" list reads ${unreachable.length === 1 ? 'this value' : `these ${unreachable.length} values`} — every entry that matches the declaration also matches a later one, which is read instead; remove the declaration that is not wanted, or move it to a scope of its own: ${rows.join('; ')}${unreachable.length > cap ? `; … and ${unreachable.length - cap} more` : ''}`)
  }
  for (const c of unspellable) lines.push(`${c} cannot be written as a "tokenScopes.prefer" entry (an entry is split at "${CONTEXT_SEP.trim()}"), so no snippet reads the value declared there — move that declaration to a scope an entry can name`)
  if (keep) lines.push(`to keep the values read now and record that choice: add ${keep.snippet} to ${config}`)
  return lines
}

/** Issue #298 — the palette entries whose RECORDED value is no longer the one the config
 *  chooses: the identity was written under another `prefer` (or before the key was set),
 *  and `dna check` still reads the old choice from it. Read from the token sources alone.
 *
 *  `definitions` is name → every definition, in declaration order (`customPropDefinitions`,
 *  core/source-css-props.mjs — the reader `dna start` chooses between); `palette` the identity's;
 *  `dark` the dark-mode variant (#358: the default rule, with or without `prefer`);
 *  `sameValue(recorded, declared)` whether a recorded value is a declaration's value.
 *  An entry is named only when its recorded value IS another declaration's value and is NOT
 *  the chosen one's — so a value `dna start` rewrote on the way in, which matches neither,
 *  is never called stale. Not compared: a name declared once, a name with no palette entry,
 *  an entry of a provenance other than `from: code` (adopted: `dna start --force` keeps it
 *  whatever the sources say), and a chosen definition holding a preprocessor interpolation.
 *  → `[{ name, recorded, recordedContext, now, context, file, line }]`, by name. */
export function staleChoices(definitions, prefer, palette, sameValue, dark = null) {
  const stale = []
  for (const [name, defs] of definitions) {
    const e = Object.hasOwn(palette ?? {}, name) ? palette[name] : null
    if (defs.length < 2 || !e || (e.from && e.from !== 'code')) continue
    const { def } = chooseDefinition(defs, prefer, dark)
    if (def.interpolated || sameValue(e.value, def.value)) continue
    const was = defs.find((d) => d !== def && !d.interpolated && sameValue(e.value, d.value))
    if (was) stale.push({ name, recorded: String(e.value), recordedContext: was.context, now: def.value, context: def.context, file: def.file, line: def.line })
  }
  return stale.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}
