/**
 * Read `.dna/identity.yaml` — the canonical identity `dna start` writes.
 *
 * Parses the constrained subset dna emits (two-level sections, inline flow maps with
 * value/from/at/reason, a families.allowed list in either its single-line `[a, b]` form
 * or a multi-line `- name` list with each item optionally review-annotated) — not
 * general YAML. The identity feeds the lint model directly: palette names become colour
 * tokens, scales.type becomes the type scale, scales.spacing the grid, and the optional
 * scales.spacingScale (present only when a project declared one — see model.mjs) the
 * declared spacing-scale array `off-grid-spacing`'s opt-in `mode: "scale"` reads. Issue
 * #124 adds `scales.declaredScale` — CSS custom properties that are real, well-formed
 * lengths (not colors) captured from `dna start`'s token-declaration walk (see
 * `core/start.mjs`'s `isValidLengthValue`). It is a fallback source in the same
 * `off-grid-spacing` `mode: "scale"` precedence chain, below `spacingScale` (see
 * `core/lint.mjs`/`core/model.mjs`) — `spacingScale` stays authoritative when both are
 * present since it comes from a curated Tailwind theme.spacing config, while
 * `declaredScale` is raw, unreviewed CSS custom-property extraction that may mix spacing
 * and radius steps together. Until it's read,
 * `dna start` produces an
 * artifact with zero effect on behaviour — an identity that is written but never read
 * is theatre, and the model preferring it is what makes the seed path real.
 */
import { readProjectText } from './safe-read.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { toPx, colorKey, entryPx, roundPx } from './model.mjs'
export { entryPx }
import { nameKeyed } from './custom-props.mjs'
import { isColorForm, isNamedColor, canonicalSeparators } from './color-forms.mjs'

/**
 * Do two recorded values RENDER the same thing, differing only in spelling?
 *
 * Issue #217. `provLine`'s `at` stability (#201) keyed off raw string equality, so a
 * purely cosmetic reformat in source — `#2E7D32` → `#2e7d32`, `rgb(46,125,50)` →
 * `rgb(46, 125, 50)`, `12px` → `12.0px` — counted as "the value changed" and re-stamped
 * `at` with today's date. That is the same lie #201 set out to remove: `at` records when
 * the value was SET, and nothing about the value was set that day. It also put the entry
 * back into the diff as a value change, which is what buries real changes in noise.
 *
 * ONE definition, read by both sides — `provLine` (which decides whether `at` carries
 * over) and `identityDiff` (which decides whether to report a value change or a
 * reformat). Two separate equivalence tests, one in the writer and one in the differ, is
 * design-law test 4 exactly ("can two extractors disagree about what counts as a
 * source?"): each looks correct alone, and the pair can say the value both did and did
 * not change in the same run.
 *
 * COLOURS go through `normColor`, the one normalisation the rest of the tool already
 * compares colours with — hex case and short-hex expansion, the #151 hsl→hex conversion,
 * and (#175) the normalised original string for `oklch()`/`oklab()`/`lch()`/`lab()`/
 * `hwb()`/`color()`, which have no hex dna will claim. It is applied ONLY when both sides
 * are complete colour forms; `normColor` lowercases anything it does not recognise, and
 * letting a non-colour through it would quietly make every value case-insensitive.
 *
 * ...and then, for COMPARISON ONLY, through `canonicalSeparators`. Round 1 of #217 shipped
 * with `normColor` alone and missed the issue's own named case: `rgb(46,125,50)` →
 * `rgb(46, 125, 50)` still re-stamped `at`. `normColor` canonicalises whitespace only
 * inside the #175 string-function forms; the legacy sRGB trio (`rgb`/`rgba`/`hsl`/`hsla`)
 * deliberately keeps byte-for-byte the normalisation it had before #175 — that is
 * `normColor`'s stability contract, and widening it would move stored values, check output
 * and `dna resolve` output for every existing project. So the respacing is folded in HERE,
 * on a throwaway copy of each side, where it can change what two values are judged to be
 * without changing a byte of what is written. Same rules `normalizeColorFn` documents —
 * collapse internal whitespace runs, no space just inside the parens, alpha separator as
 * exactly ` / ` — plus comma spacing, which is the legacy trio's own argument separator
 * and the one the reported case actually turns on. `normColor` is not touched.
 *
 * Nothing here equates anything a spelling change cannot explain: `rgb(46,125,50)` and
 * `rgb(46,125,51)` are still different, percentage and number forms are still not equated,
 * and `none` is still not `0` — every equivalence this file claims is provable by reading
 * the two strings, never by colour maths dna does not do.
 *
 * LENGTHS are equivalent only when the UNIT is identical and the number is equal —
 * `12px` ≡ `12.0px` ≡ `12.px`, but `1rem` is NOT `16px`. `scales.declaredScale` records
 * raw CSS custom-property text, so it is the one axis that can genuinely carry two
 * spellings of one length (every other numeric axis renders a JS number, which has a
 * single spelling). Equating across units would need a root font size this tool does not
 * know and never measures — the same refusal `core/color-forms.mjs` makes about
 * cross-space colour conversion, for the same reason: an equivalence that cannot be
 * proven is a fabrication.
 */
const LENGTH_SPELLING = /^(-?(?:\d+(?:\.\d*)?|\.\d+))([a-z%]*)$/i
// `canonicalSeparators` — whitespace/separator canonicalisation for COMPARISON ONLY — lives
// in core/color-forms.mjs since #275, where every palette comparison (`colorKey`,
// core/model.mjs) reads it too.
export function valuesRenderEquivalent(a, b) {
  const x = String(a ?? '').trim(), y = String(b ?? '').trim()
  if (x === y) return true
  // #316 — by `colorKey`, the palette comparison: an opaque colour respelled (`#336699` →
  // `rgb(51 102 153)`, `#336699ff`) is a reformat, not a new value
  if (isColorForm(x) && isColorForm(y)) return colorKey(x) === colorKey(y)
  const mx = x.match(LENGTH_SPELLING), my = y.match(LENGTH_SPELLING)
  if (mx && my && mx[2].toLowerCase() === my[2].toLowerCase()) {
    const nx = parseFloat(mx[1]), ny = parseFloat(my[1])
    if (!Number.isNaN(nx) && !Number.isNaN(ny)) return nx === ny
  }
  return false
}

/** Issue #263 — are two DECLARED custom-property values the same value written two ways?
 *  For `dna start`'s "declared with more than one value" report, which compares raw
 *  declaration text and used to list `var(--x)` beside `var( --x )`, and `red` beside
 *  `RED`, as a redefinition. Everything `valuesRenderEquivalent` equates, plus two
 *  spellings-only differences that hold for any CSS value:
 *    - whitespace that separates nothing: runs of it, a space just inside a paren, the
 *      spacing around `,` and `/` (`canonicalSeparators`, the rules already applied to a
 *      colour function) — not when either value carries a quoted string or an escape,
 *      where whitespace is content;
 *    - the case of a keyword that is the WHOLE value and is case-insensitive wherever it
 *      is one: a CSS named colour, `transparent`, `currentcolor`, a CSS-wide keyword.
 *      Nothing else is lowercased: a custom-property name (`var(--Brand)` is not
 *      `var(--brand)`), a custom identifier, a font name and a URL are case-sensitive.
 *  It claims NO equivalence the rest of dna does not: colours are compared by `colorKey`, as
 *  `dna check` and `dna resolve` compare them (#316: `rgb(255, 0, 0)` and `#ff0000` are one
 *  opaque colour; `rgba(255, 0, 0, 0.5)` is another). Kept apart
 *  from `valuesRenderEquivalent`, which also decides when `--force` re-stamps an entry's
 *  `at`: that contract does not move with this report. */
const CASELESS_KEYWORDS = new Set(['transparent', 'currentcolor', 'inherit', 'initial', 'unset', 'revert', 'revert-layer'])
export function declaredValuesEquivalent(a, b) {
  if (valuesRenderEquivalent(a, b)) return true
  const x = String(a ?? '').trim(), y = String(b ?? '').trim()
  if (/^[a-z-]+$/i.test(x) && x.toLowerCase() === y.toLowerCase()) return isNamedColor(x) || CASELESS_KEYWORDS.has(x.toLowerCase())
  if (/["'\\]/.test(x + y)) return false
  return canonicalSeparators(x) === canonicalSeparators(y)
}

/**
 * ---------------------------------------------------------------------------
 * Quoting — ONE writer and ONE reader for a quoted flow-map value (issue #276).
 * ---------------------------------------------------------------------------
 * The writer (`yq` in core/start.mjs and in core/allow.mjs, two copies) escaped through
 * `JSON.stringify`, which emits `\t`, `\n`, `\r`, `\b`, `\f` and `\uXXXX` as well as `\"`
 * and `\\`. The reader unescaped only `\"` and `\\`. So `dna allow --why "a<TAB>b"` wrote
 * `reason: "a\tb"`, the reader took that as the four characters `a\tb`, and the next
 * `--force` wrote `"a\\tb"` — a different reason, reported as "no content change" because
 * both sides had been read the same wrong way. A literal TAB typed between the quotes
 * took three runs to settle. Design-law test 4: a writer and a reader that disagree.
 *
 * Now `quoteValue` is the one writer (both modules import it) and `unquoteValue` its exact
 * inverse: `unquoteValue(quoteValue(s)) === s` for every string. An escape the writer
 * never emits (`\q`, a short `\u12`) is kept as the text it is, backslash included; a raw
 * control character typed between the quotes is kept as that character. The writer then
 * spells either one its own way, which reads back to the same text: a re-spelling, never
 * a change of content.
 */
// U+2028 / U+2029 are escaped too: `JSON.stringify` leaves them raw, and raw they are
// line separators to every editor and to `.` in a regex (#276 review).
export const quoteValue = (s) => (/^[\w./#%() -]*$/.test(s) ? `"${s}"` : JSON.stringify(s).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029'))
const JSON_ESCAPES = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }
/** `"…"` (quotes included) → the text it holds. See `quoteValue`. */
export function unquoteValue(quoted) {
  const s = String(quoted).slice(1, -1)
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch !== '\\' || i === s.length - 1) { out += ch; continue }
    const next = s[i + 1]
    if (Object.hasOwn(JSON_ESCAPES, next)) { out += JSON_ESCAPES[next]; i++; continue }
    const hex = s.slice(i + 2, i + 6)
    if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(hex)) { out += String.fromCharCode(parseInt(hex, 16)); i += 5; continue }
    out += ch
  }
  return out
}

/**
 * Line endings and the file's other framing (issue #276). A CRLF identity was read line by
 * line with a `\r` left on every line, so each header line failed to match the registry of
 * lines dna writes and was reported as a hand comment "not carried forward", quoting the
 * raw carriage return, and the header date read as moved "from none". A UTF-8 BOM did the
 * same to the first header line, and was dropped on write. The file is now read as LF text
 * with no BOM and a final newline, and written back the way the user had it.
 *
 * `splitEol` returns that text and the file's FORM, which `withEol` re-applies:
 *   `eol`           '\r\n' when every line break is CRLF, so an unchanged CRLF file stays
 *                   byte-identical; '\r' when every line break is a lone CR (classic Mac
 *                   endings, issue #322: such a file was read as ONE line, so `--force`
 *                   reported the whole file as a comment not carried forward and `dna
 *                   check` read no identity at all); '\n' otherwise. A CR-only file is
 *                   read line by line like an LF file and written back CR-only — what the
 *                   user had, so there is nothing to say. A file that MIXES CRLF and LF is
 *                   written back as LF and `mixed` counts the CRLF endings that changed —
 *                   the writer states it (`eolClause`). In a file with any LF or CRLF, a
 *                   lone `\r` is not a line break.
 *   `bom`           the file started with a UTF-8 BOM: not text, kept on write.
 *   `finalNewline`  false when the file did not end with a line break: the text read has
 *                   one (so it parses and compares like any other file), and the file is
 *                   written back without it.
 */
export function splitEol(text) {
  let s = String(text)
  const bom = s.startsWith('\uFEFF')
  if (bom) s = s.slice(1)
  const crlf = (s.match(/\r\n/g) || []).length
  const lf = (s.match(/\n/g) || []).length - crlf
  const cr = (s.match(/\r/g) || []).length - crlf
  const crOnly = !crlf && !lf && cr > 0
  let t = crOnly ? s.replace(/\r/g, '\n') : crlf ? s.replace(/\r\n/g, '\n') : s
  const finalNewline = t === '' || t.endsWith('\n')
  if (!finalNewline) t += '\n'
  return { text: t, eol: crOnly ? '\r' : crlf && !lf ? '\r\n' : '\n', mixed: crlf && lf ? crlf : 0, bom, finalNewline }
}
/** LF text written in a file `form` from `splitEol` (none: as it is). */
export function withEol(text, form = {}) {
  let t = String(text)
  if (form.finalNewline === false && t.endsWith('\n')) t = t.slice(0, -1)
  if (form.eol === '\r\n' || form.eol === '\r') t = t.replace(/\n/g, form.eol)
  return form.bom ? '\uFEFF' + t : t
}
/** The clause a writer prints when it turned a mixed file's CRLF endings into LF. */
export const eolClause = (n) => `${n} CRLF line ending${n === 1 ? '' : 's'} written as LF (the file mixed CRLF and LF line endings)`
/** Issue #322 — the file form `splitEol` read, as data (`dna_start_preview`'s `fileForm`):
 *  `{ eol: "\n" | "\r\n" | "\r", bom, finalNewline }`. With no file on disk it is the form
 *  `dna start` writes: LF, no BOM, a final newline. */
export const fileFormOf = (form) => ({ eol: form?.eol ?? '\n', bom: form?.bom ?? false, finalNewline: form?.finalNewline ?? true })

/**
 * Issue #322 — identity text QUOTED IN OUTPUT (never what is stored: the writer is
 * `quoteValue`). An invisible character printed raw shows as nothing: a BOM in the middle
 * of a comment, a zero-width space, joiner or non-joiner, a word joiner, a bidi control
 * (which can also reorder the text around it on screen) — every Unicode format character
 * (`Cf`). #276 escaped the control characters and U+2028 / U+2029; these are escaped the
 * same way, `\uXXXX`.
 */
const INVISIBLE_RE = /[\p{Cf}\u2028\u2029]/gu
// (one `\uXXXX` per UTF-16 unit: a format character above U+FFFF is its surrogate pair, as JSON spells it)
// Exported for identity text printed UNQUOTED (a name, a value in the `--force` diff): the
// same escape, no quotes added, so text without such a character prints as it always did.
export const escapeInvisible = (s) => String(s).replace(INVISIBLE_RE, (ch) => Array.from({ length: ch.length }, (_, i) => '\\u' + ch.charCodeAt(i).toString(16).padStart(4, '0')).join(''))
/** `JSON.stringify` for display: the same text, with invisible characters escaped. */
export const jsonForDisplay = (s) => escapeInvisible(JSON.stringify(String(s)))
/** `"text"`, or the JSON spelling (`jsonForDisplay`) when the text holds a control
 *  character (a raw tab, newline or carriage return would break the printed line), an
 *  invisible character, or a backslash (so a tab, shown `\t`, and the two characters
 *  backslash-t, shown `\\t`, cannot print alike). */
export const quoteForDisplay = (s) => (/[\u0000-\u001f\u007f\u2028\u2029\\\p{Cf}]/u.test(String(s)) ? jsonForDisplay(s) : `"${s}"`)

/**
 * Split one inline flow map — `name: { value: "…", from: …, at: …, reason: "…" }` — into
 * its top-level `key: value` fields.
 *
 * Issue #158 (review round 1). Every field used to be located by running a regex like
 * `/at:\s*…/` against the WHOLE raw line, starting at column 0 with no left boundary. The
 * entry key sits at column 0, so a key ending in `at` (`blue-flat:`) matched the `at:`
 * probe, and the capture then ran to the first `,`/`}` — harvesting `{ value: "#abcdef"`
 * as the recorded date. Same for a key ending in `from`, `reason`, `tier` or `resolves`,
 * and for `value` itself. On base this was inert: a mis-parsed entry was simply
 * re-derived and never written back. #158 routes every non-`code` entry through
 * `adoptedProvLine`, so the invented text would be WRITTEN into the hand-maintained file,
 * destroying the recorded `at` and emitting unbalanced braces — exactly the two laws in
 * `packages/dna/CLAUDE.md` this issue exists to honour ("information must never be
 * invented"; "regex is for values already extracted, never for locating them").
 *
 * So no field is located by scanning the line any more. The brace body is walked once,
 * quote-aware, split on top-level commas, and each segment matched as `key: value`
 * anchored to that segment's own start — a key can no longer be seen as a field name, and
 * a value can no longer run past its own field.
 */
/**
 * THE walk over one inline flow map — issue #259 (review round 2).
 *
 * There were three copies of this walk: `flowFields` (what an entry IS), `flowLoss`
 * (what the reader does not take in) and `canonicalLineCode` in core/start.mjs (whether a
 * rewritten line still says the same thing). Each re-implemented the segmentation and the
 * unquoting, and they disagreed: `flowLoss` tested a `tier` with its quotes still on, so
 * `tier: "semantic"` was reported as a field dna does not carry while `flowEntry` carried
 * it; an empty unknown field was skipped by one and dropped by another, so `owner:`
 * vanished with nothing said; a field written twice was compared as raw text, so
 * `reason: "x", reason: x` was called a loss. Design-law test 4 again — each looked
 * correct alone. All three now read THIS, and nothing else splits or unquotes a flow map.
 *
 * Returns `null` when the line has no `{`. Otherwise:
 *   `before`  text between the key's colon and the `{` ('' on every line dna writes)
 *   `closed`  whether a closing `}` was found
 *   `after`   text after it ('' when there is none, or no `}`)
 *   `segs`    the top-level comma-separated segments, each `{ text, key, value, raw }` —
 *             `text` the trimmed segment; `key`/`value` set when it is `key: value`
 *             (`key` is `null` otherwise), `value` UNQUOTED, `raw` as written.
 */
export function flowSegments(line) {
  const s = String(line)
  const open = s.indexOf('{')
  if (open === -1) return null
  const colon = s.indexOf(':')
  const before = colon !== -1 && colon < open ? s.slice(colon + 1, open).trim() : ''
  const parts = []
  let cur = '', inQuote = false, escaped = false, close = -1
  for (let i = open + 1; i < s.length; i++) {
    const ch = s[i]
    if (escaped) { cur += ch; escaped = false; continue }
    if (inQuote && ch === '\\') { cur += ch; escaped = true; continue }
    if (ch === '"') { inQuote = !inQuote; cur += ch; continue }
    if (!inQuote && ch === '}') { close = i; break }
    if (!inQuote && ch === ',') { parts.push(cur); cur = ''; continue }
    cur += ch
  }
  parts.push(cur)
  const segs = parts.map((seg) => {
    // (`[\s\S]`, not `.`: `.` stops at U+2028 / U+2029 and a raw CR, which a quoted value
    // can hold — #276 review — and the field would then be read as not a field at all)
    const m = seg.match(/^\s*([\w-]+)\s*:\s*([\s\S]*?)\s*$/)
    if (!m) return { text: seg.trim(), key: null, value: null, raw: null }
    let v = m[2]
    // a quoted value is read back through `unquoteValue`, the exact inverse of the writer's
    // `quoteValue` — the previous `"([^"]*)"` capture stopped dead at the first escaped quote.
    const quoted = v.length >= 2 && v.startsWith('"') && v.endsWith('"')
    if (quoted) v = unquoteValue(v)
    return { text: seg.trim(), key: m[1], value: v, raw: m[2], quoted }
  })
  return { before, closed: close !== -1, after: close === -1 ? '' : s.slice(close + 1).trim(), segs }
}

const flowFields = (line) => {
  const walk = flowSegments(line)
  if (!walk) return null
  const fields = new Map()
  // which fields (their copy that is read) were quoted — see `flowEntry`'s `reason`
  fields.quoted = new Set()
  // a field written twice: the LAST one is the one read
  for (const seg of walk.segs) if (seg.key != null) { fields.set(seg.key, seg.value); if (seg.quoted) fields.quoted.add(seg.key); else fields.quoted.delete(seg.key) }
  return fields
}

const flowValue = (line) => {
  const v = flowFields(line)?.get('value')
  return v == null ? null : v.trim()
}
// optional tier annotations — inferred by dna start from the resolution graph, never
// required: a flat one-tier project has no tier fields and nothing here activates.
// Issue #139 — also capture `from`/`at`/`reason` (previously discarded here), so
// callers (`dna start --force`'s preservation mechanism) can tell a deliberately
// adopted entry (`from: "dna allow"`, or any non-"code" origin) apart from a routine
// `from: code` observation, and carry the former through verbatim. Additive fields only
// — every existing consumer that reads `.value`/`.tier`/`.resolves` is unaffected.
// The fields of an entry's flow map the model has a slot for — ONE list, read by
// `flowEntry` (what is taken in) and by `flowLoss` (what, therefore, is not).
const TIERS = /^(primitive|semantic|component)$/
// #692 — `in`: the files an adopted value is legal in (core/allow-scope.mjs); absent = every file
const ENTRY_TEXT_FIELDS = ['resolves', 'from', 'at', 'reason', 'in']
const ENTRY_FIELDS = new Set(['value', 'tier', ...ENTRY_TEXT_FIELDS])
/** The same list, for core/start.mjs's `canonicalLineCode` (which fields may be empty). */
export { ENTRY_FIELDS as ENTRY_FIELD_NAMES }
const flowEntry = (line) => {
  const fields = flowFields(line)
  const value = fields?.get('value')
  if (value == null) return null
  const entry = { value: value.trim() }
  const tier = fields.get('tier')
  if (tier && TIERS.test(tier)) entry.tier = tier
  for (const k of ENTRY_TEXT_FIELDS) {
    const v = fields.get(k)
    // #276 — a QUOTED reason is taken exactly as written: its quotes say where it starts
    // and ends, and the writer quotes every reason. Trimming it turned `--why "a<newline>"`
    // into a different reason on the next `--force` (write → parse → write not a fixed
    // point). An unquoted one, and every other field, is trimmed as before.
    // #692 — an EMPTY `in` is kept: it names no file, so the entry covers none (core/allow-scope.mjs),
    // where dropping it would make the entry legal in every file
    if (v != null && (v !== '' || k === 'in')) entry[k] = k === 'reason' && fields.quoted.has(k) ? v : v.trim()
  }
  return entry
}

/**
 * ---------------------------------------------------------------------------
 * Generated annotations — ONE definition, read by the writer and the reader.
 * ---------------------------------------------------------------------------
 * Issue #201. `dna start --force` re-renders every extracted entry, and each rendered
 * line may carry a trailing `# …` review annotation the tool itself generated. A human
 * hand-maintaining this file (the header tells them to) writes trailing comments of
 * their own on the same lines. Telling the two apart is the whole preservation
 * mechanism: a generated note is disposable (the next extraction re-derives it), a
 * hand-written one is irreplaceable — destroying it is the design law's sharpest case,
 * a write with no re-run (`packages/dna/CLAUDE.md`).
 *
 * The list below is the single registry. `core/start.mjs` composes every trailing
 * comment it writes through `mergeAnnotation`, using a string this list recognises, and
 * `humanAnnotation` below strips exactly those strings back out when reading. Two
 * separate lists — one in the writer, one in the reader — is precisely design-law test 4
 * ("can two extractors disagree about what counts as a source?"): each side looks
 * correct alone, and a generator string added to only one of them silently converts a
 * tool-generated note into a "human" one that is then pinned into the file forever, or a
 * human note into a generated one that is then destroyed.
 * `test/force-preserves-annotations.test.mjs` fails if `start.mjs` grows a generated
 * comment string this list does not match.
 *
 * Superseded wordings stay in the list forever. An identity.yaml written by an older dna
 * carries the old text; dropping its pattern would promote that stale generated note to
 * a hand-written one and preserve it permanently.
 */
/** #663 — the note of an entry recorded from the Tailwind theme, the writer's and the reader's one
 *  pattern (core/theme-tokens.mjs writes it): `declared in the Tailwind theme: theme.colors.x
 *  (tailwind.config.js)`. Linear: `\S+` cannot cross the space before `(`, and `.*\)$` is matched once
 *  from the end. */
export const THEME_TOKEN_NOTE_RE = /^declared in the Tailwind theme: ((?:theme\.|@theme --)\S+) \(.*\)$/
export const GENERATED_ANNOTATIONS = [
  /^declared$/,
  // #328 — an entry recorded from a W3C design token (DTCG) file: its token path and file
  // (core/dtcg.mjs `dtcgNote`)
  /^declared as DTCG token \S+ in \S.*$/,
  // #663 — an entry recorded from the Tailwind theme (core/theme-tokens.mjs `themeTokenNote`)
  THEME_TOKEN_NOTE_RE,
  /^seen \d+×$/,
  // Issue #217. A `scales.type` step this run keeps with no observation count of its own
  // (since #240, only a theme-sourced step whose name a usage-derived step held before;
  // before #240, every step on every `--force`) has the previous run's note re-emitted
  // rather than erased
  // (`priorGenerated` in core/start.mjs). Re-emitted
  // VERBATIM it read as this run's finding: "seen 2×" stated in the present tense about a
  // codebase that now uses the size once. The count is real and must not be deleted — it
  // is the last count actually observed — so it is re-emitted with the one fact that was
  // missing, which scan it came from. Registered here because the marked form is still
  // this tool's own generated note and must be recognised as one on the next read, or it
  // would be promoted to a hand-written note and pinned into the file forever.
  /^seen \d+× \(prior scan\)$/,
  /^seen \d+× in usage, declared nowhere — REVIEW: token or delete$/,
  // #316 — an observed colour written in more than one opaque spelling (one entry for all)
  /^seen \d+× in usage \(also written [^()]*(?:\([^()]*\)[^()]*)*\), declared nowhere — REVIEW: token or delete$/,
  /^seen \d+× in usage — REVIEW: keep or drop$/,
  /^seen once — REVIEW: delete if outlier, keep if real step$/,
  // #261 — the same note on a step carried while the theme config was unread
  // (core/start.mjs `markCarriedCounts`): not seen by the run that wrote the line.
  /^seen once \(prior scan\) — REVIEW: delete if outlier, keep if real step$/,
  /^seen once — REVIEW: delete if outlier, keep if real idiom$/,
  // #359 — one criterion for REVIEW (core/backlog.mjs `reviewCandidates`): an observed entry
  // dna has no grounds to question carries its plain count; one it questions carries REVIEW
  // whatever its count; one a reasoned ds-lint-ignore decides at every usage carries that
  // reason in place of REVIEW (`IGNORE_DECIDED`, core/start.mjs). `(prior scan)` is the
  // carried form (`markCarriedCounts`).
  /^seen once(?: \(prior scan\))?$/,
  /^seen \d+×(?: \(prior scan\))? — REVIEW: delete if outlier, keep if real step$/,
  /^seen (?:once|\d+×)(?: \(prior scan\))? — decided by ds-lint-ignore: ".*"$/,
  /^seen \d+× in usage, declared nowhere$/,
  /^seen \d+× in usage \(also written [^()]*(?:\([^()]*\)[^()]*)*\), declared nowhere$/,
  /^seen \d+× in usage(?: \(also written [^()]*(?:\([^()]*\)[^()]*)*\))?, declared nowhere — decided by ds-lint-ignore: ".*"$/,
  /^seen \d+× in usage$/,
  /^seen \d+× in usage — decided by ds-lint-ignore: ".*"$/,
  /^seeded default — not observed in this codebase$/,
  // #674 — a previous palette entry `--force` keeps because a custom property outside the token
  // sources still holds its colour (core/start.mjs `keptColorNote`). Linear: one `.*` before a fixed tail.
  /^kept from the previous identity: \S+ holds it in \S.*, which is not a token source — REVIEW: add that file to "tokenSources", or delete$/,
  // The adopted-but-unobserved note. The first pattern is the pre-#201 wording (#139),
  // kept so an identity written by an older dna does not have it promoted to a
  // hand-written note; the second is the current wording (`ADOPTED_NOTE` just below).
  /^adopted, no longer observed in source — delete if obsolete$/,
  /^adopted; not seen by the static scan \(may be used from data or dynamically\) — delete only if obsolete$/,
  // #275 — `RELATIVE_ENTRY_NOTE`, on an adopted entry whose value is relative colour syntax.
  /^relative colour syntax — computed, never a palette value; legalises nothing: delete it$/,
  // #291 — `UNREAD_VALUE_NOTE`, on a preserved entry whose value has no px.
  /^not read as px — legalises nothing; write a px or rem length$/,
  // Block/section header notes — written on a key line, never on a named entry, so they
  // are never merged with a human note; registered here so the writer-coverage test can
  // account for every generated `#` string start.mjs emits.
  /^spacing values adopted via/,
  /^spacing values seen in usage/,
  /^JS\/TS Tailwind font-size values seen in usage/,
  /^CSS custom properties that are real lengths/,
  /^pill\/circle idiom values/,
  /^recorded, never enforced/,
  /^inherited provenance seed, verbatim$/,
]

/**
 * The note stamped on an adopted entry the fresh source scan did not reproduce.
 *
 * Lives HERE, next to the registry that must recognise it, rather than in the writer:
 * `core/allow.mjs` describes this exact annotation to the user at the moment they adopt a
 * value, and `core/start.mjs` writes it — two surfaces, one sentence. Keeping the string
 * in `start.mjs` would have forced an `allow.mjs → start.mjs` import for a constant, and
 * in practice the copy in `allow.mjs` was simply hand-written, so it kept the pre-#201
 * wording and went on telling users the tool would advise deleting a value it merely
 * could not see — the misleading advice #201 exists to remove, on the one screen a user
 * reads at adoption time. Same class of bug as two annotation lists that can disagree:
 * fixed the same way, by there being only one.
 *
 * Issue #201 reworded it. A STATIC scan not seeing a value is not evidence the value is
 * unused: on a real consumer project it stamped 16 of 23 `dna allow` entries whose
 * colours are genuinely in use, held as data in a TS file (`{ hex: "#207934" }`) and
 * rendered dynamically, which no static colour scan can attribute to a usage site.
 * "Delete if obsolete" read as advice to delete entries in active use — the tool
 * inventing a conclusion from its own blind spot, the fabrication class
 * `packages/dna/CLAUDE.md` names, in prose rather than in a value. The wording now states
 * only what was observed (nothing) and leaves the conclusion to the human. The old string
 * stays registered below so files written by an older dna still read it as generated.
 */
export const ADOPTED_NOTE = 'adopted; not seen by the static scan (may be used from data or dynamically) — delete only if obsolete'

/**
 * `scales.declaredScale.*` lines carry a px readout of their own value — `# 16px`. That
 * is the ONE generated annotation whose text is not self-identifying: `# 12px` is an
 * entirely plausible thing for a human to write, and on any other axis it is certainly
 * theirs. Issue #201 review: a global `/^-?[\d.]+px$/` in the registry classified a
 * hand-written `# 12px` on a declaredScale entry as generated, overwrote it with the
 * entry's real `# 16px`, and reported "identity unchanged" — a silent destructive write,
 * the design law's sharpest case, caused by the guard meant to prevent exactly that.
 *
 * So this pattern is not in the global registry. It applies only when BOTH hold: the
 * line is a `scales.declaredScale.*` entry, AND the comment text is byte-identical to a
 * readout THAT entry legitimately carries — the one the writer is about to emit
 * (`ctx.generated`) or the one the previous run emitted, derived from the value recorded
 * on disk (`ctx.priorValue`; see F7 below). A `# 12px` on an entry whose readout is
 * `16px` matches neither and is therefore a human note, kept and merged. Callers that
 * pass no context get the global registry alone — the safe direction, since an
 * unrecognised generated note is merely kept, while a misrecognised human one is lost.
 *
 * This is the only scoped readout in the registry: px on `declaredScale` is the one
 * generated annotation whose text is not self-identifying. Every other generated note
 * names itself ("declared", "seen 3×", "seeded default — …"), so none of them needs — or
 * has — a rule-scoped case.
 */
const DECLARED_SCALE_PX = /^-?[\d.]+px$/
function isScopedGeneratedAnnotation(t, ctx) {
  if (!ctx || typeof ctx.rule !== 'string') return false
  if (!ctx.rule.startsWith('scales.declaredScale.')) return false
  if (!DECLARED_SCALE_PX.test(t)) return false
  // THIS run's readout.
  if (ctx.generated != null && String(ctx.generated).trim() === t) return true
  // ...and the readout the PREVIOUS run wrote, derived from the value that was recorded
  // on disk. Issue #201 review round 5 (F7): matching only the current readout meant
  // that as soon as the entry's value changed, last run's own `# 16px` no longer matched
  // and was reclassified as a hand-written note — so it was preserved, and the line grew
  // `# 16px · 18px`, then `# 16px · 18px · 20px`, without bound. That is the "never
  // invent" law inverted (the tool's own output preserved as if it were the user's
  // record) and it contradicts the "never accumulated" guarantee stated in the identity
  // header and the README. Recognising either readout keeps the line at exactly one px
  // segment across any number of value changes.
  //
  // Consequence, accepted deliberately: a human who writes `# 16px` on an entry whose
  // value IS 16px has written something byte-identical to the tool's own readout, and
  // nothing on disk can tell them apart. When the value later changes to 18px that
  // segment is treated as the stale readout and replaced by `# 18px`. Same ruling as
  // round 2 — a note indistinguishable from generated output is treated as generated —
  // and it is the safe direction here, since the alternative is the unbounded growth
  // above. A human who wants that note kept writes anything else ("real step: 16px").
  if (ctx.priorValue != null) {
    const px = toPx(String(ctx.priorValue))
    if (px != null && `${px}px` === t) return true
    // Issue #291 — an identity written before `em` stopped being a unit of `toPx` holds
    // `gap: { value: "1.5em" }   # 24px`. That readout is this tool's own (16px per em,
    // the old conversion), and it is recognised here only so the `--force` that drops
    // the entry does not name it as a hand-written note.
    const em = /^(-?(?:\d+(?:\.\d+)?|\.\d+))em$/.exec(String(ctx.priorValue).trim())
    if (em && `${parseFloat(em[1]) * 16}px` === t) return true
  }
  return false
}

/**
 * Issue #291 — the note `dna start --force` writes on a preserved entry whose value has no
 * px (`round: { value: "50%", from: human }`). The entry is the human's and is kept, but it
 * is not a step, and it must not read as one that merely went unobserved.
 */
/** Issue #275 — the note on an adopted palette entry whose value is relative colour syntax
 *  (`dna allow color` accepted a paren-free one before 0.2.22): it is no palette value, so it
 *  legalises nothing. Kept, as every adopted entry is; `dna start` names it too. */
export const RELATIVE_ENTRY_NOTE = 'relative colour syntax — computed, never a palette value; legalises nothing: delete it'
export const UNREAD_VALUE_NOTE = 'not read as px — legalises nothing; write a px or rem length'

/** One identity value with no px, as `dna check` and `dna doctor` name it. */
export function describeUnreadValue(u) {
  return `${escapeInvisible(u.rule)}: ${jsonForDisplay(u.value)} (line ${u.line}) is not read as px — the entry legalises nothing`
}

/**
 * Issue #276 — text in the identity file that the parser does not take in, for `dna check`
 * and `dna doctor`. Before this only `dna start --force` named it, as it dropped it: a file
 * edited by hand and then only checked carried text that affected nothing, with no word.
 *
 * The same records `--force` names (`unreadLines` and `fragments`), minus two kinds already
 * reported elsewhere on these surfaces: a value with no px (`unreadValues`, #291) and a line
 * under `pairs:` (`pairsUnread` / `pairsRepeated`, named by the contrast check, #285).
 * `{ line, rule?, kind, text, kept? }`, in file order.
 */
export function unreadIdentityText(parsed) {
  const pairs = new Set([...(parsed?.pairsUnread ?? []), ...(parsed?.pairsRepeated ?? [])].map((p) => p.line))
  const out = []
  for (const u of parsed?.unreadLines ?? []) if (!pairs.has(u.line)) out.push({ line: u.line, kind: 'unread-line', text: u.text.trim() })
  for (const f of parsed?.fragments ?? []) if (f.kind !== 'value-not-px') out.push({ line: f.line, rule: f.rule, kind: f.kind, text: f.text, ...(f.kept ? { kept: f.kept } : {}) })
  return out.sort((a, b) => a.line - b.line)
}

/** What each kind of unread or dropped text is — ONE wording, for `dna start --force`'s
 *  "not carried forward" list (#259) and for `dna check` / `dna doctor` (#276). */
const UNREAD_TEXT_WHAT = {
  'unread-line': 'a line dna does not read',
  'forbidden-pattern': 'a `forbidden` pattern dna does not write',
  'unknown-field': 'a field dna does not carry',
  'duplicate-field': 'the earlier copy of a field written twice',
  'after-brace': 'text after the entry\'s closing brace',
  'before-brace': 'text between the key and the entry\'s opening brace',
  'not-a-field': 'a part of the entry that is not `key: value`',
  'inline-value': 'text on the line that dna does not read',
  'array-item': 'an array item that is not a number',
  'value-not-px': 'a value dna does not read as px',
  'duplicate-key': 'the line of a key written twice (never in effect)',
}
/** `line N (rule): what: "text"` plus the hint the kind carries. */
export function describeUnreadText(d) {
  // (#322 — `quoteForDisplay`: a control or invisible character in the text is escaped)
  const q = quoteForDisplay
  const what = d.kind === 'comment'
    ? (d.why === 'key-written-twice' ? 'a comment on a key the file had twice' : 'a comment on a line this run no longer writes')
    : (UNREAD_TEXT_WHAT[d.kind] ?? 'text dna does not read')
  const hint = d.kind === 'after-brace' && d.text.startsWith('#') ? ' — not a comment in this file: put a space before the `#`'
    : d.kind === 'duplicate-field' ? ` — the last one, ${q(d.kept)}, is the one read`
      : ''
  return `line ${d.line}${d.rule ? ` (${escapeInvisible(d.rule)})` : ''}: ${what}: ${q(d.text)}${hint}`
}

/**
 * True when `text` is one of this tool's own generated trailing annotations.
 *
 * `ctx` (optional) is `{ rule, generated }` — the entry's rule key and the note the
 * writer is about to emit for it. It only ever ADDS the rule-scoped `declaredScale` px
 * case above; every globally-registered pattern matches with or without it.
 */
export function isGeneratedAnnotation(text, ctx) {
  const t = String(text ?? '').trim()
  if (t === '') return false
  return GENERATED_ANNOTATIONS.some((re) => re.test(t)) || isScopedGeneratedAnnotation(t, ctx)
}

/**
 * Separator between a kept human comment and a freshly generated note on one line.
 * Human part first (it is the half that cannot be regenerated), generated note appended.
 * This round-trips: `humanAnnotation` splits on it and drops the generated segments, so
 * a merged comment never accumulates a second copy of the generated note across re-runs.
 */
export const HUMAN_NOTE_SEP = ' · '

/**
 * The hand-written part of a trailing comment — everything that is not one of this
 * tool's own generated annotations. `null` when the comment is entirely generated (or
 * absent), the common case on a file nobody has annotated yet.
 */
export function humanAnnotation(comment, ctx) {
  if (comment == null) return null
  const parts = String(comment).split(HUMAN_NOTE_SEP).map((s) => s.trim()).filter(Boolean)
  const human = parts.filter((p) => !isGeneratedAnnotation(p, ctx))
  return human.length ? human.join(HUMAN_NOTE_SEP) : null
}

/** The GENERATED segments of a comment — the exact complement of `humanAnnotation`. */
export function generatedAnnotation(comment, ctx) {
  if (comment == null) return ''
  const parts = String(comment).split(HUMAN_NOTE_SEP).map((s) => s.trim()).filter(Boolean)
  return parts.filter((p) => isGeneratedAnnotation(p, ctx)).join(HUMAN_NOTE_SEP)
}

/** Compose one trailing comment from a preserved human note and a fresh generated one. */
export function mergeAnnotation(human, generated) {
  const parts = [human, generated].map((s) => (s == null ? '' : String(s).trim())).filter(Boolean)
  return parts.length ? parts.join(HUMAN_NOTE_SEP) : null
}

/**
 * Split one identity line into its code half and its trailing comment, QUOTE-AWARE.
 *
 * Issue #201. The previous reader stripped comments with `line.replace(/(^|\s)#.*$/, '')`
 * run against raw text — a text-scanning regex with no concept of a quoted string, the
 * exact shape `packages/dna/CLAUDE.md` forbids ("regex is for values already extracted,
 * never for locating them"). A `#` inside a quoted value is not a comment, so a
 * hand-written `reason: "matches ticket #17"` was silently truncated mid-value, and with
 * #201 that truncated text would then be WRITTEN BACK as the preserved reason. This
 * walks the line once with the same quote/escape state machine `flowFields` uses (#158),
 * and only treats a `#` as a comment opener when it is outside quotes AND at the start
 * of the line or preceded by whitespace — the one positional rule the old regex had
 * right (a `#` immediately after a non-space, as in an unquoted `url(#id)`, is not a
 * comment either).
 */
export function splitLineComment(raw) {
  const s = String(raw)
  let inQuote = false, escaped = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (escaped) { escaped = false; continue }
    if (inQuote && ch === '\\') { escaped = true; continue }
    if (ch === '"') { inQuote = !inQuote; continue }
    if (!inQuote && ch === '#' && (i === 0 || /\s/.test(s[i - 1]))) {
      return { code: s.slice(0, i), comment: s.slice(i + 1).trim() }
    }
  }
  return { code: s, comment: null }
}

/**
 * One identity line read as an entry — `{ key, entry, comment }`, or `null` for a blank or
 * comment-only line. `entry` is the parsed flow map (`null` when the line carries none: a
 * block header, a list item, an inline array).
 *
 * Issue #250. `core/allow.mjs` has to find the line it inserts next to, and it used to
 * recognise lines by text shape alone. This is the same per-line read `parseIdentityText`
 * performs (quote-aware comment split, key up to the first `:`, `flowEntry` for the map),
 * exposed so a second module does not grow a second idea of what an entry line is.
 */
export function parseEntryLine(raw) {
  const { code, comment } = splitLineComment(raw)
  const line = code.trimEnd()
  if (!line.trim()) return null
  return { key: line.trim().split(':')[0], entry: flowEntry(line), comment }
}

/**
 * One human-readable sentence per duplicated identity key (issue #229) — the ONE wording
 * `dna check` and `dna doctor` both print, so the two surfaces cannot describe the same
 * broken file differently. Input is `parseIdentityText(...).duplicateKeys`.
 */
export function describeDuplicateKey(d) {
  const lines = d.occurrences.map((o) => o.line)
  const values = d.occurrences.map((o) => `${jsonForDisplay(o.value)} (line ${o.line})`).join(', ')
  return `${escapeInvisible(d.rule)}: key written ${d.occurrences.length}× in .dna/identity.yaml (lines ${lines.join(', ')}) — values ${values}; using ${jsonForDisplay(d.used.value)} from line ${d.used.line} (first occurrence wins), the other line${d.occurrences.length > 2 ? 's are' : ' is'} ignored. Rename or delete the extra line${d.occurrences.length > 2 ? 's' : ''}, or re-run \`dna start --force\` to rewrite the file without duplicates.`
}

export function readIdentity(ROOT) {
  const p = path.join(ROOT, '.dna/identity.yaml')
  if (!fs.existsSync(p)) return null
  return parseIdentityText(readProjectText(p)) // (CRLF read as LF: `splitEol`)
}

/** The top-level keys an identity file has. Anything else is read by nothing. */
const TOP_LEVEL_KEYS = new Set(['palette', 'scales', 'families', 'fonts', 'forbidden', 'intent', 'pairs', 'history'])

/**
 * `key: [a, b]` — the items between the brackets, and whatever else is on the line after
 * the colon (nothing, on every line dna writes). `null` when the line has no `[…]`.
 */
function inlineArray(line) {
  const colon = line.indexOf(':')
  const rest = colon === -1 ? '' : line.slice(colon + 1)
  const m = rest.match(/\[([^\]]*)\]/)
  if (!m) return null
  const items = m[1].trim() === '' ? [] : m[1].split(',').map((s) => s.trim())
  return { items, outside: (rest.slice(0, m.index) + ' ' + rest.slice(m.index + m[0].length)).trim() }
}

/**
 * What one entry line holds that `flowEntry` does not take in — issue #259.
 *
 * `dna start --force` re-renders every entry from the parsed model, so anything on the
 * line the model has no slot for is not written back. Before #259 nothing said which
 * text that was: the run counted a differing line, or (beside an entry change) said
 * nothing at all. This is the reader stating its own blind spots, over the one walk
 * (`flowSegments`) `flowFields` reads, so it cannot disagree with it about where a field
 * ends or what its value is:
 *
 *   `before-brace`     text between the key's colon and the `{`
 *   `after-brace`      text after the closing `}` that is not a comment (`}# note` — the
 *                      `#` needs a space before it to open one)
 *   `not-a-field`      a segment of the map that is not `key: value`
 *   `unknown-field`    a field the model does not have (`owner: "sam"`, and equally an
 *                      empty `owner:` — the key itself is text someone typed), or a
 *                      non-empty `tier` that is not one of the three it knows
 *   `duplicate-field`  a field written twice: the LAST is the one read, so an earlier
 *                      copy holding a different, non-empty VALUE is lost. Values are
 *                      compared unquoted: `reason: "x", reason: x` is one value written
 *                      twice, a re-spelling and not a loss.
 *
 * A KNOWN field with an empty value records nothing and is not a loss. `line` is the code
 * half of the line (comment already split off). Returns `[{ kind, text }]`, empty on
 * every line dna itself writes.
 */
export function flowLoss(line) {
  const walk = flowSegments(line)
  if (!walk) return []
  const out = []
  if (walk.before !== '') out.push({ kind: 'before-brace', text: walk.before })
  const known = []
  for (const seg of walk.segs) {
    if (seg.key == null) { if (seg.text !== '') out.push({ kind: 'not-a-field', text: seg.text }); continue }
    if (!ENTRY_FIELDS.has(seg.key)) { out.push({ kind: 'unknown-field', text: seg.text }); continue }
    if (seg.key === 'tier' && seg.value !== '' && !TIERS.test(seg.value)) { out.push({ kind: 'unknown-field', text: seg.text }); continue }
    known.push(seg)
  }
  const named = new Set()
  for (const seg of known) {
    const last = known.findLast((g) => g.key === seg.key)
    if (last === seg || seg.value === '' || seg.value === last.value) continue
    // the same lost value written three times is one loss
    if (named.has(seg.key + '\u0000' + seg.value)) continue
    named.add(seg.key + '\u0000' + seg.value)
    out.push({ kind: 'duplicate-field', text: seg.text, kept: last.text })
  }
  if (walk.after !== '') out.push({ kind: 'after-brace', text: walk.after })
  return out
}

/**
 * The same parse, over identity YAML held as text rather than read from disk.
 * Issue #158 — `dna start --force`'s identity diff compares the file it is about to
 * overwrite against the content it is about to write, and the latter has never been on
 * disk. Diffing must read both sides through THE SAME parser the rest of the tool uses,
 * not a second ad-hoc reader: two parsers that can disagree about what an entry is would
 * reintroduce exactly the "two extractors disagree about what counts as a source" failure
 * `packages/dna/CLAUDE.md` names (test 4). `readIdentity` is now a thin file-reading
 * wrapper around this.
 */
export function parseIdentityText(text) {
  // typeEntries/radiusEntries/spacingScaleAdopted (issue #139) — full-provenance sibling
  // maps for `type`/`radius`/the new `spacingScaleAdopted` block. `type`/`radius`
  // themselves stay flat `{ name: px }` maps (unchanged shape — many existing consumers
  // read them that way); these new maps are the ONLY place `from`/`at`/`reason` for
  // those two axes are exposed, additive and parallel, never a replacement.
  // entriesByRule / annotations (issue #201) — ADDITIVE, and the only two new fields.
  // Every field above keeps the exact shape and content it returned before.
  //
  //  `entriesByRule`  rule key (the SAME string `core/start.mjs`'s `provLine` uses for
  //                   its seed lookup — `palette.<n>`, `scales.type.<n>`, `scales.spacing`,
  //                   `scales.spacingObserved.<n>`, …) -> the full parsed entry. The
  //                   per-axis maps above deliberately expose only what their consumers
  //                   need (`type`/`radius` are flat `{ name: px }`; `declaredScale`/
  //                   `spacingObserved`/`fontSizeObserved` are bare px arrays with the
  //                   names and provenance dropped), so before #201 there was no way to
  //                   ask "what `at` did THIS entry carry last time". `at` stability
  //                   needs that answer for every rendered entry, on every axis.
  //  `annotations`    the same rule keys (plus `families.allowed.<name>` and
  //                   `scales.radiusIdioms.<label>`, which are list items, not entries)
  //                   -> that line's raw trailing comment text, `#` stripped. Run it
  //                   through `humanAnnotation` to get the hand-written part.
  // `history` (issue #217) — the inherited provenance seed, rendered verbatim by
  // `core/start.mjs` as one JSON object per line. It was the last thing the writer emits
  // that this parser did not read, and therefore the last axis `identityDiff` could not
  // report: a seed entry silently appearing, vanishing or changing its recorded authority
  // was invisible on the one surface that exists to make change visible.
  //
  // `blockComments` / `unattributedComments` (issue #217) — standalone `# …` lines, which
  // this parser previously discarded outright (they carry no code, so the loop skipped
  // them before anything looked at the comment). A run of them sitting between a block's
  // key line and that block's FIRST entry is attributed to the block, under the block's
  // own rule namespace, so the writer can re-emit it in place; the writer re-renders every
  // entry line from scratch, so an unattributed comment is simply not carried forward.
  // Everything else lands in `unattributedComments` — not preserved, but COUNTED, so the
  // byte guard's honesty line can state that comment lines were dropped instead of
  // guessing at a cause. A comment that cannot be kept is the one thing that must not also
  // be unreported.
  //
  // `duplicateKeys` (issue #229) — ADDITIVE, always an array (empty on every well-formed
  // file). Before #229 a key written twice in one block was silently resolved LAST-wins:
  // every map below was a plain assignment, so the second line overwrote the first and
  // nothing anywhere said so. `dna start` used to write exactly that shape (an observed
  // colour auto-named `green` beside a declared `green`), and because the writer emits
  // declared → observed → adopted, last-wins handed the key to the OBSERVED value — the
  // declared brand colour stopped resolving to its own name, with no report.
  //
  // Now FIRST occurrence wins (the declared authority, given the writer's order), on every
  // keyed block alike, and every later occurrence is recorded here instead of being
  // applied: `{ block, key, rule, used: { line, value }, occurrences: [{ line, value,
  // comment }] }` — `occurrences` lists every line carrying the key, the used one first.
  // `dna check` and `dna doctor` report these by key, line and value; `dna start --force`
  // names the ones it repaired. A duplicate is never silently resolved in either
  // direction. List-shaped blocks (`families.allowed`, `radiusIdioms`, `history`) hold
  // items, not keys, and are not part of this.
  //
  // Issue #259 — six more ADDITIVE fields, all about text the fields above do not hold.
  // `dna start --force` writes the file back from this parse, so whatever is not in it is
  // not written; these are how the writer puts that text back, or names it.
  //
  //  `intentInline` / `intentLines`  the `intent:` block. `intentInline` is what follows
  //                   the colon on the key line, as typed (` []`, or '' for a bare
  //                   `intent:`; `null` when the file has no such line); `intentLines` is every line under
  //                   it, as its raw text — trailing spaces included, and with the
  //                   blank lines and unindented comment lines that sit between them. Nothing reads intent to enforce anything, so
  //                   it is not interpreted here either — it is kept as written.
  //  `forbidden`      the `- pattern: <name>` items: `{ pattern, line, comment, text }`.
  //  `historyLines`   `{ rule, body, line, comment }` per `history` line, in file order
  //                   — `annotations` keys a comment by rule, which two lines can share.
  //  `entryLines`     rule key -> the line the entry (or list item) in effect is on.
  //  `unattributedCommentLines` / `blockCommentLines`  the line numbers of
  //                   `unattributedComments` / `blockComments`, index for index.
  //  `keyLines`       every structural line that carries no entry — a block's key line
  //                   (`palette:`, `  type:`, `  allowed:` …), the `spacingScale` array,
  //                   a `forbidden` item — as `{ rule, line, comment }`. The entry maps above never held
  //                   the trailing comment of such a line.
  //  `unreadLines`    `{ line, text }` for every content line no branch reads: an unknown
  //                   top-level key or `scales:` key and the lines under it, an entry
  //                   with no `{ value: … }` map, a line at an indent no block has, the
  //                   earlier of two `spacing:` / `spacingScale:` lines.
  //  `fragments`      `{ line, rule, kind, text }` for the part of a line that IS read
  //                   which nothing above holds — see `flowLoss` for entry lines; also
  //                   `inline-value` (text after a block key's colon, or outside an
  //                   array's brackets), `array-item` (a `spacingScale` item that is
  //                   not a number) and `value-not-px` (#291: a `type` / `radius` /
  //                   adopted-spacing / observed value with no px — `"50%"`, `"1.5em"`).
  //  `unreadValues`   `{ rule, value, line }` for each of those `value-not-px` entries.
  //
  // Issue #285 — the `pairs:` block (contrast pairs, read by `core/contrast.mjs`) is kept
  // exactly as `intent:` is, for the same reason: a list of flow maps written by hand,
  // comments and blank lines inside it, which the writer must give back byte for byte.
  // `pairsKeyLine` is the key line as typed, comment included (`null`: no such key),
  // `pairsLines` every line under it as written (any indentation, tabs too),
  // `pairsRepeated` the lines of a second `pairs:` key and under it (read by nobody),
  // `pairsUnread` every other line left unread between the key and the next recognised top-level key, `pairsAfterHistory` whether the key sat below
  // `history:` (the writer puts it back on the same side of it).
  //
  // Every content line of the file is therefore in exactly one of: the model above,
  // `intentLines`, `pairsLines`, `forbidden`, `keyLines`, or `unreadLines`.
  //
  // `fonts` (issue #284) — the font families, one named flow-map entry per family, shaped
  // and read exactly like `palette` (rule keys `fonts.<name>`). `null` when the file has no
  // `fonts:` key at all, an empty map when it has the key and no entry: the two are
  // different facts — `font-family-allowlist` is inert without the block, and with an
  // empty one every family is outside the list.
  const out = { fonts: null, palette: nameKeyed(), type: nameKeyed(), typeEntries: nameKeyed(), spacing: null, spacingScale: null, spacingScaleAdopted: nameKeyed(), declaredScale: null, spacingObserved: null, fontSizeObserved: null, families: [], radius: nameKeyed(), radiusEntries: nameKeyed(), radiusIdioms: [], history: [], entriesByRule: {}, annotations: {}, blockComments: {}, unattributedComments: [], duplicateKeys: [], intentInline: null, intentLines: [], pairsKeyLine: null, pairsLines: [], pairsRepeated: [], pairsUnread: [], pairsAfterHistory: false, forbidden: [], historyLines: [], keyLines: [], unreadLines: [], fragments: [], unreadValues: [], entryLines: {}, unattributedCommentLines: [], blockCommentLines: {} }
  // rule -> the first line that claimed it; rule -> its duplicate record (see above).
  const firstClaim = new Map(), duplicates = new Map()
  let lineNo = 0
  // Claims `rule` for the current line. True when this is the key's FIRST parsed entry
  // (apply it as before); false when an earlier line already holds the key — the caller
  // then applies nothing and the line is recorded as a duplicate. A line with no parsed
  // flow map (`entry == null`) claims nothing, exactly as it stored nothing before.
  const claim = (rule, block, key, entry, comment) => {
    if (!entry) return true
    const first = firstClaim.get(rule)
    if (!first) { firstClaim.set(rule, { line: lineNo, value: entry.value, comment: comment ?? null }); return true }
    let d = duplicates.get(rule)
    if (!d) {
      d = { block, key, rule, used: { line: first.line, value: first.value }, occurrences: [{ line: first.line, value: first.value, comment: first.comment }] }
      duplicates.set(rule, d)
      out.duplicateKeys.push(d)
    }
    d.occurrences.push({ line: lineNo, value: entry.value, comment: comment ?? null })
    // Still a line in this block: keeps the pending-comment / block-lead bookkeeping
    // exactly as it was, without attaching an entry or a note to the (first-wins) key.
    record(rule, null, null)
    return false
  }
  // Standalone comment lines seen since the last content line, and where they could go.
  // (`pendingLines` is `pending`'s line numbers, index for index — issue #259: every
  // comment that ends up not carried is named with where it was. Kept beside the text
  // rather than inside it so `blockComments` / `unattributedComments` keep their shape;
  // the numbers are in `blockCommentLines` / `unattributedCommentLines`, same indices.)
  let pending = [], pendingLines = [], blockRule = null, blockEntries = 0
  const dropPending = () => { out.unattributedComments.push(...pending); out.unattributedCommentLines.push(...pendingLines); pending = []; pendingLines = [] }
  // A block's key line (`palette:`, `  type:`, `  declaredScale:`, `  allowed:` …). Any
  // comment run still pending above it sits above the KEY, not above an entry, so there is
  // no entry to re-emit it against — it is reported, never silently kept or lost.
  const beginBlock = (rule) => { dropPending(); blockRule = rule; blockEntries = 0 }
  const record = (rule, entry, comment) => {
    if (pending.length) {
      if (blockRule && blockEntries === 0) { out.blockComments[blockRule] = pending; out.blockCommentLines[blockRule] = pendingLines }
      else dropPending()
      pending = []; pendingLines = []
    }
    blockEntries++
    if (entry) { out.entriesByRule[rule] = entry; out.entryLines[rule] = lineNo }
    if (comment != null && comment !== '') out.annotations[rule] = comment
  }
  // Issue #259 — what this parser does NOT take in, said by the parser itself.
  // `unread(…)` records a content line no branch below reads; `lose(…)` records the part
  // of a line that IS read which the model has no slot for. `keyLine(…)` records a
  // structural line (a block's key line, the `spacingScale` array, a `forbidden` item)
  // with its trailing comment, so the writer can put that comment back.
  // true from the first `pairs:` key until the next recognised top-level key: a line unread in between is one the block lost
  let pairsOpen = false
  const unread = (raw) => { out.unreadLines.push({ line: lineNo, text: raw.trimEnd() }); if (section === 'pairs-repeated') out.pairsRepeated.push({ line: lineNo, text: raw.trimEnd() }); else if (pairsOpen) out.pairsUnread.push({ line: lineNo, text: raw.trimEnd() }) }
  const lose = (rule, kind, fragText, kept) => { out.fragments.push({ line: lineNo, rule, kind, text: fragText, ...(kept ? { kept } : {}) }) }
  const keyLine = (rule, comment) => { out.keyLines.push({ rule, line: lineNo, comment: comment != null && comment !== '' ? comment : null }) }
  // A block key line carries nothing but its key: anything else written after the colon
  // is read by nobody.
  const headerRest = (rule, line) => { const rest = line.slice(line.indexOf(':') + 1).trim(); if (rest !== '') lose(rule, 'inline-value', rest) }
  // A named flow-map entry: the fields the map has that the model does not.
  const entryLoss = (rule, line) => { for (const f of flowLoss(line)) lose(rule, f.kind, f.text, f.kept) }
  // #291 — an entry's px (`entryPx`). A value with none is in nobody's scale: named.
  // (`unreadValues`: the same record for `dna check` and `dna doctor`, which name it.)
  const pxOf = (rule, v) => { const px = entryPx(v); if (px == null) { lose(rule, 'value-not-px', v); out.unreadValues.push({ rule, value: v, line: lineNo }) } return px }
  // Single-line keys read LAST-wins (`spacing`, the `spacingScale` array): the earlier
  // line is then read by nobody, and is recorded as such when the later one arrives.
  const lastWins = new Map()
  const supersede = (rule, raw) => {
    const was = lastWins.get(rule)
    if (was) { out.unreadLines.push(was); out.fragments = out.fragments.filter((f) => f.line !== was.line); out.keyLines = out.keyLines.filter((k) => k.line !== was.line) }
    lastWins.set(rule, { line: lineNo, text: raw.trimEnd() })
  }
  // The `intent:` block's lines, exactly as typed — only a `\r` line ending is not text
  // (#276: CRLF endings are already gone, see `splitEol`; this stays for a lone `\r`).
  const asTyped = (raw) => raw.replace(/\r$/, '')
  // Blank lines and unindented comment lines met inside `intent:`, not yet known to be
  // BETWEEN two intent lines (see the loop).
  let held = []
  // (`pairs:` — issue #285 — is kept the same way: see `pairsLines` in the comment above)
  const takeIntent = (raw) => { const into = section === 'pairs' ? out.pairsLines : out.intentLines; for (const h of held) into.push(h.raw); held = []; into.push(asTyped(raw)) }
  // The block ended with lines still held: they followed its last line. The comments
  // among them go where every other standalone comment goes (reported, with their line
  // numbers); the blank lines are just blank lines, which the writer never emits.
  const releaseHeld = () => { for (const h of held) if (h.comment != null) { pending.push(h.comment); pendingLines.push(h.line) } held = [] }
  let section = null, sub = null
  // #276 — a CRLF file is read as the LF file it is (`splitEol`)
  for (const raw of splitEol(text).text.split('\n')) {
    lineNo++
    // quote-aware, so a `#` inside a quoted reason is part of the value, not a comment
    const split = splitLineComment(raw)
    const comment = split.comment
    const line = split.code.trimEnd()
    if (!line.trim()) {
      const isComment = comment != null && comment !== ''
      // Issue #259 — inside `intent:` every line is the human's. An indented comment line
      // is part of the block's body and is carried as written. A blank line, and a
      // comment at column 0 or 1, is carried too WHEN another intent line follows it (a
      // blank line inside a `- |` block scalar is content); held here until one does. If
      // none does they were trailing the block, not in it: see `releaseHeld`.
      if (section === 'intent' || section === 'pairs') {
        if (isComment && /^\s{2,}#/.test(raw)) takeIntent(raw)
        else held.push({ raw: asTyped(raw), line: lineNo, comment: isComment ? comment : null })
        continue
      }
      // A standalone comment line. Only inside the body: everything above the first
      // top-level key is this tool's own generated file header, which it rewrites by
      // design and which no human note can be confused with here. The leading region is
      // handled where the header is actually known — see `runStart`'s byte guard.
      if (isComment && section != null) { pending.push(comment); pendingLines.push(lineNo) }
      continue
    }
    const indent = line.match(/^ */)[0].length
    const key = line.trim().split(':')[0]
    // Issue #259 — the `intent:` block. Recorded, never enforced, and entirely the
    // human's: every line under it is kept as its raw text (items, their trailing
    // comments, continuation lines of a multi-line item, trailing spaces and all), so the
    // writer re-emits exactly what was typed. A `- item` at column 0 directly under
    // `intent:` is YAML's other spelling of the same list and is read the same way.
    // (`pairs:` takes any indentation, tabs included: an item under it is a pair however it is indented)
    if ((section === 'intent' && (indent >= 2 || line.startsWith('-'))) || (section === 'pairs' && (/^[ \t]/.test(raw) || line.startsWith('-')))) { takeIntent(raw); continue }
    if (section === 'pairs-repeated' && (/^[ \t]/.test(raw) || line.startsWith('-'))) { unread(raw); continue }
    if (section === 'intent' || section === 'pairs') releaseHeld()
    if (indent === 0) {
      section = key; sub = null; beginBlock(key === 'palette' || key === 'fonts' ? key : null)
      if (!line.includes(':') || !TOP_LEVEL_KEYS.has(key)) { unread(raw); continue }
      if (key !== 'pairs') pairsOpen = false
      // a second `pairs:` key is read by nobody, and neither are the lines under it
      if (key === 'pairs' && out.pairsKeyLine != null) { section = 'pairs-repeated'; unread(raw); continue }
      keyLine(key, comment)
      if (key === 'fonts') out.fonts ??= nameKeyed()
      if (key === 'intent') {
        // `intent: []` (what the writer emits when there is nothing), a bare `intent:`
        // opening a list, or an inline value — kept verbatim, whichever it is.
        // (the text after the colon as typed, leading spaces included: written back as is)
        const rest = line.slice(line.indexOf(':') + 1)
        if (out.intentInline == null) out.intentInline = rest
        else if (rest.trim() !== '' && rest.trim() !== out.intentInline.trim()) lose('intent', 'inline-value', rest.trim())
      } else if (key === 'pairs') {
        // the block is the human's, kept as written (`dna start --force` puts it back
        // verbatim); `core/contrast.mjs` reads it
        out.pairsKeyLine = asTyped(raw)
        pairsOpen = true
        out.pairsAfterHistory = out.keyLines.some((k) => k.rule === 'history')
      } else headerRest(key, line)
      continue
    }
    if (section === 'palette' && indent === 2) {
      const e = flowEntry(line)
      if (!e) { unread(raw); record('palette.' + key, null, null); continue }
      entryLoss('palette.' + key, line)
      if (claim('palette.' + key, 'palette', key, e, comment)) { out.palette[key] = e; record('palette.' + key, e, comment) }
    }
    else if (section === 'fonts' && indent === 2) {
      const e = flowEntry(line)
      if (!e) { unread(raw); record('fonts.' + key, null, null); continue }
      entryLoss('fonts.' + key, line)
      if (claim('fonts.' + key, 'fonts', key, e, comment)) { out.fonts[key] = e; record('fonts.' + key, e, comment) }
    }
    else if (section === 'history' && indent === 2 && line.trim().startsWith('-')) {
      // one seed object per line, written by start.mjs as `  - ${JSON.stringify(s)}`. Kept
      // as the verbatim text: the diff's job here is "did this seed line change", and
      // re-deriving fields out of it would be a second reader of a shape the writer owns.
      const body = line.trim().slice(1).trim()
      if (body) {
        out.history.push(body)
        let rule = body
        try { const o = JSON.parse(body); if (o && o.rule != null) rule = String(o.rule) } catch { /* not JSON: key by the line itself, never dropped */ }
        out.historyLines.push({ rule, body, line: lineNo, comment: comment != null && comment !== '' ? comment : null })
        record('history.' + rule, { value: body }, comment)
      } else unread(raw)
    }
    else if (section === 'forbidden' && indent === 2 && /^-\s*pattern\s*:/.test(line.trim())) {
      // `- pattern: <name>`. Nothing reads these to enforce anything; they are read here so
      // the writer knows which ones are its own and which a human added.
      const pattern = line.trim().replace(/^-\s*pattern\s*:/, '').trim()
      out.forbidden.push({ pattern, line: lineNo, comment: comment != null && comment !== '' ? comment : null, text: raw.trimEnd() })
      keyLine('forbidden.' + pattern, comment)
    }
    else if (section === 'scales' && indent === 2) {
      if (key === 'type') { sub = 'type'; beginBlock('scales.type'); keyLine('scales.type', comment); headerRest('scales.type', line) }
      else if (key === 'spacing') {
        const e = flowEntry(line)
        sub = null
        if (!e) { unread(raw); record('scales.spacing', null, null); continue }
        supersede('scales.spacing', raw)
        entryLoss('scales.spacing', line)
        out.spacing = parseFloat(e.value); record('scales.spacing', e, comment)
      }
      // spacingScale — an OPTIONAL declared array, distinct from `spacing` (the single
      // grid number above): only present when `dna start` extracted a real Tailwind
      // theme.spacing/extend.spacing config, or a project hand-authored one. Absent in
      // every project that hasn't opted in — `spacing` alone still fully describes them.
      else if (key === 'spacingScale') {
        sub = null
        const arr = inlineArray(line)
        if (!arr) { unread(raw); continue }
        supersede('scales.spacingScale', raw)
        keyLine('scales.spacingScale', comment)
        out.spacingScale = arr.items.map((s) => parseFloat(s)).filter((n) => !Number.isNaN(n)).map(roundPx) // #291: as a source length is
        // an item that is not a number is in nobody's scale
        for (const item of arr.items) if (item !== '' && Number.isNaN(parseFloat(item))) lose('scales.spacingScale', 'array-item', item)
        if (arr.outside !== '') lose('scales.spacingScale', 'inline-value', arr.outside)
      }
      // declaredScale (issue #124) — CSS custom-property values that are real, well-formed
      // lengths (not colors), review-annotated the same way palette entries are (each a
      // named `{ value, from, at }` flow map, one per line, under this key). Parsed into a
      // flat px array here — same shape as spacingScale above — since that's all the
      // `off-grid-spacing` `mode: "scale"` precedence chain (core/lint.mjs/core/model.mjs)
      // needs; the names/provenance stay in the raw YAML for human review, not reparsed.
      else if (key === 'declaredScale') { sub = 'declaredScale'; out.declaredScale = []; beginBlock('scales.declaredScale'); keyLine('scales.declaredScale', comment); headerRest('scales.declaredScale', line) }
      // spacingObserved/fontSizeObserved (issue #115) — JS/TS Tailwind spacing/font-size
      // values seen in usage, written by `dna start` as review-only candidates (never
      // enforced on their own). Issue #129: parsed back here so `prefer-token-class`
      // (core/rules.mjs) can match against them too — an observed-but-unpromoted value
      // should downgrade an arbitrary class exactly like an already-promoted one does,
      // the same "matched on first observation, no promotion required" treatment color
      // already gets via the unified palette. Same flow-map shape as `type` above (plain
      // px values, not lengths needing unit conversion), so parsed the same way.
      else if (key === 'spacingObserved') { sub = 'spacingObserved'; out.spacingObserved = []; beginBlock('scales.spacingObserved'); keyLine('scales.spacingObserved', comment); headerRest('scales.spacingObserved', line) }
      else if (key === 'fontSizeObserved') { sub = 'fontSizeObserved'; out.fontSizeObserved = []; beginBlock('scales.fontSizeObserved'); keyLine('scales.fontSizeObserved', comment); headerRest('scales.fontSizeObserved', line) }
      // radius (issue #135) — MEMBERSHIP scale, same flow-map-per-line shape as `type`
      // above (parsed identically, into { name: px }); `radiusIdioms` is a plain list
      // (single-line `[a, b]` or `dna start`'s multi-line review-annotated `- item` form)
      // exactly like `families.allowed` below, since idiom labels ("999px", "50%") are
      // literal strings, not independently-authored named entries needing provenance.
      else if (key === 'radius') { sub = 'radius'; beginBlock('scales.radius'); keyLine('scales.radius', comment); headerRest('scales.radius', line) }
      // spacingScaleAdopted (issue #139) — named, full-provenance entries for spacing
      // values adopted via `dna allow spacing`. Distinct from `spacingScale` above (the
      // bare enforcement array, unchanged) since a plain array literal has no room to
      // carry per-value `from`/`at`/`reason` — this sits alongside it purely so those
      // adopted values' provenance survives `dna start --force` verbatim.
      else if (key === 'spacingScaleAdopted') { sub = 'spacingScaleAdopted'; beginBlock('scales.spacingScaleAdopted'); keyLine('scales.spacingScaleAdopted', comment); headerRest('scales.spacingScaleAdopted', line) }
      else if (key === 'radiusIdioms') {
        const arr = inlineArray(line)
        // (an inline item is on the key line: that is its line number)
        if (arr) { out.radiusIdioms = arr.items.filter(Boolean); for (const label of out.radiusIdioms) out.entryLines['scales.radiusIdioms.' + label] = lineNo; if (arr.outside !== '') lose('scales.radiusIdioms', 'inline-value', arr.outside) }
        else headerRest('scales.radiusIdioms', line)
        sub = 'radiusIdioms'; beginBlock('scales.radiusIdioms'); keyLine('scales.radiusIdioms', comment)
      }
      // Issue #259 — a key under `scales:` this parser does not know. It used to leave
      // `sub` pointing at whichever block came before it, so the unknown block's entries
      // were read as that block's (an `    a: { value: … }` under `  mine:` became a
      // `scales.type` step). They are read as nothing, and each line is recorded.
      else { sub = null; unread(raw) }
    } else if (section === 'scales' && sub === 'type' && indent === 4) {
      const e = flowEntry(line)
      if (!e) { unread(raw); record('scales.type.' + key, null, null); continue }
      entryLoss('scales.type.' + key, line)
      if (!claim('scales.type.' + key, 'scales.type', key, e, comment)) continue
      const v = flowValue(line); const px = v != null ? pxOf('scales.type.' + key, v) : null
      if (px != null) out.type[key] = px
      out.typeEntries[key] = e
      record('scales.type.' + key, e, comment)
    } else if (section === 'scales' && sub === 'radius' && indent === 4) {
      const e = flowEntry(line)
      if (!e) { unread(raw); record('scales.radius.' + key, null, null); continue }
      entryLoss('scales.radius.' + key, line)
      if (!claim('scales.radius.' + key, 'scales.radius', key, e, comment)) continue
      const v = flowValue(line); const px = v != null ? pxOf('scales.radius.' + key, v) : null
      if (px != null) out.radius[key] = px
      out.radiusEntries[key] = e
      record('scales.radius.' + key, e, comment)
    } else if (section === 'scales' && sub === 'spacingScaleAdopted' && indent === 4) {
      const e = flowEntry(line)
      if (!e) { unread(raw); record('scales.spacingScaleAdopted.' + key, null, null); continue }
      entryLoss('scales.spacingScaleAdopted.' + key, line)
      if (!claim('scales.spacingScaleAdopted.' + key, 'scales.spacingScaleAdopted', key, e, comment)) continue
      pxOf('scales.spacingScaleAdopted.' + key, e.value)
      out.spacingScaleAdopted[key] = e
      record('scales.spacingScaleAdopted.' + key, e, comment)
    } else if (section === 'scales' && sub === 'radiusIdioms' && indent === 4 && line.trim().startsWith('-')) {
      const label = line.trim().slice(1).trim()
      if (label) { out.radiusIdioms.push(label); out.entryLines['scales.radiusIdioms.' + label] = lineNo; record('scales.radiusIdioms.' + label, null, comment) } else unread(raw)
    } else if (section === 'scales' && sub === 'declaredScale' && indent === 4) {
      const e = flowEntry(line)
      if (!e) { unread(raw); record('scales.declaredScale.' + key, null, null); continue }
      entryLoss('scales.declaredScale.' + key, line)
      if (!claim('scales.declaredScale.' + key, 'scales.declaredScale', key, e, comment)) continue
      const v = flowValue(line)
      const px = v != null ? toPx(v) : null
      if (px != null) out.declaredScale.push(px)
      record('scales.declaredScale.' + key, e, comment)
    } else if (section === 'scales' && sub === 'spacingObserved' && indent === 4) {
      const e = flowEntry(line)
      if (!e) { unread(raw); record('scales.spacingObserved.' + key, null, null); continue }
      entryLoss('scales.spacingObserved.' + key, line)
      if (!claim('scales.spacingObserved.' + key, 'scales.spacingObserved', key, e, comment)) continue
      const v = flowValue(line); const px = v != null ? pxOf('scales.spacingObserved.' + key, v) : null
      if (px != null) out.spacingObserved.push(px)
      record('scales.spacingObserved.' + key, e, comment)
    } else if (section === 'scales' && sub === 'fontSizeObserved' && indent === 4) {
      const e = flowEntry(line)
      if (!e) { unread(raw); record('scales.fontSizeObserved.' + key, null, null); continue }
      entryLoss('scales.fontSizeObserved.' + key, line)
      if (!claim('scales.fontSizeObserved.' + key, 'scales.fontSizeObserved', key, e, comment)) continue
      const v = flowValue(line); const px = v != null ? pxOf('scales.fontSizeObserved.' + key, v) : null
      if (px != null) out.fontSizeObserved.push(px)
      record('scales.fontSizeObserved.' + key, e, comment)
    } else if (section === 'families' && indent === 2 && key === 'allowed') {
      // two forms: single-line `allowed: [a, b]` (hand-authored or nothing extracted),
      // or a multi-line `allowed:` followed by `    - name` items (dna start's
      // review-annotated output — the trailing `# seen N×` comment is already stripped
      // above, same as every other annotated line in this file).
      const arr = inlineArray(line)
      if (arr) { out.families = arr.items.filter(Boolean); for (const name of out.families) out.entryLines['families.allowed.' + name] = lineNo; sub = null; if (arr.outside !== '') lose('families.allowed', 'inline-value', arr.outside) }
      else { sub = 'allowed'; beginBlock('families.allowed'); headerRest('families.allowed', line) }
      keyLine('families.allowed', comment)
    } else if (section === 'families' && sub === 'allowed' && indent === 4 && line.trim().startsWith('-')) {
      const name = line.trim().slice(1).trim()
      if (name) { out.families.push(name); out.entryLines['families.allowed.' + name] = lineNo; record('families.allowed.' + name, null, comment) } else unread(raw)
    } else {
      // Issue #259 — no branch above reads this line. Under `families:` an unknown key
      // also stops the `allowed:` list, for the reason given under `scales:`.
      if (section === 'families' && indent === 2) sub = null
      unread(raw)
    }
  }
  // A comment run still pending at END OF INPUT — comment lines below the last entry, with
  // no further line to attribute them to. Round 1 of #217 left this out, so a trailing
  // hand note was dropped by the writer AND invisible to every reporting channel: the run
  // printed "N lines differ" with no cause at all, the exact silent-loss-plus-invented-
  // count shape this issue exists to remove. Flushed here so the same accounting every
  // other unattributable comment gets applies to the last ones in the file too.
  releaseHeld()
  dropPending()
  return out
}
