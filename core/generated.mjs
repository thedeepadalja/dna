/**
 * Issue #640 (ADR-0006 "Generated files (#640)") — learned engine only. A GENERATED file (a header
 * that says "do not edit") is library code, like an unchanged vendored copy (#589): its facts still
 * count as usage, its findings are library values named on the closing line, and they never block.
 * Nobody hand-wrote its values, so no hand could have drifted.
 *
 * What makes a file generated: its first GENERATED_LINES lines, or its first comment block, hold one
 * of the markers `@generated`, `auto-generated`, `do not edit` (any case) or `this file was
 * generated`. Nothing else: no file name, no path, no dependency on a tool.
 *
 * The guard (the marker is text an agent can write): in a diff or hook run a file counts as
 * generated only when the marker was ALREADY in the base version (the merge base, the same commit
 * the count-rose comparison reads). A new file with a marker, a marker added in the change, a file
 * the base cannot give: judged as the project's code, and the closing lines say why. An audit has no
 * base, so the marker in the working tree decides.
 *
 * Bounded and linear (the lessons of #645): only the first PREFIX_CHARS of a file are looked at (the
 * base is read through `git cat-file blob` with a byte limit, which ends git at the limit; the head
 * text is the text the run already holds), each line at most LINE_CHARS of it, and every pattern is
 * a plain alternation of literals with no `*` or `+` on an unbounded class applied to text that is
 * not cut first.
 */
import { gitRun } from './git.mjs'
import { baseRevision, baseBlobs, notText, blobTexts } from './count-rose.mjs'
import { readSwitchConfig, included } from './test-files.mjs'

/** The first lines searched for a marker. */
export const GENERATED_LINES = 5
/** How much of a file is looked at (bytes of the base, characters of the head). A header is short. */
export const PREFIX_CHARS = 4096
/** How much of one line is looked at: a minified first line is not a header. */
const LINE_CHARS = 400
/** The most lines of a comment block looked at. */
const BLOCK_LINES = 60

// Literals only, no repetition but the single `[ \t]+` between words: linear in the text it gets,
// which is never longer than LINE_CHARS (a line) or PREFIX_CHARS (a block).
const MARKERS = [
  ['@generated', /@generated/i],
  ['auto-generated', /auto-generated/i],
  ['do not edit', /do[ \t]+not[ \t]+edit/i],
  ['this file was generated', /this[ \t]+file[ \t]+was[ \t]+generated/i],
]
// every kind of line end a text may hold (CR alone and U+2028/U+2029 included): a header cannot be
// made to look short by choosing a separator the splitting does not know. Single characters, linear.
const LINE_END = /\r\n|[\n\r\u2028\u2029]/

const markerIn = (text) => {
  for (const [name, re] of MARKERS) if (re.test(text)) return name
  return null
}

/** The lines of the first PREFIX_CHARS of `text`, each cut to LINE_CHARS. */
const headLines = (text) => String(text).slice(0, PREFIX_CHARS).replace(/^\uFEFF/, '').split(LINE_END).map((l) => l.slice(0, LINE_CHARS))

/** The text of the first comment block of `lines` (a slash-star block, a run of `//` or `#` lines, or
 *  `<!-- … -->`), after blank lines and a `#!` line, or ''. */
function firstCommentBlock(lines) {
  let i = 0
  while (i < lines.length && lines[i].trim() === '') i++
  if (i < lines.length && lines[i].startsWith('#!')) { i++; while (i < lines.length && lines[i].trim() === '') i++ }
  if (i >= lines.length) return ''
  const first = lines[i].trimStart()
  const out = []
  if (first.startsWith('/*') || first.startsWith('<!--')) {
    const close = first.startsWith('/*') ? '*/' : '-->'
    for (let n = 0; i < lines.length && n < BLOCK_LINES; i++, n++) { out.push(lines[i]); if (lines[i].includes(close) && (n > 0 || lines[i].trimStart().indexOf(close) >= 2)) break }
  } else if (first.startsWith('//') || first.startsWith('#')) {
    const lead = first.startsWith('//') ? '//' : '#'
    for (let n = 0; i < lines.length && n < BLOCK_LINES && lines[i].trimStart().startsWith(lead); i++, n++) out.push(lines[i])
  }
  return out.join('\n')
}

/** The marker (`'@generated'`, `'auto-generated'`, `'do not edit'`, `'this file was generated'`) in
 *  the first lines or the first comment block of `text`, or null. */
export function generatedMarker(text) {
  if (typeof text !== 'string' || !text) return null
  const lines = headLines(text)
  return markerIn(lines.slice(0, GENERATED_LINES).join('\n')) ?? markerIn(firstCommentBlock(lines))
}

/** The first PREFIX_CHARS characters of blob `sha`, read with a byte limit of PREFIX_CHARS × 3
 *  (`git cat-file blob`, no filter, textconv or hook, git ended at the limit), as text: `{ text }` or `{ problem }`. A blob shorter than the limit comes
 *  back whole. */
export function readBlobPrefix(ROOT, sha) {
  if (!/^[0-9a-f]{40,64}$/.test(sha)) return { problem: 'the base blob has no usable id' }
  try {
    const out = gitRun(['cat-file', 'blob', sha], ROOT, { maxBuffer: PREFIX_CHARS * 3, encoding: 'buffer' })
    return { text: out.toString('utf8').slice(0, PREFIX_CHARS) }
  } catch (e) {
    if (e?.code === 'ENOBUFS' && Buffer.isBuffer(e.stdout)) return { text: e.stdout.toString('utf8').slice(0, PREFIX_CHARS) } // the limit: the head of a longer file
    return { problem: e?.code === 'ETIMEDOUT' ? 'git did not answer in time' : 'git could not give the base text' }
  }
}

/**
 * The generated files of one run. `of(file, headText)` → null (no marker at the head: nothing to
 * say), else `{ marker, library: true }` or `{ marker, library: false, reason }`. One answer per
 * file per run. `audit`: the marker at the head decides. Otherwise the base version must hold a
 * marker too: `base` is the ref of the run, `noBase` the first commit of a repository, `baseOf(file)`
 * the file's path at the base (a rename).
 */
export function generatedMatcher({ ROOT, audit, base, noBase = false, baseOf = (f) => f }) {
  const seen = new Map()
  let rev // lazily: the merge base, or { problem }
  const baseMarker = (file) => {
    if (noBase) return { none: 'the first commit has no base' }
    rev ??= baseRevision(ROOT, base)
    if (rev.problem) return { problem: `the base cannot be read (${rev.problem})` }
    const bl = baseBlobs(ROOT, rev.rev, [baseOf(file)])
    if (bl.problem) return { problem: `the base cannot be read (${bl.problem})` }
    const blob = bl.blobs.get(baseOf(file))
    if (!blob) return { none: 'the file is not in the base' }
    const why = notText(blob)
    if (why) return { none: why }
    const t = readBlobPrefix(ROOT, blob.sha)
    if (t.problem) return { problem: `the base cannot be read (${t.problem})` }
    return { marker: generatedMarker(t.text) }
  }
  const of = (file, headText) => {
    if (seen.has(file)) return seen.get(file)
    const marker = generatedMarker(headText)
    let res = null
    if (marker) {
      if (audit) res = { marker, library: true }
      else {
        const b = baseMarker(file)
        if (b.marker) res = { marker, library: true }
        else res = { marker, library: false, reason: b.none ? `${b.none}, so the marker is new` : b.problem ?? 'the base version has no such marker, so the marker was added in this change' }
      }
    }
    seen.set(file, res)
    return res
  }
  return { of, seen }
}

const listed = (items, n = 8) => `${items.slice(0, n).join(', ')}${items.length > n ? `, … and ${items.length - n} more` : ''}`

/** The ℹ line naming the generated files treated as library code and those judged as the project's
 *  (a marker the base did not have), with why. */
export function generatedLine({ files, library, own }) {
  const parts = [`generated files (#640): ${files.length} file(s) with a "do not edit" style header treated as library code — ${library} library value(s) not judged: ${listed(files.map((f) => `${f.file} ("${f.marker}")`))}`]
  if (own.length) parts.push(`${own.length} file(s) carry a marker the base version did not have and are judged as the project's own code: ${listed(own.map((f) => `${f.file} (${f.reason})`))}`)
  return parts.join('; ')
}

// ── #694 — bundled files: vendored, minified and bundled CSS/JS (both engines) ─────────────────
/**
 * Issue #694 — a CSS or JS file nobody wrote by hand as the project's own source: a minified or
 * bundled copy of a library (an editor's stylesheet, a select widget's CSS, a UMD script served
 * from `public/`). Unlike a generated file (above), such a file is NOT read at all, on either
 * engine: it is not linted, and its values are not counted as usage. The run names every one
 * (`bundledLine`, `bundledFiles` in --json), with why.
 *
 * What makes a file bundled — its structure, never a library's or a repository's name. Only a
 * stylesheet or a plain script (BUNDLE_FILE_RE: `.css`, `.scss`, `.less`, `.pcss`, `.js`, `.mjs`,
 * `.cjs`); a `.ts`, `.tsx` or `.jsx` file is source by its type:
 *   - `*.min.*`       a `min` part in the file name (`lib.min.css`): the name minifiers write;
 *   - `minified`      most of its text sits in long, dense lines of CODE (MINIFIED_*: at least
 *                     MINIFIED_SHARE of the first PREFIX_BYTES characters in lines of LONG_LINE
 *                     characters or more, at most MINIFIED_SPACE of those lines white space, and a
 *                     line counts as code only with at least one `{`, `}` or `;` per
 *                     CHARS_PER_PUNCT characters). A long data URI, an SVG path or a long class
 *                     string has none of these, so a hand-written file holding them is read.
 *                     Accepted false negatives: a minified file with too few such marks per line
 *                     (a JSON-like table of data), and one whose long lines are under 60% of it;
 *   - `source map`    its last characters hold a `sourceMappingURL=` comment: build output.
 * A script under `public/` or `static/` is judged by these same tests (review of #694: a
 * hand-written `static/js` file is the project's own code).
 *
 * The guard (the shape is text an agent can write, as #640's marker is): in a diff or hook run a
 * changed file is skipped as bundled only when its BASE version (the merge base, the path before a
 * rename) was bundled too (`bundledBaseMatcher`). A new file, a file that became bundled in this change,
 * or a base that cannot be read is judged as the project's code, and named. An audit has no base:
 * the head decides.
 * Bounded and linear: the text looked at is at most PREFIX_BYTES from the start and TAIL_CHARS
 * from the end, each looked at once, with no regular expression over it.
 *
 * The override is the config key `bundledFiles` (as `testFiles`, core/test-files.mjs):
 *   `"bundledFiles": false`                         every file is read as before;
 *   `"bundledFiles": { "include": ["<path>"] }`     the bundled files at or under these paths are read.
 */
export const BUNDLE_FILE_RE = /\.(?:css|scss|less|pcss|js|mjs|cjs)$/i
/** How much of a file the density test reads. */
export const PREFIX_BYTES = 65536
/** How much of a file's end the source-map test reads. */
const TAIL_CHARS = 512
/** A line at least this long counts as long. */
export const LONG_LINE = 500
/** The share of the text in long lines that makes a file minified, and the most white space they may hold. */
export const MINIFIED_SHARE = 0.6
const MINIFIED_SPACE = 0.15
/** A file shorter than this is never called minified by its density (a one-line rule is not a bundle). */
const MINIFIED_MIN_CHARS = 1024
/** A long line is code only with at least one `{`, `}` or `;` per this many characters. */
export const CHARS_PER_PUNCT = 100

/** Whether the first PREFIX_BYTES characters of `text` are minified (module comment). */
export function looksMinified(text) {
  const t = String(text).slice(0, PREFIX_BYTES)
  if (t.length < MINIFIED_MIN_CHARS) return false
  let long = 0, space = 0, lineStart = 0, lineSpace = 0, linePunct = 0
  for (let i = 0; i <= t.length; i++) {
    const c = i < t.length ? t.charCodeAt(i) : 10
    if (c === 10 || c === 13) {
      const len = i - lineStart
      if (len >= LONG_LINE && linePunct * CHARS_PER_PUNCT >= len) { long += len; space += lineSpace }
      lineStart = i + 1; lineSpace = 0; linePunct = 0
    } else if (c === 32 || c === 9) lineSpace++
    else if (c === 123 || c === 125 || c === 59) linePunct++ // { } ;
  }
  return long / t.length >= MINIFIED_SHARE && space <= long * MINIFIED_SPACE
}

/** The source-map comment at the end of `text` (`/*# sourceMappingURL=` or `//# sourceMappingURL=`). */
const sourceMapAtEnd = (text) => {
  const tail = String(text).slice(-TAIL_CHARS)
  const i = tail.lastIndexOf('sourceMappingURL=')
  if (i < 0) return false
  const before = tail.slice(Math.max(0, i - 4), i)
  return before.includes('/*#') || before.includes('//#') || before.includes('/*@') || before.includes('//@')
}

/** Why root-relative `file` (slashes), whose text is `text`, is bundled — `'*.min.*'`, `'minified'`,
 *  `'source map'` — or null (module comment). */
export function bundledReason(file, text) {
  const f = String(file)
  if (!BUNDLE_FILE_RE.test(f)) return null
  const segs = f.split('/')
  const parts = (segs[segs.length - 1] ?? '').toLowerCase().split('.')
  if (parts.length >= 3 && parts.slice(1, -1).includes('min')) return '*.min.*'
  if (typeof text === 'string' && looksMinified(text)) return 'minified'
  if (typeof text === 'string' && sourceMapAtEnd(text)) return 'source map'
  return null
}

/** The `bundledFiles` config key: `{ on, include, problems }` (core/test-files.mjs `readSwitchConfig`). */
export const readBundledConfig = (cfg) => readSwitchConfig(cfg, 'bundledFiles', { example: 'vendor/editor.css', otherwise: 'bundled files are not read, as by default' })

/** The verdict for `file` with text `text` under the `bundledFiles` config: `{ why }` or null. */
export function bundledKind(file, text, conf = { on: true, include: [] }) {
  if (!conf.on || included(file, conf.include)) return null
  const why = bundledReason(file, text)
  return why ? { why } : null
}

/**
 * #694 review — the guard (module comment): whether each changed file was bundled at the base.
 * `atBase(file)` → `{ bundled: why }`, `{ none: reason }` (not bundled there, or not there) or
 * `{ problem }` (the base cannot be read). One answer per file per run; the base text is read whole
 * (`blobTexts`, git's byte limit) only for a file that looks bundled now.
 */
export function bundledBaseMatcher({ ROOT, base, noBase = false, baseOf = (f) => f }) {
  const seen = new Map()
  let rev
  const atBase = (file) => {
    if (seen.has(file)) return seen.get(file)
    let res
    if (noBase) res = { none: 'the first commit has no base' }
    else {
      rev ??= baseRevision(ROOT, base)
      if (rev.problem) res = { problem: `the base cannot be read (${rev.problem})` }
      else {
        const from = baseOf(file)
        const bl = baseBlobs(ROOT, rev.rev, [from])
        const blob = bl.problem ? null : bl.blobs.get(from)
        if (bl.problem) res = { problem: `the base cannot be read (${bl.problem})` }
        else if (!blob) res = { none: 'the file is not in the base' }
        else {
          const t = blobTexts(ROOT, [blob]).get(blob.sha)
          if (!t || t.problem) res = { problem: `the base cannot be read (${t?.problem ?? 'no text'})` }
          else { const why = bundledReason(from, t.src); res = why ? { bundled: why } : { none: 'the base version is not bundled' } }
        }
      }
    }
    seen.set(file, res)
    return res
  }
  return { atBase }
}

/** The ⚠ line naming the files that look bundled now but were not at the base: judged as the project's
 *  code (`files` `[{ file, why, reason }]`). */
export function bundledJudgedLine(files) {
  return `bundled files (#694): ${files.length} file(s) look bundled but were not at the base, so they are judged as the project's code: ${listed(files.map((f) => `${f.file} (${f.why}; ${f.reason})`))} — once the file is committed it is skipped as bundled; a genuinely vendored file can be listed in excludePaths`
}

/** The ℹ line naming the bundled files not read: `files` `[{ file, why }]`; `usage`: the run counts
 *  usage (the learned engine), so the line says they are not counted. */
export function bundledLine(files, { usage = false } = {}) {
  const by = new Map()
  for (const f of files) by.set(f.why, (by.get(f.why) ?? 0) + 1)
  const why = [...by].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([w, n]) => `${n} ${w}`).join(', ')
  return `bundled files (#694): ${files.length} file(s) not linted${usage ? ', and not counted as usage' : ''} — minified or bundled (${why}): ${listed(files.map((f) => f.file))} — "bundledFiles": { "include": ["<path>"] } reads a path, "bundledFiles": false all`
}
