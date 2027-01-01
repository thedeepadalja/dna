/**
 * CSS custom-property NAMES — the one rule every reader shares (issue #262).
 *
 * Before this module each site carried its own idea of a name: `dna start`'s value scan
 * took `--[a-z][\w-]*`, the token model's `varDefs` took `--[a-z0-9-]+`, the checker's
 * `var()` reference matching took `[a-z0-9-]+`, and the alias / tier / consumption scans
 * took `[\w-]+`. Each looked correct alone (design-law test 4). Together they made
 * `--_priv` and `--Upper` vanish from the identity with no skip line, gave `--9lives` a
 * `varDefs` name with no value (written to the identity as a self-referential
 * `var(--9lives)`), and left `var(--Upper)` unread as a reference.
 *
 * WHICH NAMES ARE TOKENS. The CSS grammar: a custom property is a `<dashed-ident>` —
 * `--` followed by one or more identifier code points (ASCII letters, digits, `_`, `-`,
 * any non-ASCII code point) or escapes; `--` on its own is reserved. Names are
 * CASE-SENSITIVE (`--Upper` and `--upper` are two properties) and a digit may come first
 * (`--9lives`). dna accepts exactly that, minus two things it cannot carry:
 *   - an ESCAPE (`--a\:b`, `--a\31`). One name has many escaped spellings and dna does not
 *     decode them, so it could not match the declaration to its `var()` references, and an
 *     escaped `:` would end the key in `.dna/identity.yaml` (the key runs to the first `:`).
 *   - a non-ASCII WHITESPACE code point (U+00A0, U+2028, U+3000, U+FEFF, …). CSS treats
 *     those as identifier characters; the identity file is line- and whitespace-delimited
 *     text, and its reader trims them off a key.
 * A declaration whose property starts `--` and is not such a name is never dropped: every
 * reader gets it from `unsupportedCustomProp` as a NAMED skip with the reason.
 *
 * `var()` REFERENCES are matched with the same name, and since #443 by ONE rule,
 * `STRICT_VAR_REF_SRC` (a whole `var()` call: optional CSS whitespace, optional fallback, #396).
 * `dna start`'s scans (tiers, the `hsl(var())` corroboration, consumption) and `dna check`'s
 * alias and config-reference scans used a looser form (`var(` + any `\s`, then a name,
 * anywhere), so `var(--a b)` and a U+00A0 before or after a name counted as a reference there
 * and not in the resolvers' usage reader (#247). A valid spelling reads exactly as it did.
 */

/** Issue #263 — an object used as a map FROM TOKEN NAMES must have no prototype. A custom
 *  property may be called `--constructor`, `--toString`, `--hasOwnProperty` or
 *  `--__proto__`; on an ordinary `{}` the first three read back `Object.prototype`'s own
 *  members for a name that was never stored (`tiers['constructor']` was a function, so the
 *  identity got `tier: undefined`), and assigning the fourth sets the object's prototype
 *  instead of a key (`--__proto__` lost its value and was reported with `{}`). Every such
 *  map in core/ is made here, or is a `Map`. `Object.entries` / `Object.keys` / `in` /
 *  spread / `JSON.stringify` all work on the result as on any object. */
export const nameKeyed = () => Object.create(null)

/** One name character, as a regex source. */
const NAME_CHAR_SRC = String.raw`(?:[A-Za-z0-9_-]|(?!\s)[^\u0000-\u007F])`
/** A whole name (without the leading `--`), as a regex source with no capture group. */
export const CUSTOM_PROP_NAME_SRC = `${NAME_CHAR_SRC}+`
/** "The name ends here": not followed by another name character, and not by an escape —
 *  so `var(--a\:b)` is never read as a reference to `--a`. */
const NAME_END_SRC = String.raw`(?!${NAME_CHAR_SRC}|\\)`
/** "A name does not start mid-word here" — for scans over text no parser bounded. */
const NAME_START_SRC = String.raw`(?<!${NAME_CHAR_SRC})`

const NAME_RE = new RegExp(`^--(${CUSTOM_PROP_NAME_SRC})$`)

/** `--name` → `name`; null for anything else (not a custom property, or a custom property
 *  whose name dna does not carry — ask `unsupportedCustomProp` which). */
export function customPropName(prop) {
  const m = NAME_RE.exec(String(prop))
  return m ? m[1] : null
}

/** Is `prop` a custom-property declaration at all (a token DEFINITION, never usage)? */
export function isCustomPropDecl(prop) {
  return String(prop).startsWith('--')
}

/** The stable skip-reason name for a custom property whose name dna does not carry. */
export const UNSUPPORTED_TOKEN_NAME = 'unsupported-token-name'

/** Why a `--…` property is not a token name dna carries — a sentence fragment — or null
 *  when it is one (or is not a custom property). */
export function unsupportedCustomProp(prop) {
  const p = String(prop)
  if (!isCustomPropDecl(p) || customPropName(p) != null) return null
  if (p === '--') return '`--` on its own is reserved by CSS and names no custom property'
  if (p.includes('\\')) return 'the name uses a CSS escape, which dna does not decode: it cannot match the name to its `var()` references or carry it as an identity key'
  const ws = /\s/.exec(p)
  if (ws) return `the name contains a whitespace character (U+${ws[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}), which the identity file cannot carry in a key`
  return 'the name has a character outside the custom-property grammar (letters, digits, `_`, `-`, non-ASCII)'
}

// #443 — a CSS comment counts as whitespace where whitespace may stand (`var(/*x*/--a/**/)` is
// `var(--a)` in CSS), so a scan over raw text (a theme config, JS/TS source) reads what the
// usage reader reads after it removes comments. Text with no `/*` matches exactly as before.
// The comment is the UNROLLED form (`/*`, then runs that cannot end it, then `*/`): it can match
// a comment in one way only, so a run of comments never backtracks (`[\s\S]*?\*\/` could stretch
// one comment over the next, which was exponential: `var(` + 28 × `/**/` + `!` took 10 s).
const CSS_WS_SRC = String.raw`(?:[ \t\r\n\f]|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/)*`
/** One `var()` reference as the resolvers read it (#396): `var(` + optional CSS whitespace +
 *  `--name` + optional CSS whitespace, then the call's `)` or the `,` that starts a fallback;
 *  group 1 is the name. The match ends at the name's own end, so a fallback's text is not part
 *  of it (a `var()` inside the fallback is found as its own reference, and a literal in it is
 *  linted as it always was). `NAME_END_SRC` and the explicit CSS-whitespace set keep a name from
 *  running into following text: `var(--a-b)` is not `--a`, `var(--a b)` is no reference, and a
 *  U+00A0 after the name is a character of a different name, not a space. A comment is
 *  whitespace (`CSS_WS_SRC`). */
export const STRICT_VAR_REF_SRC = String.raw`var\(${CSS_WS_SRC}--(${CUSTOM_PROP_NAME_SRC})${NAME_END_SRC}${CSS_WS_SRC}(?=[,)])`

/** Every name referenced by a `var()` call in `text` — `var(--name)`, `var( --name )`,
 *  `var(--name, fallback)` — in order (STRICT_VAR_REF_SRC). */
export function strictVarRefNames(text) {
  return [...String(text).matchAll(new RegExp(STRICT_VAR_REF_SRC, 'g'))].map((m) => m[1])
}
/** The first such name, or null. */
export function firstStrictVarRefName(text) {
  const m = new RegExp(STRICT_VAR_REF_SRC).exec(String(text))
  return m ? m[1] : null
}
/** #443 — the names the alias, tier, consumption and config-reference scans call: the one
 *  rule above (they had a looser one, which disagreed with the usage reader). */
export const varRefNames = strictVarRefNames
export const firstVarRefName = firstStrictVarRefName

// #443 — CSS whitespace only, as STRICT_VAR_REF_SRC: `var( --a)` is no reference
const WHOLE_VAR_REF_RE = new RegExp(String.raw`^var\([ \t\r\n\f]*--(${CUSTOM_PROP_NAME_SRC})[ \t\r\n\f]*(?:,[^()]*)?\)$`, 'i')
/** The name when the WHOLE value is one `var(--name)` / `var(--name, fallback)`; else null. */
export function wholeVarRefName(value) {
  const m = WHOLE_VAR_REF_RE.exec(String(value).trim())
  return m ? m[1] : null
}

const DECL_IN_TEXT_SRC = String.raw`${NAME_START_SRC}--(${CUSTOM_PROP_NAME_SRC})\s*:`
/** Names that LOOK declared (`--name:`) in raw text. Only for text a parser could not
 *  read (a stylesheet whose parse failed): the result marks names as "declared somewhere
 *  dna gave up on", and never becomes a value or an entry. */
export function declaredNamesInText(text) {
  return [...String(text).matchAll(new RegExp(DECL_IN_TEXT_SRC, 'g'))].map((m) => m[1])
}
/** `text` with every `--name: …;` run removed — the JS/TS consumption scan's "a definition
 *  is not a use" step, over source no CSS parser reads. */
export function stripDeclsInText(text) {
  return String(text).replace(new RegExp(String.raw`${NAME_START_SRC}--${CUSTOM_PROP_NAME_SRC}\s*:[^;]*;`, 'g'), '')
}
