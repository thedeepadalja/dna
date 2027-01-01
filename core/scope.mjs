/**
 * Which files are sources — the ONE definition (#299).
 *
 * `includePaths` and `excludePaths` are lists of literal paths, relative to the project
 * root: a directory (everything under it) or a single file. `dna check`, `dna start` and
 * `dna doctor` ask here whether a file is in scope and which files to read: the checker's
 * lint, coverage and usage walks (core/lint.mjs), doctor's backlog pass (core/backlog.mjs)
 * and its `unscanned-styles` check (core/unscanned.mjs), and every `dna start` scan
 * (core/start-sources.mjs), and `dna similar`'s audit walk and diff filter
 * (core/similar.mjs, #301). None of them keeps include/exclude logic of its own, so they
 * cannot disagree about what counts as a source (design-law test 4).
 *
 *   - An entry is NORMALISED once, here: backslashes are separators, repeated separators
 *     are one, `./` and a trailing `/` are dropped, `a/../b` is `b`. `lib/`, `./lib` and
 *     `lib//` all mean `lib`; `.` is the project root. An absolute entry inside the
 *     project root is its root-relative path (the root and the entry compared as written
 *     and, failing that, as real paths — a root reached through a symlink).
 *   - An entry that resolves OUTSIDE the project root (absolute elsewhere, `..`, `../x`,
 *     `a/../../x`) is not in the scope at all: it reads and excludes nothing, for the
 *     usage walk too. (`C:\x` is absolute only on Windows; elsewhere it is the relative
 *     path `C:/x`, like any other name.)
 *   - A file is in scope when it is under an include entry and under no exclude entry.
 *   - A path with a `node_modules` segment is never in scope, wherever it sits. Nothing
 *     else is skipped by name: a dot-directory, `dist` or `build` inside an include entry
 *     is read unless `excludePaths` names it.
 *   - An entry that is not a string, or is empty, is ignored: `""` is not the project root.
 *   - `includePaths`, `excludePaths` or `tokenSources` written as a bare string is a list
 *     of that one entry; any other value that is not a list has no entries (#301).
 *   - Entries are not patterns. One that does not exist, or is outside the project, reads
 *     nothing. Every entry that cannot do what its author meant — those, an ignored one, an
 *     include entry under an exclude entry, an exclude entry that is the project root — is
 *     named by `scopeProblems` (`dna check`'s and `dna start`'s ⚠ lines, `dna doctor`'s
 *     `scan-paths` line).
 * WHICH files are token sources is not decided here: a token source is read for its
 * definitions wherever it sits, an excluded directory included.
 */
import fs from 'node:fs'
import path from 'node:path'
import { readdirSorted } from './path-order.mjs'
import { walkableDir, repoTop, leadsOutside } from './safe-read.mjs'
import { tokenSourceEntryProblem, tokenSourceEntryLine, tokenSourceCaseSpelling, tokenSourceCaseLine, caseOnlySpelling, caseCache, CASE_ONLY, realExisting, nfc, globMatchesAnyFile, tokenSourceNoMatchLine, quietWhenUnmatched, splitGlob } from './model.mjs'

const slashes = (p) => String(p).replace(/\\/g, '/')
const normalise = (p) => path.posix.normalize(slashes(p)).replace(/(?<=.)\/$/, '')
const outside = (rel) => rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)
const under = (p, f) => p === '.' || f === p || f.startsWith(p + '/')
// `p` with its longest existing leading part resolved through symlinks (`realExisting`, core/model.mjs)
const real = realExisting
/** One entry, normalised (module comment): its root-relative path, or `null` when it is
 *  not in the scope — it is not a string, is empty, or resolves outside the project root
 *  (`NOT_A_STRING` / `EMPTY` say which of the first two). Without `ROOT` an absolute entry
 *  cannot be placed. */
const NOT_A_STRING = (p) => typeof p !== 'string'
const EMPTY = (p) => p.trim() === ''
function entryOf(p, ROOT) {
  if (NOT_A_STRING(p) || EMPTY(p)) return null
  let s = slashes(p)
  if (path.isAbsolute(s)) {
    if (ROOT === undefined) return null
    let rel = path.relative(path.resolve(ROOT), path.resolve(s))
    if (outside(rel)) rel = path.relative(real(path.resolve(ROOT)), real(path.resolve(s)))
    s = slashes(rel)
  }
  const n = normalise(s)
  return outside(n) ? null : n
}

/** A config list as its entries (module comment): a list is itself, a bare string is a
 *  one-entry list, anything else has none. */
export const asList = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : [])
const LIST_KEYS = ['includePaths', 'excludePaths', 'tokenSources']
const NOT_A_LIST = { includePaths: 'no file is read', excludePaths: 'nothing is excluded', tokenSources: 'no token source is read' }
// a Symbol key: nothing a config file holds (a `"notLists"` key of its own) can be taken for it
const NOT_LISTS = Symbol('notLists')
const notLists = (cfg) => cfg[NOT_LISTS] ?? LIST_KEYS.filter((k) => cfg[k] !== undefined && !Array.isArray(cfg[k])).map((k) => [k, cfg[k]])
/** `cfg` with each of the three list keys it holds made a list (`asList`), so no reader
 *  meets a string where it expects entries. What was not a list is kept under `NOT_LISTS`
 *  (`[key, value as written]`) for `scopeProblems` to name; absent when every key was one. */
export function withLists(cfg) {
  const was = notLists(cfg)
  return was.length ? { ...cfg, ...Object.fromEntries(was.map(([k, v]) => [k, asList(v)])), [NOT_LISTS]: was } : cfg
}

/** The config's include and exclude entries that lie inside the project, normalised, each
 *  once, in the order written. */
export function scanScope(cfg, ROOT) {
  const entries = (list) => [...new Set(asList(list).map((p) => entryOf(p, ROOT)).filter((p) => p !== null))]
  return { include: entries(cfg.includePaths), exclude: entries(cfg.excludePaths) }
}

/** Whether root-relative `file` is in scope (module comment) — with `resolverFor`, the
 *  whole of "does `dna check` read this file". */
export function inScanPaths(file, cfg, scope = scanScope(cfg)) {
  // #431 — compared in NFC (`nfc`, core/model.mjs): git names `café/` with one code point on
  // macOS, and an entry written with a combining accent reads the same directory
  const f = nfc(normalise(file))
  return !f.split('/').includes('node_modules') && scope.include.some((p) => under(nfc(p), f)) && !scope.exclude.some((p) => under(nfc(p), f))
}

/** Every file in scope, root-relative, each ONCE however many entries reach it: entry by
 *  entry in the order listed, the files under one entry in project path order (#385,
 *  core/path-order.mjs — the same on every file system, so `dna check` prints its findings in
 *  the same order everywhere), a file reached by several entries at its first. An entry that
 *  names a file is that file. `skipToolDirs` also leaves out dot-directories, `dist` and
 *  `build` below an entry (`dna start`'s composition scan). */
export function* scanFiles(ROOT, cfg, { skipToolDirs = false } = {}) {
  const scope = scanScope(cfg, ROOT)
  const seen = new Set()
  const excluded = (rel) => scope.exclude.some((p) => under(nfc(p), nfc(normalise(rel)))) // #431: as `inScanPaths`
  function* walk(dir) {
    for (const e of readdirSorted(path.join(ROOT, dir))) {
      const rel = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || excluded(rel)) continue
        if (!skipToolDirs || (!e.name.startsWith('.') && e.name !== 'dist' && e.name !== 'build')) yield* walk(rel)
      } else if (!seen.has(rel) && !excluded(rel)) { seen.add(rel); yield rel }
    }
  }
  let top = null // #613: the repository holding ROOT, found at the first directory entry
  for (const entry of scope.include) {
    let stat
    try { stat = fs.statSync(path.join(ROOT, entry)) } catch { continue }
    if (entry.split('/').includes('node_modules') || excluded(entry)) continue
    if (stat.isDirectory()) { if (walkableDir(ROOT, path.join(ROOT, entry), (top ??= repoTop(ROOT)), `includePaths ${JSON.stringify(entry)}`)) yield* walk(entry) } // #613: never a directory leading out of the repository
    else if (!seen.has(entry)) { seen.add(entry); yield entry }
  }
}

/** One sentence per `includePaths` / `excludePaths` / `tokenSources` value that is not a
 *  list (#301), then one per include or exclude entry that cannot do what its author meant, the
 *  first of these that is true of it: it is not a string or is empty (ignored), it is
 *  outside the project, it does not exist (an entry holding a glob character is told that
 *  entries are not patterns), it is an include entry inside `node_modules` or under an
 *  exclude entry, or it is an exclude entry that is the project root. Entries are named as
 *  written. Then (#402) one per `tokenSources` entry dna cannot read
 *  (`tokenSourceEntryProblem`, core/model.mjs: not a string, a NUL character, an unclosed
 *  `[`; #403: an absolute path, with the entry to write instead), each once: it matches
 *  nothing, and the other entries are read. #403 — an include entry or a `tokenSources` entry
 *  that matches only because the file system ignores case (`Src` for `src`, on macOS) is
 *  still read, and named with its spelling on disk: git compares names with their case, so
 *  staleness (and, for an include entry, diff mode) would otherwise miss it in silence. On a
 *  case-sensitive file system such an entry does not exist, so nothing changes there. #431 —
 *  so is such an exclude entry (paths are compared with their case, so it excludes nothing
 *  spelled as on disk), and a `tokenSources` entry the config lists that matches no file (a
 *  typo, a missing folder; `quietWhenUnmatched` says which built-in entries are not named). */
export const scopeProblems = (ROOT, cfg) => scopeReport(ROOT, cfg).lines

/** #403 — the include and `tokenSources` entries that match only because the file system
 *  ignores case, as `scopeProblems` names them: `[{ key, pattern, write }]` (`key`
 *  `includePaths` or `tokenSources`, the entry as written, and as it is spelled on disk),
 *  include entries first. Identity staleness lists them as not counted (core/lint.mjs). */
export const caseMismatches = (ROOT, cfg) => scopeReport(ROOT, cfg).cased

function scopeReport(ROOT, cfg) {
  const out = notLists(cfg).map(([k, v]) => `"${k}" is ${JSON.stringify(v) ?? String(v)}, not a list — ${typeof v === 'string' ? `read as ${JSON.stringify([v])}` : `ignored, so ${NOT_A_LIST[k]}`}`)
  const cased = []
  const cache = caseCache() // #403: each directory listed once for the whole config
  const { include, exclude } = scanScope(cfg, ROOT)
  for (const [kind, list] of [['include', cfg.includePaths], ['exclude', cfg.excludePaths]]) {
    for (const p of new Set(asList(list))) {
      if (NOT_A_STRING(p)) { out.push(`${kind} path ${JSON.stringify(p) ?? String(p)} is not a string — entry ignored`); continue }
      if (EMPTY(p)) { out.push(`${kind} path '${p}' is empty — empty entry ignored`); continue }
      const n = entryOf(p, ROOT)
      const by = kind === 'include' && n !== null && !exclude.includes('.') ? exclude.find((x) => under(x, n)) : undefined
      if (n === null) out.push(`${kind} path '${p}' is outside the project — only paths inside the project root are read, so it ${kind === 'include' ? 'reads' : 'excludes'} nothing`)
      else if (kind === 'exclude' && n === '.') out.push(`exclude path '${p}' is the project root — it excludes every file, so nothing is read`)
      else if (!fs.existsSync(path.join(ROOT, n))) out.push(`${kind} path '${p}' does not exist${/[*?[\]{}]/.test(n) ? ' — entries are literal paths, not patterns: a glob is not expanded' : ''}`)
      else if (kind === 'include' && n.split('/').includes('node_modules')) out.push(`include path '${p}' is inside node_modules — node_modules is never a source, so it reads nothing`)
      else if (by !== undefined) out.push(`include path '${p}' is under exclude path '${by}' — it reads nothing`)
      else if (kind === 'include') {
        // #403 — read as today, and named: git compares names with their case
        const disk = caseOnlySpelling(ROOT, n, cache)
        if (disk !== null) {
          out.push(`include path '${p}' matches ${disk} ${CASE_ONLY} — git does not, so a commit there does not mark the identity stale and a diff there is not checked; write it as '${disk}'`)
          cased.push({ key: 'includePaths', pattern: p, write: disk })
        }
      } else {
        // #431 — an exclude entry is compared with each file's path as written, case and all:
        // the files under it, named as on disk, are not excluded — unless the walk reaches them
        // through an include entry spelled the same way (`Src` and `Src/legacy`), whose files it
        // names as that entry spells them: then they are excluded, and only while both stay so
        const disk = caseOnlySpelling(ROOT, n, cache)
        if (disk !== null) {
          const inc = include.find((i) => i !== '.' && under(i, n) && (caseOnlySpelling(ROOT, i, cache) ?? i) + n.slice(i.length) === disk)
          const incDisk = inc === undefined ? null : caseOnlySpelling(ROOT, inc, cache)
          out.push(inc === undefined
            ? `exclude path '${p}' matches ${disk} ${CASE_ONLY} — dna compares paths with their case, so the files under ${disk} are not excluded; write it as '${disk}'`
            : `exclude path '${p}' matches ${disk} ${CASE_ONLY} — it excludes the files under it only because include path '${inc}' is spelled the same way (dna compares paths with their case); write both as on disk: exclude path '${disk}', include path '${incDisk}'`)
        }
      }
    }
  }
  for (const p of new Set(asList(cfg.tokenSources))) {
    const problem = tokenSourceEntryProblem(p)
    if (problem) { out.push(tokenSourceEntryLine(p, problem, ROOT)); continue }
    const disk = tokenSourceCaseSpelling(p, ROOT, cache) // #403
    if (disk !== null) { out.push(tokenSourceCaseLine(p, disk)); cased.push({ key: 'tokenSources', pattern: p, write: disk }); continue }
    // #613 — an entry whose directory leads out of the repository is never read: said so, not "matches no file"
    const base = path.join(ROOT, splitGlob(p)[0])
    if (fs.existsSync(base) && leadsOutside(ROOT, base)) { out.push(`tokenSources ${JSON.stringify(p)} leads outside the repository — dna reads no file there (#613), so no token is read through it`); continue }
    // #431 — an entry the config's author wrote that matches no file; a built-in one is looked for on every project
    if (!quietWhenUnmatched(p, cfg) && !globMatchesAnyFile(p, ROOT)) out.push(tokenSourceNoMatchLine(p))
  }
  return { lines: out, cased }
}
