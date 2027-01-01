/**
 * Issue #639 (ADR-0006 "Render targets (#639)") — learned engine only. A RENDER TARGET is a file whose
 * output is not the web UI: a Remotion composition (video frames), an `ImageResponse` from `next/og`
 * (a social card), a Next.js metadata image route. Its inline styles are not judged against the web
 * design system. Like a vendored copy (#589) or a generated file (#640): its facts still count as
 * usage, its findings are library-like values named on the closing line (file count, finding count),
 * never an error and never a block.
 *
 * What makes a file a render target (static: imports and names, nothing is run):
 *   - it imports `remotion`, `remotion/*` or `@remotion/*`;
 *   - it imports `ImageResponse` from `next/og` or `@vercel/og`;
 *   - it is a metadata image route: a file named `opengraph-image`, `twitter-image`, `icon` or
 *     `apple-icon` (an optional number after the name, any extension) in a folder below an `app`
 *     folder, no folder of the path below `app` starting with `_` (Next.js private folders) or named
 *     like a non-route folder (`components`, `ui`, `lib`, `utils`, `hooks`, `helpers`, `public`), in a
 *     project that depends on `next` (the NEAREST package.json, walking up from the file's folder to
 *     the project root, lists it in dependencies or devDependencies; that one file decides alone, so a
 *     Remix app below a root that lists `next` has no routes: its `app/icon.tsx` is a component);
 *   - the config key `renderTargets` (a list of globs) names it.
 * A type-only import is no import (`import type`, `export type`, or a list whose every name is `type`,
 * for remotion as for next/og; a mixed list counts); another symbol of `next/og` is not
 * `ImageResponse`. Email templates are deliberately not a signal.
 *
 * The guard (the signal is text an agent can write), in a diff, hook or `--base` run:
 *   - an EXISTING file (in the base, a rename's old path included) is a render target only when it was
 *     one at the base too (a route name in a project that depended on `next` AT THE BASE, its nearest
 *     package.json read by git blob; an import in the base text read by git blob; or a glob of the
 *     base config read as JSON from its blob: never run, never loaded). One the change turns into a
 *     render target (an import added, a rename into a route name, `next` added to a package.json) is
 *     judged as web UI, and named;
 *   - a file the change ADDS was never web UI: its import or route name decides, with the head's
 *     package.json (a real remotion / next/og / next dependency shows in review);
 *   - the `renderTargets` globs are judged against the base config for every file, new ones too: a
 *     glob the change adds or widens does not take effect until it is committed.
 * The first commit has no base (every file is new). An audit has no base, so the head decides.
 *
 * Linear and bounded: imports are read from the top-level statements of the parsed file; the glob
 * matcher carries the live pattern positions forward one path segment at a time (no recursion, #705)
 * with a two-pointer wildcard match inside a segment, no regex is built from a config entry. A run of
 * `**` is one `**`, and a glob with more than 8 is refused and named in `problems` (#705).
 */
import { activeTypescript, scriptKindOf } from './ts-capability.mjs'
import { parsedSourceFile } from './parse-cache.mjs'
import { JSTS_TEST } from './reader-jsts.mjs'
import { baseRevision, baseBlobs, blobTexts } from './count-rose.mjs'
import { shownName } from './moved-in.mjs'
import { packageJsonText } from './safe-read.mjs'
import fs from 'node:fs'
import path from 'node:path'

const MAX_ENTRIES = 200
const MAX_ENTRY_CHARS = 512
const MAX_GLOBSTARS = 8 // #705: "**" segments per glob (after a run of them is one)
const shown = (v) => { try { return JSON.stringify(v) ?? String(v) } catch { return String(v) } }

// ── config ─────────────────────────────────────────────────────────────────────────────────
const normalise = (p) => {
  const t = p.split('\\').join('/')
  let a = 0, b = t.length
  while (t.startsWith('./', a)) a += 2
  while (b > a && t[b - 1] === '/') b--
  return t.slice(a, b).normalize('NFC')
}

// #705 — consecutive "**" segments mean what one does: `a/**/**/b` is `a/**/b`
const collapseGlobstars = (segs) => segs.filter((x, i) => !(x === '**' && segs[i - 1] === '**'))
const globstarCount = (segs) => segs.reduce((k, x) => k + (x === '**'), 0)

/** The `renderTargets` config key: `{ globs, problems }`. Absent: none. A list of globs relative to the
 *  project root (`*` within a folder or file name, `**` any number of folders, `?` one character; a
 *  path naming a folder takes everything below it). An entry that is not such a glob is named in
 *  `problems` and ignored. */
export function readRenderTargetsConfig(cfg) {
  const out = { globs: [], problems: [] }
  const v = cfg?.renderTargets
  if (v === undefined) return out
  if (!Array.isArray(v)) { out.problems.push(`config "renderTargets" is ${shown(v)}, not a list of globs like ["registry/remocn*/**"] — it is ignored`); return out }
  if (v.length > MAX_ENTRIES) out.problems.push(`config "renderTargets" has ${v.length} entries — the first ${MAX_ENTRIES} are read`)
  for (const e of v.slice(0, MAX_ENTRIES)) {
    if (typeof e !== 'string' || e.trim() === '' || e.includes('\0')) { out.problems.push(`config "renderTargets" holds ${shown(e)}, not a non-empty glob string — that entry is ignored`); continue }
    if (e.length > MAX_ENTRY_CHARS) { out.problems.push(`config "renderTargets" holds an entry of ${e.length} characters (over ${MAX_ENTRY_CHARS}) — that entry is ignored`); continue }
    const n = normalise(e)
    const segs = n.split('/')
    if (n === '' || n === '.' || n.startsWith('/') || /^[A-Za-z]:/.test(n) || segs.includes('..')) { out.problems.push(`config "renderTargets" holds ${shown(e)}, not a path inside the project (relative to the project root, no "..") — that entry is ignored`); continue }
    if (/[{}[\]!]/.test(n)) { out.problems.push(`config "renderTargets" holds ${shown(e)}: dna's globs have "*", "**" and "?" only (no braces, brackets or "!") — that entry is ignored`); continue }
    // #705 — a run of "**" is one "**" (the same files); more than MAX_GLOBSTARS is refused and named, never cut short
    const g = collapseGlobstars(segs).join('/')
    const stars = globstarCount(g.split('/'))
    if (stars > MAX_GLOBSTARS) { out.problems.push(`config "renderTargets" holds ${shown(e)}: ${stars} "**" segments (more than ${MAX_GLOBSTARS}; "**/**" counts as one) — that entry is ignored; name the folders between them`); continue }
    if (!out.globs.includes(g)) out.globs.push(g)
  }
  return out
}

// `*` and `?` inside one path segment: the classic two-pointer match (no backtracking blow-up)
function segmentMatches(pat, s) {
  let p = 0, i = 0, star = -1, mark = 0
  while (i < s.length) {
    if (p < pat.length && pat[p] === '*') { star = p++; mark = i }
    else if (p < pat.length && (pat[p] === '?' || pat[p] === s[i])) { p++; i++ }
    else if (star >= 0) { p = star + 1; i = ++mark }
    else return false
  }
  while (p < pat.length && pat[p] === '*') p++
  return p === pat.length
}

/** #705 — glob `pat` read once: its segments (a run of `**` collapsed to one), what each is (`ANY`
 *  for `**`, `ONE` for a lone `*`, `LIT` for one with no wildcard, `WILD` otherwise) and, for each
 *  position, how many segments other than `**` are left from it on (each takes exactly one folder or
 *  file name). */
const ANY = 0, ONE = 1, LIT = 2, WILD = 3
function compileGlob(pat) {
  const P = collapseGlobstars(pat.split('/'))
  const m = P.length
  const kind = new Uint8Array(m)
  const left = new Uint32Array(m + 1)
  for (let i = m - 1; i >= 0; i--) {
    const x = P[i]
    kind[i] = x === '**' ? ANY : x === '*' ? ONE : /[*?]/.test(x) ? WILD : LIT
    left[i] = left[i + 1] + (kind[i] !== ANY)
  }
  return { P, kind, left, m }
}

/** Whether compiled glob `c` names path segments `S`: every segment matches, `**` takes any number of
 *  folders, and a pattern that is used up names a folder above the file. #705: no recursion (the depth
 *  of a path or a pattern can never throw) and bounded: the set of pattern positions still alive is
 *  carried forward one path segment at a time, at most |P| × |S| segment matches. A position whose
 *  remaining segments other than `**` outnumber the path segments left is dropped, so a pattern
 *  needing more segments than the path has is refused before any match. */
function segmentsName({ P, kind, left, m }, S) {
  const n = S.length
  if (left[0] > n) return false
  // `on`: the positions alive before path segment j; a "**" may take no folder (it passes the position on)
  let on = new Uint8Array(m + 1)
  let next = new Uint8Array(m + 1)
  on[0] = 1
  for (let i = 0; i < m; i++) if (on[i] && kind[i] === ANY && left[i + 1] <= n) on[i + 1] = 1
  for (let j = 0; j < n; j++) {
    if (on[m]) return true // used up: names a folder above the file
    const s = S[j], room = n - j - 1
    let live = false
    for (let i = 0; i < m; i++) {
      if (!on[i]) continue
      const k = kind[i]
      if (k === ANY) { if (left[i] <= room) { next[i] = 1; live = true } } // the "**" takes this folder too
      else if (left[i + 1] <= room && (k === ONE || (k === LIT ? P[i] === s : segmentMatches(P[i], s)))) { next[i + 1] = 1; live = true }
    }
    if (!live) return false
    for (let i = 0; i < m; i++) if (next[i] && kind[i] === ANY && left[i + 1] <= room) next[i + 1] = 1
    const was = on
    on = next
    next = was.fill(0)
  }
  return on[m] === 1
}

/** Whether glob `pat` (normalised, `readRenderTargetsConfig`) names `file` (project-relative, forward
 *  slashes): every segment matches, `**` takes any number of folders, and a pattern that is used up
 *  names a folder above the file. */
export function globNames(pat, file) {
  return segmentsName(compileGlob(pat), file.normalize('NFC').split('/'))
}

// the first glob of `globs` that names `file`: each glob read once per list, the file once per call
const compiledLists = new WeakMap()
const globOf = (globs, file) => {
  if (!globs.length) return null
  let comp = compiledLists.get(globs)
  if (!comp) compiledLists.set(globs, (comp = globs.map((g) => ({ g, c: compileGlob(g) }))))
  const S = file.normalize('NFC').split('/')
  return comp.find(({ c }) => segmentsName(c, S))?.g ?? null
}

// ── signals ────────────────────────────────────────────────────────────────────────────────
const ROUTE_NAME = /^(?:opengraph-image|twitter-image|icon|apple-icon)[0-9]*$/
// folders that hold code, not routes: a metadata file in one is an ordinary component
const NON_ROUTE_FOLDERS = new Set(['components', 'component', 'ui', 'lib', 'utils', 'hooks', 'helpers', 'public'])

/** Whether a package.json text lists `next` in dependencies or devDependencies (not JSON: no). */
function listsNext(t) {
  try {
    const j = JSON.parse(t.replace(/^\uFEFF/, ''))
    return !!(j && typeof j === 'object' && ((j.dependencies && typeof j.dependencies === 'object' && 'next' in j.dependencies) || (j.devDependencies && typeof j.devDependencies === 'object' && 'next' in j.devDependencies)))
  } catch { return false }
}

/** The folders from `file`'s folder up to the project root (`'.'`), nearest first. */
function foldersUp(file) {
  const out = []
  let dir = path.posix.dirname(String(file))
  for (let guard = 0; guard < 64; guard++) {
    if (dir === '' || dir === '/') dir = '.'
    out.push(dir)
    if (dir === '.') break
    dir = path.posix.dirname(dir)
  }
  return out
}
const pkgPathOf = (dir) => (dir === '.' ? 'package.json' : `${dir}/package.json`)

/** Whether the NEAREST package.json (from `file`'s folder up to `ROOT`) lists `next`: that one file
 *  decides alone, a root that lists `next` does not make a nested app without it a next project. Its
 *  presence is looked at without following a link (lstat); it is read through the guarded reader (real
 *  path inside the repository), and one that cannot be read or is not JSON says no. Each folder once. */
function dependsOnNext(ROOT, file, cache) {
  for (const dir of foldersUp(file)) {
    if (cache.has(dir)) { const v = cache.get(dir); if (v !== null) return v; continue }
    const abs = dir === '.' ? ROOT : path.join(ROOT, dir)
    let present = false
    try { fs.lstatSync(path.join(abs, 'package.json')); present = true } catch { present = false }
    const v = present ? listsNext(packageJsonText(abs, ROOT)) : null // null: no package.json here, look further up
    cache.set(dir, v)
    if (v !== null) return v
  }
  return false
}

/** The same at the base (`rev`), by git blob only (ls-tree + cat-file, nothing of the working tree):
 *  `{ next }` or `{ next: false, problem }`. The nearest package.json the base holds decides; a link or
 *  a submodule there is never followed and says no. */
function dependsOnNextAt(ROOT, rev, file, cache) {
  const key = `${rev}\0${file}`
  if (cache.has(key)) return cache.get(key)
  const cands = foldersUp(file).map(pkgPathOf)
  let res = { next: false }
  const bl = baseBlobs(ROOT, rev, cands)
  if (bl.problem) res = { next: false, problem: bl.problem }
  else {
    const nearest = cands.find((c) => bl.blobs.has(c))
    if (nearest) {
      const blob = bl.blobs.get(nearest)
      const t = blobTexts(ROOT, [blob]).get(blob.sha)
      res = !t || t.problem ? { next: false, problem: `${nearest}: ${t?.problem ?? 'no text'}` } : { next: listsNext(t.src) }
    }
  }
  cache.set(key, res)
  return res
}

/** `'metadata image route'` when `file` is one (see above), else null. `nextOf`: whether the project
 *  of the file depends on `next` (the matcher passes it; a bare call has no project and says no). */
export function routeSignal(file, nextOf = () => false) {
  const segs = String(file).split('/')
  const app = segs.indexOf('app')
  if (app < 0 || app === segs.length - 1) return null
  const below = segs.slice(app + 1)
  if (below.slice(0, -1).some((s) => s.startsWith('_') || NON_ROUTE_FOLDERS.has(s.toLowerCase()))) return null // a private or non-route folder is no route
  const name = below[below.length - 1]
  const dot = name.indexOf('.')
  if (dot <= 0) return null
  return ROUTE_NAME.test(name.slice(0, dot)) && nextOf(file) ? 'metadata image route' : null
}

const isRemotion = (m) => m === 'remotion' || m.startsWith('remotion/') || m.startsWith('@remotion/')
// a named list whose every specifier is `type` brings no value in (`import { type A, type B }`); an empty one is no such list
const allTypeOnly = (named) => named.elements.length > 0 && named.elements.every((el) => el.isTypeOnly)

/** The import signal of a parsed file (its top-level statements only): `imports <module>` or
 *  `imports ImageResponse from <module>`, else null. */
function importSignal(ts, sf) {
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const mod = st.moduleSpecifier.text
      const clause = st.importClause
      if (clause?.isTypeOnly) continue
      if (isRemotion(mod) && !(clause && !clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings) && allTypeOnly(clause.namedBindings))) return `imports ${mod}`
      if ((mod === 'next/og' || mod === '@vercel/og') && clause?.namedBindings && ts.isNamedImports(clause.namedBindings)
          && clause.namedBindings.elements.some((el) => !el.isTypeOnly && (el.propertyName ?? el.name).text === 'ImageResponse')) return `imports ImageResponse from ${mod}`
    } else if (ts.isExportDeclaration(st) && !st.isTypeOnly && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) && isRemotion(st.moduleSpecifier.text)
               && !(st.exportClause && ts.isNamedExports(st.exportClause) && allTypeOnly(st.exportClause))) return `re-exports ${st.moduleSpecifier.text}`
  }
  return null
}

const MAYBE = ['remotion', 'next/og', '@vercel/og']
/** The import signal of `text`, parsed through the run's cache (`cache`: the head, which the reader
 *  parsed) or fresh (the base text). Null when the file is not JS/TS, names none of the modules, or
 *  typescript is unavailable (then the file is not read at all). */
function importSignalOf(file, text, cache) {
  if (!JSTS_TEST(file) || typeof text !== 'string' || !MAYBE.some((m) => text.includes(m))) return null
  const { ts } = activeTypescript()
  if (!ts) return null
  const kind = scriptKindOf(file)
  const sf = cache ? parsedSourceFile(ts, file, text, kind) : ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind)
  return importSignal(ts, sf)
}

// ── the run's matcher ────────────────────────────────────────────────────────────────────────
/**
 * `of(file, headText)` → null (not a render target at the head: nothing to say), else
 * `{ why: [signals], library: true }` or `{ why, library: false, reason }` (a render target at the head
 * that the base was not: judged as web UI, and why). One answer per file per run. `audit`: the head
 * decides. Otherwise the base must agree: `base` the ref of the run, `noBase` the first commit,
 * `baseOf(file)` the file's path at the base (a rename), `configRel` the config file's path (root-
 * relative) for the base's globs.
 */
export function renderTargetMatcher({ ROOT, cfg, audit, base, noBase = false, baseOf = (f) => f, configRel = null }) {
  const conf = readRenderTargetsConfig(cfg)
  const seen = new Map()
  const nextCache = new Map()
  const nextOf = (f) => dependsOnNext(ROOT, f, nextCache)
  const baseNextCache = new Map()
  let rev // lazily: the merge base, or { problem }
  let baseGlobs // lazily: { globs, problem? }
  const revision = () => (rev ??= baseRevision(ROOT, base))
  const baseGlobList = () => {
    if (baseGlobs) return baseGlobs
    baseGlobs = { globs: [] }
    if (!configRel) return baseGlobs
    const r = revision()
    if (r.problem) return (baseGlobs = { globs: [], problem: r.problem })
    const bl = baseBlobs(ROOT, r.rev, [configRel])
    if (bl.problem) return (baseGlobs = { globs: [], problem: bl.problem })
    const blob = bl.blobs.get(configRel)
    if (!blob) return baseGlobs // no config at the base: no globs
    const t = blobTexts(ROOT, [blob]).get(blob.sha)
    if (!t || t.problem) return (baseGlobs = { globs: [], problem: t?.problem ?? 'the base config could not be read' })
    let parsed = null
    try { parsed = JSON.parse(t.src.replace(/^\uFEFF/, '')) } catch { return (baseGlobs = { globs: [], problem: 'the base config is not JSON' }) }
    if (parsed && typeof parsed === 'object') baseGlobs.globs = readRenderTargetsConfig(parsed).globs
    return baseGlobs
  }
  // is the file (at the base, path `bf`) a render target at the base? `{ yes }`, `{ isNew }` (not in the
  // base: the change adds it) or `{ no: reason }`. `hasSignal`: the head holds an import or a route name.
  const atBase = (bf, hasSignal) => {
    const bg = baseGlobList()
    if (!noBase && globOf(bg.globs, bf)) return { yes: true } // the base config names the path (any file, a new one too)
    if (noBase) return hasSignal ? { isNew: true } : { no: 'the first commit has no base' }
    const r = revision()
    if (r.problem) return { no: `the base cannot be read (${r.problem})` }
    const bl = baseBlobs(ROOT, r.rev, [bf])
    if (bl.problem) return { no: `the base cannot be read (${bl.problem})` }
    const blob = bl.blobs.get(bf)
    if (!blob) return hasSignal ? { isNew: true } : { no: 'the file is not in the base, and no base "renderTargets" glob names it' }
    // a route name at the base: the file was there, and the project must have depended on `next` AT THE BASE
    // (its nearest package.json read by blob) — a change that adds `next` cannot turn an existing file into a route
    let routeNo = null
    if (routeSignal(bf, () => true)) {
      const bn = dependsOnNextAt(ROOT, r.rev, bf, baseNextCache)
      if (bn.next) return { yes: true }
      routeNo = bn.problem ? `its package.json at the base could not be read (${bn.problem})` : 'the project did not depend on next at the base'
    }
    const t = blobTexts(ROOT, [blob]).get(blob.sha)
    if (!t || t.problem) return { no: `the base cannot be read (${t?.problem ?? 'no text'})` }
    if (importSignalOf(bf, t.src, false)) return { yes: true }
    if (routeNo) return { no: routeNo }
    return { no: bg.problem ? `the base version had no such import and the base config could not be read (${bg.problem})` : 'the base version was not a render target' }
  }
  const of = (file, headText) => {
    if (seen.has(file)) return seen.get(file)
    const why = []
    const route = routeSignal(file, nextOf)
    if (route) why.push(route)
    const g = globOf(conf.globs, file)
    if (g) why.push(`"renderTargets" glob ${shown(g)}`)
    const imp = importSignalOf(file, headText, true)
    if (imp) why.push(imp)
    let res = null
    if (why.length) {
      if (audit) res = { why, library: true }
      else {
        // a file the change ADDS was never web UI: its import or route name decides. An existing file must have been one at the base.
        const b = atBase(baseOf(file), !!(route || imp))
        res = b.yes || b.isNew ? { why, library: true } : { why, library: false, reason: b.no }
      }
    }
    seen.set(file, res)
    return res
  }
  return { of, seen, conf }
}

const listed = (items, n = 8) => `${items.slice(0, n).join(', ')}${items.length > n ? `, … and ${items.length - n} more` : ''}`

/** The ℹ line: the render-target files (with their signal and finding count) and the ones the change
 *  turned into render targets (judged normally). `files`: `[{ file, why, findings }]`; `became`:
 *  `[{ file, why, reason }]`. */
export function renderTargetsLine({ files, findings, became }) {
  const parts = []
  if (files.length) parts.push(`render targets (#639): ${files.length} file(s) that render video frames or images, not the web UI (Remotion, next/og, a metadata image route or a "renderTargets" glob) — ${findings} finding(s) not judged, never blocking: ${listed(files.map((f) => `${shownName(f.file)} (${shownName(f.why.join(', '))}; ${f.findings} finding(s))`))}`)
  if (became.length) parts.push(`${became.length} file(s) became a render target in this change — judged normally until it is committed: ${listed(became.map((f) => `${shownName(f.file)} (${shownName(f.why.join(', '))}; ${shownName(f.reason)})`))}`)
  return parts.join('; ')
}
