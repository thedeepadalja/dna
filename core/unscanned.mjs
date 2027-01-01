/**
 * Unscanned style-bearing files (#286) — files that carry styles, that `dna check` does not
 * check and that `dna start` does not read as a source for the identity.
 *
 * `dna check` lints the files under `includePaths` that a resolver exists for; `dna start`
 * reads those and the token sources. A page at the repository root, a stylesheet in a
 * directory nobody listed, a `.html` or `.vue` file anywhere: none of that is checked or
 * feeds the identity, and nothing said so. (Not "dna reads nothing in them": `dna check`
 * does read files under an include entry's top-level directory for `var()` usage.)
 * `unscannedStyles` is the ONE function that does: `dna doctor` lists its files,
 * `dna start` counts them for a pointer line, the MCP `dna_doctor` tool carries them as
 * data. It only detects. Nothing it reads enters the identity or the checker's model, it
 * writes nothing, and `dna check` says nothing about it.
 *
 * WHICH FILES. Every file of the project is a candidate when its extension is in
 * `STYLE_EXTENSIONS` and dna does not scan it:
 *   - the project's files come from version control when `root` is in a git work tree
 *     (`git ls-files --cached --others --exclude-standard`, run in `root`: tracked files,
 *     and untracked ones no ignore rule covers), so ignored files and build output never
 *     appear. A path with a `node_modules` segment is dropped even when it is tracked.
 *     `root` is in a work tree when it holds `.git`, or — a package below the repository
 *     root (#301) — when git says so (`rev-parse --is-inside-work-tree`) and lists at
 *     least one file under it (a directory the repository above ignores has none, and is
 *     walked). A nested repository or a submodule is one entry of git's list, and git does
 *     not list the files inside it: each is returned in `nestedRepos` and counted as not
 *     looked at. Otherwise, or when git cannot be run or does not answer within
 *     `GIT_LIST_TIMEOUT_MS`, the directory is walked instead, skipping dot-directories and
 *     `WALK_SKIP_DIRS`. Neither listing follows a symbolic link;
 *   - SCANNED means EITHER tool reads the file as a source, each decided by that tool's
 *     own enumeration, not a second definition: `dna check` lints it (`inScanPaths`,
 *     core/scope.mjs, and `resolverFor`, core/resolvers.mjs), the model reads it as a
 *     token source (`expandTokenSources`, core/model.mjs), or `dna start` reads it
 *     (`startSourceFiles`, core/start-sources.mjs — the walk and the file tests start's
 *     own scans use). Both tools take the files under `includePaths` from one scope
 *     (core/scope.mjs, #299), so they differ only by file type: start also reads a token
 *     source of a type the model does not read, which is still scanned here, never a
 *     candidate. A `.js`/`.ts` file in scope while its resolver is unavailable (no usable
 *     `typescript`) is NOT scanned (#397): neither tool reads its style values, so it is a
 *     candidate, listed with the reason `the resolver for .ext is unavailable`. (`dna start`
 *     still reads its text for `hsl(var(--x))` compositions and `var()` consumption —
 *     `unscannedKinds` below says so wherever the list is worded.)
 *     A file either tool reads THROUGH a symbolic link (a link inside an include entry, an
 *     include entry that is one) is scanned under its own path too: real paths are
 *     compared (#301).
 * Candidates are taken in path order. The first `MAX_FILES` are looked at; one larger
 * than `MAX_FILE_BYTES`, or unreadable, is not read and is reported as such (`notRead`),
 * never dropped. Every other one is read as text whatever it holds: the counts are
 * matches of the patterns below and nothing else.
 *
 * WHAT IS COUNTED — text patterns only, no parser, so every number can be redone by hand
 * (README "Style-bearing files dna does not scan" states the same rules):
 *   in a markup or script file
 *     styleBlocks      `<style …>` opening tags. A block's text runs to the next `</style`.
 *     styleAttrs       `style=` directly followed by `"…"`, `'…'`, `{{…}}` or `{…}`, the
 *                      `style` not preceded by a letter, digit, `_`, `-`, `.` or `$`.
 *     stylesheetLinks  `<link …>` tags whose `rel` holds `stylesheet`, and that are not
 *                      font links.
 *     fontLinks        `<link …>` tags whose `href` is a font URL (`FONT_URL_RE`) and whose
 *                      `rel` is not `preconnect` or `dns-prefetch`.
 *   in a stylesheet
 *     declarations     declaration values, as below, over the whole file.
 *   in all three
 *     pxLiterals       a number directly followed by `px` …
 *     colorLiterals    … and a hex colour of 3, 4, 6 or 8 digits or the opening of a
 *                      colour function (`rgb(`, `hsl(`, `oklch(`, …), counted inside
 *                      `style=` values and inside DECLARATION VALUES of `<style>` blocks
 *                      and stylesheets: with CSS block comments removed, the text after a
 *                      `:` up to the next `;` or `}`, when no `{` comes first (so a
 *                      selector's `#id` and a media query's `600px` are not counted).
 *     fontImports      `@import` statements (to the next `;` or line end) holding a font URL.
 *     fontFaces        the text `@font-face`.
 * Class names, named colours (`red`), unitless numbers and other units are not counted.
 * A file is STYLE-BEARING, and reported, when one of its counts other than the two link
 * counts is above zero: a `<link>` alone loads styles kept elsewhere and does not make a
 * file one (`isStyleBearing`). The link counts are still given for a file that is reported.
 *
 * GROUPS. A file of a type dna has a resolver for (a stylesheet, a script) is unscanned
 * only because of where it is, so such files are reported per directory: each belongs to
 * the HIGHEST directory above it that lies wholly outside the scan: no `includePaths`
 * entry is that directory, lies inside it, or contains it — or an `excludePaths` entry
 * is that directory or contains it (#299). Every file `dna check` lints or
 * `dna start` reads in its include walk is under an entry and not excluded, so such a directory holds none
 * of them. A token source inside it does not keep it apart: that file is read for its
 * definitions only, and is never one of the files counted. A file directly in the project
 * root, one whose own directory is not wholly outside the scan, and one alone in its
 * group, has no group. `includePaths` entries are literal paths (core/scope.mjs), and a
 * `*` is not expanded; an entry holding one is taken here to reach
 * anything under its leading literal directories, so no directory above, at or below those
 * is treated as wholly outside the scan, and a file there is grouped by its own directory
 * (`fallback` on the group). A file of a type with no resolver (markup) is never grouped.
 *
 * CONFIG. One key in the ds-lint config, `unscannedStyles`, holding `acknowledge`: a list
 * of `{ path, reason }`, `path` a file or a glob (`globMatches`, core/model.mjs — the
 * `tokenSources` matcher). An acknowledged file is not listed; it is counted, and returned
 * in `acknowledged` with its reason. An entry without a reason acknowledges nothing. An
 * entry that matches no file this reading reports is named, and so is one whose path is not a
 * pattern dna reads (#429: an unclosed `[`, a `\` at the end). Everything in the key that
 * cannot do what its author meant is a sentence in `problems`, as in `readIdentityHealth`
 * (core/health.mjs).
 */
import { readProjectBytes } from './safe-read.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { gitRun, gitTry, gitSilentFailure } from './git.mjs'
import { isGitRepo } from './hook.mjs'
import { resolverFor, unavailableResolverFor } from './resolvers.mjs'
import { scanScope, inScanPaths } from './scope.mjs'
import { expandTokenSources, globMatches, tokenSourceEntryProblem, STYLESHEET_RE, nfc } from './model.mjs'
import { startSourceFiles, startVarTextFiles } from './start-sources.mjs'

// A page or stylesheet written by hand is rarely a quarter of this; past it a file is a bundle, a build or embedded data.
export const MAX_FILE_BYTES = 256 * 1024
// Reading this many small files takes a few tenths of a second, which is what `dna doctor` can spend on an advisory line.
export const MAX_FILES = 2000
// Listing a large checkout takes git well under a second; past this it is stuck (a lock, a network filesystem) and the walk is used.
export const GIT_LIST_TIMEOUT_MS = 5000
// The directories a walk never enters: installed packages and the usual build output (dot-directories are skipped too).
export const WALK_SKIP_DIRS = ['node_modules', 'dist', 'build', 'out', 'coverage']

/** The file types looked at, by what is counted in each (module comment). */
export const STYLE_EXTENSIONS = {
  markup: ['.html', '.htm', '.vue', '.svelte', '.astro', '.mdx'],
  stylesheet: ['.css', '.scss', '.less', '.pcss'],
  script: ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts'],
}
const KIND_OF = new Map(Object.entries(STYLE_EXTENSIONS).flatMap(([kind, exts]) => exts.map((e) => [e, kind])))

// A URL that serves fonts: a font host, or a font file.
export const FONT_URL_RE = /font|typekit|\.(?:woff2?|ttf|otf|eot)\b/i
const PX_RE = /(?<![\w#.])(?:\d+(?:\.\d+)?|\.\d+)px(?![\w-])/gi
const HEX_RE = /(?<![\w&])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/gi
const COLOR_FN_RE = /(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi
const STYLE_BLOCK_RE = /<style\b[^>]*>/gi
const STYLE_ATTR_RE = /(?<![\w.$-])style=(?:"([^"]*)"|'([^']*)'|\{\{([\s\S]*?)\}\}|\{([^}]*)\})/gi
const LINK_RE = /<link\b[^>]*>/gi
const VALUE_RE = /:([^;{}]*)(?=[;}]|$)/g
const count = (text, re) => (text.match(re) || []).length
const attr = (tag, name) => { const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]*))`, 'i').exec(tag); return m ? m[1] ?? m[2] ?? m[3] : '' }
/** The declaration values of a piece of CSS text (module comment). */
const cssValues = (css) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(VALUE_RE)].map((m) => m[1])

/** The counts for one file's text (module comment); every key present, zero or not. */
export function countStyles(text, kind) {
  const c = kind === 'stylesheet'
    ? { declarations: 0, pxLiterals: 0, colorLiterals: 0, fontImports: 0, fontFaces: 0 }
    : { styleBlocks: 0, styleAttrs: 0, pxLiterals: 0, colorLiterals: 0, stylesheetLinks: 0, fontLinks: 0, fontImports: 0, fontFaces: 0 }
  const literals = (s) => { c.pxLiterals += count(s, PX_RE); c.colorLiterals += count(s, HEX_RE) + count(s, COLOR_FN_RE) }
  if (kind === 'stylesheet') {
    const values = cssValues(text)
    c.declarations = values.length
    values.forEach(literals)
  } else {
    for (const m of text.matchAll(STYLE_BLOCK_RE)) {
      c.styleBlocks++
      const from = m.index + m[0].length
      const end = text.slice(from).search(/<\/style/i)
      cssValues(end === -1 ? text.slice(from) : text.slice(from, from + end)).forEach(literals)
    }
    for (const m of text.matchAll(STYLE_ATTR_RE)) { c.styleAttrs++; literals(m[1] ?? m[2] ?? m[3] ?? m[4]) }
    for (const [tag] of text.matchAll(LINK_RE)) {
      const rel = attr(tag, 'rel')
      if (FONT_URL_RE.test(attr(tag, 'href')) && !/\b(?:preconnect|dns-prefetch)\b/i.test(rel)) c.fontLinks++
      else if (/\bstylesheet\b/i.test(rel)) c.stylesheetLinks++
    }
  }
  c.fontImports = (text.match(/@import\b[^;\n]*/gi) || []).filter((s) => FONT_URL_RE.test(s)).length
  c.fontFaces = count(text, /@font-face\b/gi)
  return c
}

const COUNT_LABELS = {
  styleBlocks: ['<style> block', '<style> blocks'],
  styleAttrs: ['style= attribute', 'style= attributes'],
  declarations: ['declaration', 'declarations'],
  pxLiterals: ['px literal', 'px literals'],
  colorLiterals: ['colour literal', 'colour literals'],
  stylesheetLinks: ['stylesheet link', 'stylesheet links'],
  fontLinks: ['font link', 'font links'],
  fontImports: ['font @import', 'font @imports'],
  fontFaces: ['@font-face', '@font-face rules'],
}
/** "1 <style> block, 27 px literals, 2 font links" — the counts that are not zero. */
export function describeCounts(counts) {
  return Object.entries(counts).filter(([, n]) => n).map(([k, n]) => `${n} ${COUNT_LABELS[k][n === 1 ? 0 : 1]}`).join(', ')
}

/** Whether a file with these counts is reported (module comment). */
export const isStyleBearing = (counts) => Object.entries(counts).some(([k, n]) => n && k !== 'stylesheetLinks' && k !== 'fontLinks')

/** The config's `unscannedStyles`, validated: `{ configured, acknowledge: [{ path, reason }],
 *  problems: [string] }`. `acknowledge` holds only the entries that can acknowledge
 *  something (a path and a reason); every other part of the key is named in `problems`. */
export function readUnscannedStyles(cfg) {
  const raw = cfg?.unscannedStyles
  if (raw === undefined) return { configured: false, acknowledge: [], problems: [] }
  const shape = 'use { "acknowledge": [{ "path": "<a file or a glob>", "reason": "…" }] }'
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { configured: true, acknowledge: [], problems: [`"unscannedStyles" is not an object — it does nothing; ${shape}`] }
  const problems = [], acknowledge = []
  for (const k of Object.keys(raw)) if (k !== 'acknowledge') problems.push(`"unscannedStyles.${k}" is not a known key — it does nothing (the key is acknowledge)`)
  if (raw.acknowledge !== undefined && !Array.isArray(raw.acknowledge)) problems.push(`"unscannedStyles.acknowledge" is not an array — it acknowledges nothing; ${shape}`)
  for (const [i, a] of (Array.isArray(raw.acknowledge) ? raw.acknowledge : []).entries()) {
    const at = `"unscannedStyles.acknowledge[${i}]"`
    if (a === null || typeof a !== 'object' || Array.isArray(a) || typeof a.path !== 'string' || !a.path.trim()) { problems.push(`${at} (${JSON.stringify(a)}) is not { "path", "reason" } — it acknowledges nothing`); continue }
    for (const k of Object.keys(a)) if (k !== 'path' && k !== 'reason') problems.push(`${at}.${k} is not a known key — it does nothing (an entry is { "path", "reason" })`)
    const p = a.path.trim()
    // #429 — a path `globMatches` cannot read (an unclosed `[`, a `\` at the end, a NUL character,
    // an absolute path) matches nothing: it is named as such, with #402's words, never as an entry
    // whose file is gone — also beside a missing reason, so adding the reason is not all it needs
    const unreadable = tokenSourceEntryProblem(p)
    const unreadableLine = unreadable && `${at} (${JSON.stringify(p)}) is not a pattern dna reads (${unreadable.why}) — it acknowledges nothing; write "path" as a file or a glob relative to the project root (no leading "/", no NUL character, every "[" closed by a "]", no "\\" at the end)`
    if (typeof a.reason !== 'string' || !a.reason.trim()) { problems.push(`${at} (${JSON.stringify(p)}) has no reason — it acknowledges nothing, and the files stay listed; add "reason"`); if (unreadableLine) problems.push(unreadableLine); continue }
    if (acknowledge.some((x) => x.path === p)) { problems.push(`${at} repeats ${JSON.stringify(p)} — the repeat does nothing`); continue }
    if (unreadableLine) { problems.push(unreadableLine); continue }
    acknowledge.push({ path: p, reason: a.reason.trim() })
  }
  return { configured: true, acknowledge, problems }
}

/** The project's files, root-relative with forward slashes: `{ source: 'git' | 'walk',
 *  files, nestedRepos, gitError, unreadableDirs }` (module comment). `gitError` is set when
 *  `root` is in a git work tree and git could not list it — the walk was used instead. */
function projectFiles(root, gitTimeoutMs) {
  let gitError = null
  const opts = { timeoutMs: gitTimeoutMs, maxBuffer: 64 * 1024 * 1024 }
  const top = isGitRepo(root)
  let inside = top
  if (!top) {
    const asked = gitTry(['rev-parse', '--is-inside-work-tree'], root, opts)
    inside = asked.ok && asked.out.trim() === 'true'
    if (asked.timedOut) gitError = `git did not answer within ${gitTimeoutMs} ms`
  }
  if (inside) {
    try {
      const out = gitRun(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], root, opts)
      const listed = [...new Set(out.split('\0').filter(Boolean))]
      // a submodule is a tracked entry of mode 160000; an untracked nested repository is listed as `dir/`
      const links = gitRun(['ls-files', '-z', '--stage'], root, opts).split('\0').filter((l) => l.startsWith('160000 ')).map((l) => l.slice(l.indexOf('\t') + 1))
      const nested = new Set([...links, ...listed.filter((f) => f.endsWith('/')).map((f) => f.slice(0, -1))])
      const files = listed.filter((f) => !f.endsWith('/') && !nested.has(f) && !f.split('/').includes('node_modules'))
      if (top || listed.length) return { source: 'git', files, nestedRepos: [...nested].sort(), gitError, unreadableDirs: 0 }
    } catch (e) { gitError = e.code === 'ENOENT' ? 'git is not installed' : e.code === 'ETIMEDOUT' ? `git did not answer within ${gitTimeoutMs} ms` : String(e.stderr ?? '').split('\n').find((l) => l.trim())?.trim() || gitSilentFailure(e) }
  }
  const files = []
  let unreadableDirs = 0
  const walk = (dir) => {
    let entries
    try { entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true }) } catch { unreadableDirs++; return }
    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name
      if (e.isDirectory()) { if (!e.name.startsWith('.') && !WALK_SKIP_DIRS.includes(e.name)) walk(rel) }
      else if (e.isFile()) files.push(rel)
    }
  }
  walk('')
  return { source: 'walk', files, nestedRepos: [], gitError, unreadableDirs }
}

/**
 * THE reading (module comment). `cfg` is the loaded ds-lint config.
 *
 * → `{ configured, source, gitError, unreadableDirs, projectFiles, candidates, examined,
 *      notExamined, limits, files, notRead, acknowledged, problems }`
 *   `source`        `'git'` or `'walk'` — where the list of files came from
 *   `projectFiles`  how many files that list held; `candidates` of them have a style
 *                   extension and are not scanned; `examined` were looked at and
 *                   `notExamined` were not, being past the first `limits.maxFiles`
 *   `nestedRepos`   the nested repositories and submodules git's list names without
 *                   listing their files (`source: 'git'` only) — nothing inside was looked at
 *   `files`         the style-bearing ones nobody acknowledged, in path order:
 *                   `{ path, kind, counts, reasons, group }` — `group` the directory the
 *                   file is reported under (`"dir/"`), or `null`
 *   `groups`        one per directory two or more of `files` are reported under, in path
 *                   order: `{ path, files, counts, reasons, also, fallback }` — `counts`
 *                   summed, `reasons` those true of every file, `also` the others as
 *                   `[{ reason, files }]`, `fallback` true when the directory is the
 *                   files' own because of a `*` in `includePaths`
 *   `notRead`       looked at and not read, nobody acknowledged: `{ path, kind, why, reasons }`
 *   `acknowledged`  `{ path, by, reason }` per file of either list an `acknowledge` entry
 *                   holds back (`by` is the entry's path or glob)
 *   `problems`      what `readUnscannedStyles` found, then each acknowledgement that
 *                   matches no file of either list
 *   `reasons`       why neither tool takes the file, each one true of it
 */
export function unscannedStyles(root, cfg, { gitTimeoutMs = GIT_LIST_TIMEOUT_MS } = {}) {
  const conf = readUnscannedStyles(cfg)
  const listed = projectFiles(root, gitTimeoutMs)
  const sources = expandTokenSources(cfg.tokenSources || [], root)
  const read = new Set(sources.files.filter((f) => STYLESHEET_RE.test(f) || sources.configs.includes(f)).map((f) => path.relative(root, f).split(path.sep).join('/')))
  const startReads = startSourceFiles(root, cfg)
  const scope = scanScope(cfg, root)
  const { include, exclude } = scope
  // #301 — the real paths of the files either tool reads, for a file read through a symbolic link (built on first use)
  const realOf = (f) => { try { return fs.realpathSync(path.join(root, f)) } catch { return null } }
  let realReads = null
  const readThroughLink = (f) => { realReads ??= new Set([...read, ...startReads].map(realOf)); const r = realOf(f); return r !== null && realReads.has(r) }
  // #431 — and in NFC (`nfc`): a token source read through an entry written with a combining accent is the file git names with one code point
  let readNfc = null
  const readAsNamed = (f) => { readNfc ??= new Set([...read, ...startReads].map(nfc)); return readNfc.has(nfc(f)) }
  const scanned = (f) => read.has(f) || startReads.has(f) || (inScanPaths(f, cfg, scope) && !!resolverFor(f, cfg)) || readThroughLink(f) || readAsNamed(f)
  const under = (list, f) => list.some((p) => p === '.' || f === p || f.startsWith(p + '/'))
  const reasonsOf = (f) => {
    const ext = path.extname(f)
    return [
      under(include, f) ? '' : 'outside includePaths',
      under(exclude, f) ? 'excluded by excludePaths' : '',
      resolverFor(f, cfg) ? '' : unavailableResolverFor(f) ? `the resolver for ${ext} is unavailable` : `no resolver for ${ext}`,
    ].filter(Boolean)
  }
  const candidates = []
  for (const f of listed.files) {
    const kind = KIND_OF.get(path.extname(f).toLowerCase())
    if (!kind || scanned(f)) continue
    let stat
    try { stat = fs.lstatSync(path.join(root, f)) } catch { continue } // tracked, and deleted from the working tree
    if (stat.isFile()) candidates.push({ path: f, kind, size: stat.size })
  }
  candidates.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const found = [], unread = []
  for (const c of candidates.slice(0, MAX_FILES)) {
    const skip = (why) => unread.push({ path: c.path, kind: c.kind, why, reasons: reasonsOf(c.path) })
    if (c.size > MAX_FILE_BYTES) { skip(`${Math.ceil(c.size / 1024)} KB, over the ${MAX_FILE_BYTES / 1024} KB limit`); continue }
    let buf
    try { buf = readProjectBytes(path.join(root, c.path), MAX_FILE_BYTES) } catch (e) { skip(`could not be read (${e.code || e.message})`); continue }
    const counts = countStyles(buf.toString('utf8'), c.kind)
    if (isStyleBearing(counts)) found.push({ path: c.path, kind: c.kind, counts, reasons: reasonsOf(c.path), group: null })
  }
  // #425 — the paths `dna start` reads for `var()` references, in NFC (git names a file in NFC, a
  // directory read may give NFD), walked only when asked.
  // #443 — and through a symbolic link: `ui/link.mjs` → `../shared/x.mjs` has its text read by
  // start under the link's path, so the real file listed here is read too: `linkTo` gives the
  // link (matched by real path, as `readThroughLink` above does for the files start reads in full)
  let memo = null
  const varTextReads = () => {
    if (memo) return memo
    const names = new Set([...startVarTextFiles(root, cfg)].map(nfc))
    let reals = null
    const linkTo = (f) => {
      if (!reals) { reals = new Map(); for (const n of [...names].sort()) { const r = realOf(n); if (r !== null && !reals.has(r)) reals.set(r, n) } }
      const r = realOf(f)
      return r !== null && !names.has(nfc(f)) ? reals.get(r) ?? null : null
    }
    return (memo = { has: (f) => names.has(nfc(f)), linkTo })
  }
  // #443 — a listed JS/TS file whose own path keeps it out of scope (outside includePaths,
  // excluded) but which start reads through a link in scope carries that link (`readThrough`):
  // only its resolver is missing. Absent otherwise, so other listings are unchanged.
  for (const f of [...found, ...unread]) {
    if (!f.reasons.some((r) => UNAVAILABLE_REASON_RE.test(r)) || f.reasons.every((r) => UNAVAILABLE_REASON_RE.test(r))) continue
    const via = varTextReads().linkTo(f.path)
    if (via) f.readThrough = via
  }
  const byOf = (f) => conf.acknowledge.find((a) => globMatches(a.path, f))
  const reported = [...found, ...unread]
  const stale = conf.acknowledge.filter((a) => !reported.some((f) => globMatches(a.path, f.path)))
    .map((a) => `"unscannedStyles.acknowledge" entry ${JSON.stringify(a.path)} matches no file listed here — the file is gone, is scanned now, or holds nothing that is counted; it does nothing`)
  // groups (module comment)
  const dirOf = path.posix.dirname
  const within = (a, b) => a === b || a.startsWith(b + '/') // a is b, or inside it
  const globBases = include.filter((p) => p.includes('*')).map((p) => { const seg = p.split('/'); return seg.slice(0, seg.findIndex((x) => x.includes('*'))).join('/') })
  const inScan = (d) => !under(exclude, d) && include.some((p) => !p.includes('*') && (p === '.' || within(p, d) || within(d, p)))
  const globbed = (d) => globBases.some((b) => b === '' || within(b, d) || within(d, b))
  const groupOf = (f) => {
    if (!resolverFor(f, cfg) && !unavailableResolverFor(f)) return null
    let d = dirOf(f)
    if (d === '.' || inScan(d)) return null
    if (globbed(d)) return { dir: d, fallback: true }
    while (dirOf(d) !== '.' && !inScan(dirOf(d)) && !globbed(dirOf(d))) d = dirOf(d)
    return { dir: d, fallback: false }
  }
  const open = found.filter((f) => !byOf(f.path))
  const byDir = new Map()
  for (const f of open) { const g = groupOf(f.path); if (g) byDir.set(g.dir, { ...g, members: [...(byDir.get(g.dir)?.members ?? []), f] }) }
  const groups = []
  for (const g of byDir.values()) {
    if (g.members.length < 2) continue
    for (const f of g.members) f.group = `${g.dir}/`
    const counts = {}
    for (const k of Object.keys(COUNT_LABELS)) { const n = g.members.reduce((sum, f) => sum + (f.counts[k] ?? 0), 0); if (g.members.some((f) => k in f.counts)) counts[k] = n }
    const all = [...new Set(g.members.flatMap((f) => f.reasons))]
    const every = all.filter((r) => g.members.every((f) => f.reasons.includes(r)))
    groups.push({ path: `${g.dir}/`, files: g.members.length, counts, reasons: every, also: all.filter((r) => !every.includes(r)).map((r) => ({ reason: r, files: g.members.filter((f) => f.reasons.includes(r)).length })), fallback: g.fallback })
  }
  groups.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const result = {
    configured: conf.configured,
    source: listed.source,
    gitError: listed.gitError,
    unreadableDirs: listed.unreadableDirs,
    projectFiles: listed.files.length,
    nestedRepos: listed.nestedRepos,
    candidates: candidates.length,
    examined: Math.min(candidates.length, MAX_FILES),
    notExamined: Math.max(0, candidates.length - MAX_FILES),
    limits: { maxFiles: MAX_FILES, maxFileBytes: MAX_FILE_BYTES },
    files: open,
    groups,
    notRead: unread.filter((f) => !byOf(f.path)),
    acknowledged: reported.filter((f) => byOf(f.path)).map((f) => ({ path: f.path, by: byOf(f.path).path, reason: byOf(f.path).reason })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    problems: [...conf.problems, ...stale],
  }
  // #425 — kept off the object (a WeakMap, so `--json` and `dna_doctor` are unchanged), for `unscannedKinds`
  VAR_TEXT_READS.set(result, varTextReads)
  return result
}
const VAR_TEXT_READS = new WeakMap()

/** The rows under `dna doctor`'s check, grouped by WHY a file is not checked, so the reason
 *  is said once and not on every row (#298): `[{ reason, rows: [{ path, text }] }]`. A row
 *  is a file that has no group, a group (a directory), or a file that was not read; groups
 *  are in the order their first row comes in the path-ordered list, rows in path order. */
export function unscannedGroups(u) {
  const rows = [
    ...u.files.filter((f) => !f.group).map((f) => ({ path: f.path, reasons: f.reasons, text: `${describeCounts(f.counts)}${throughNote(f)}` })),
    ...u.groups.map((g) => ({ path: g.path, reasons: g.reasons, text: `${g.files} style-bearing files (\`--json\` names each): ${describeCounts(g.counts)}${g.also.map((a) => `; ${a.files} of them ${a.reason}`).join('')}${g.fallback ? ' (grouped by their own directory: an includePaths entry with a * reaches here, and dna check does not expand it)' : ''}${groupThroughNote(u, g)}` })),
    ...u.notRead.map((f) => ({ path: f.path, reasons: f.reasons, text: `not read: ${f.why}${throughNote(f)}` })),
  ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const groups = new Map()
  for (const r of rows) { const k = r.reasons.join('; '); groups.set(k, [...(groups.get(k) ?? []), { path: r.path, text: r.text }]) }
  return [...groups].map(([reason, rows]) => ({ reason, rows }))
}

// #443 — a row's note for a file `dna start` reads through a symbolic link in scope
const throughNote = (f) => (f.readThrough != null ? ` (read through ${f.readThrough}, in scope: only the resolver is missing)` : '')
const groupThroughNote = (u, g) => {
  const linked = u.files.filter((f) => f.group === g.path && f.readThrough != null)
  return linked.length ? `; read through a link in scope, only the resolver missing: ${linked.map((f) => `${f.path} (through ${f.readThrough})`).join(', ')}` : ''
}

const UNAVAILABLE_REASON_RE = /^the resolver for \S+ is unavailable$/

/** Which kinds of reason the listed files (`files` and `notRead`) carry (#397), so the words
 *  `dna doctor` and the MCP tool use about them stay true:
 *    `needsTypescript`   some file's reason is `the resolver for .ext is unavailable`
 *    `needsInclude`      some file has another reason (outside includePaths, excluded, no resolver)
 *    `varReaders`        files whose ONLY reason is the unavailable resolver: in scope, so
 *                        `dna start` still reads their text for `var()` references and
 *                        `hsl(var(--x))` compositions, though not their style values
 *    `allVarReaders`     every listed file is one of those */
export function unscannedKinds(u) {
  const all = [...u.files, ...u.notRead]
  const reasonsOf = (f) => f.reasons ?? []
  // #425 — and only those `dna start` really reads: a `.mjs`/`.cjs`/`.mts`/`.cts` file under a dist/build/dot directory is read by neither of its `var()` scans. A listing not made by `unscannedStyles` (no record) keeps the earlier reading.
  const unavailableOnly = all.filter((f) => reasonsOf(f).length && reasonsOf(f).every((r) => UNAVAILABLE_REASON_RE.test(r)))
  const reads = unavailableOnly.length ? VAR_TEXT_READS.get(u)?.() : null
  const readOnly = unavailableOnly.filter((f) => !reads || reads.has(f.path)).length
  // #443 — a file start reads through a symbolic link in scope (`readThrough`): a var() reader too,
  // and, like an in-scope file, only its resolver is missing — no includePaths advice for it
  const linked = all.filter((f) => f.readThrough != null).map((f) => ({ path: f.path, via: f.readThrough }))
  const varReaders = readOnly + linked.length
  return {
    open: all.length,
    needsTypescript: all.some((f) => reasonsOf(f).some((r) => UNAVAILABLE_REASON_RE.test(r))),
    needsInclude: all.some((f) => f.readThrough == null && (!reasonsOf(f).length || reasonsOf(f).some((r) => !UNAVAILABLE_REASON_RE.test(r)))),
    varReaders,
    readOnly,
    linked,
    unreadUnavailable: unavailableOnly.length - readOnly,
    allVarReaders: all.length > 0 && varReaders === all.length,
  }
}

/** What to say about whether `dna start` reads the listed files for the identity:
 *  `{ text, json }` — the clause for the text row and the one for the `detail` sentence. A
 *  listing with no unavailable-resolver file keeps the original claim (#286). */
export function unscannedIdentityNote(u) {
  const k = unscannedKinds(u)
  const reads = 'their style values are not read; `dna start` still reads their `var()` references'
  if (!k.varReaders) return { text: 'a file listed here is not read for the identity either', json: `${k.open === 1 ? 'it is' : 'they are'} not a source for the identity either` }
  if (k.allVarReaders) return { text: reads, json: reads }
  const only = k.unreadUnavailable ? ' and that is not a .mjs/.cjs/.mts/.cts file under a dist, build or dot directory' : ''
  // #443 — the files read through a link are named, with their link
  const except = [
    ...(k.readOnly ? [`one whose resolver is unavailable${only}`] : []),
    ...k.linked.map((l) => `${l.path} (read through ${l.via})`),
  ]
  const one = except.length === 1 && !k.readOnly
  const mixed = except.length === 1 && k.readOnly
    ? `a file listed here is not read for the identity either, except ${except[0]}: its style values are not read, but \`dna start\` still reads its \`var()\` references`
    : `a file listed here is not read for the identity either, except ${except.join(' and ')}: ${one ? 'its' : 'their'} style values are not read, but \`dna start\` still reads ${one ? 'its' : 'their'} \`var()\` references`
  return { text: mixed, json: mixed }
}

/** "9 style-bearing files are not checked" — the words `dna doctor`'s line and
 *  `dna start`'s pointer share, so the two cannot state different numbers. */
export function unscannedSummary(u) {
  const n = u.files.length, m = u.notRead.length
  const alone = u.files.filter((f) => !f.group).length, dirs = u.groups.length
  // with a directory line the list is shorter than the count: say what it shows
  const shown = dirs ? ` (${[alone ? `${alone} file${alone === 1 ? '' : 's'}` : '', `${dirs} director${dirs === 1 ? 'y' : 'ies'}`].filter(Boolean).join(', ')})` : ''
  const read = `${n} style-bearing file${n === 1 ? '' : 's'}${shown} ${n === 1 ? 'is' : 'are'} not checked`
  const not = `${m} file${m === 1 ? '' : 's'} dna does not check could not be looked at`
  return n && m ? `${read}, and ${not}` : m ? not : read
}
