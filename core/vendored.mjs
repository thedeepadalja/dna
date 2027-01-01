/**
 * Issue #589 (ADR-0006 "Vendored copies (#589)") — learned engine only. An UNCHANGED copy of a
 * library component is library code: its values are not findings. A change the project makes inside
 * that copy is judged as usual (founder, 2026-11-12). Its uses still count as usage and conventions
 * (Lead, 2026-11-13; the issue's "not conventions" turned Tailwind half-steps the library uses into
 * near misses in the project's files — ADR-0006 "Vendored copies (#589)").
 *
 * Which files are vendored (`findVendored`):
 *   - every directory a `components.json` (shadcn's config, read by every shadcn-compatible
 *     registry CLI) names as its `aliases.ui` (else `aliases.components` + `/ui`, the CLI's own
 *     fallback), resolved through the `compilerOptions.paths` of the tsconfig.json or jsconfig.json
 *     beside it (JSONC; relative `extends` followed; `references` read when the file itself has no
 *     `paths`). A `components.json` at the project root or up to 3 folders below it, never in
 *     `node_modules` or a dot-folder. Only a directory inside the checked root counts; an alias
 *     that does not resolve is named, never silently dropped;
 *   - the directories of the config's `vendored.dirs`;
 *   - less the files a `vendored.exclude` glob matches (the project's own files). `vendored: false`
 *     turns all of it off.
 *
 * Which LINES of a vendored file are library code (`vendoredMatcher`): the file is compared with
 * the bundled fingerprint of the shadcn registry (`data/shadcn-registry.json`, every style and
 * version of the registry's history, `core/shadcn-fingerprint.mjs`). It is a registry copy only when
 * at least MATCH_SHARE of its lines with entries are lines of the registry component of the same
 * name; then a finding is a library value only when its own line is a line of that component and
 * its class is written in a string on that line (`isLibraryFinding`). Every
 * other line — an edited class, an added variant — is the project's code and judged as usual. A
 * file below the share, with no registry component of its name, or under a `components.json` with
 * `"cssVariables": false` (the CLI rewrites every colour class then) is the project's own code, and
 * named so. No history, no git and no network: it is the same in an audit, a diff run, the hook,
 * a shallow clone and a folder that is no repository.
 */
import { readProjectText } from './safe-read.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { globMatches } from './model.mjs'
import { stripBom } from './json-text.mjs'
import { insideRoot } from './inside-root.mjs'
import { comparePaths } from './path-order.mjs'
import { loadFingerprint, matchFile, MATCH_SHARE, lineLiterals, stripPrefix } from './shadcn-fingerprint.mjs'

/** How deep below the project root a `components.json` is looked for. */
const CONFIG_DEPTH = 3
const CONFIG_NAME = 'components.json'
const EXTENDS_HOPS = 8

const shown = (x) => JSON.stringify(x) ?? String(x)

// ── config ─────────────────────────────────────────────────────────────────────────────────
/** The `vendored` config key: `{ on, exclude, dirs, problems }`. Absent or `true`: on, with no
 *  extra dirs; `false`: off; an object: `{ exclude?: [glob], dirs?: [path] }`. Anything else is
 *  named in `problems` and the default (on) is used. */
export function readVendoredConfig(cfg) {
  const v = cfg?.vendored
  const out = { on: true, exclude: [], dirs: [], problems: [] }
  if (v === undefined || v === true) return out
  if (v === false) return { ...out, on: false }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) {
    out.problems.push(`config "vendored" is ${shown(v)}, not false or an object like {"exclude": ["components/ui/my-card.tsx"], "dirs": ["src/vendor/ui"]} — vendored copies are recognised as by default`) // generic-ok: an example in a config error message
    return out
  }
  for (const k of ['exclude', 'dirs']) {
    if (!Object.hasOwn(v, k)) continue
    const list = v[k]
    if (!Array.isArray(list)) { out.problems.push(`config "vendored.${k}" is ${shown(list)}, not a list of ${k === 'exclude' ? 'globs' : 'paths'} — it is ignored`); continue }
    for (const e of list) {
      if (typeof e === 'string' && e.trim() !== '') out[k].push(e.replace(/\\/g, '/'))
      else out.problems.push(`config "vendored.${k}" holds ${shown(e)}, not a non-empty string — that entry is ignored`)
    }
  }
  const unknown = Object.keys(v).filter((k) => k !== 'exclude' && k !== 'dirs')
  if (unknown.length) out.problems.push(`config "vendored" has ${unknown.length === 1 ? 'a key' : 'keys'} nothing reads: ${unknown.map((k) => JSON.stringify(k)).join(', ')} — the keys are "exclude", "dirs"`)
  return out
}

// ── JSONC (tsconfig.json, jsconfig.json) ─────────────────────────────────────────────────────
/** `text` parsed as JSON with comments and trailing commas (what TypeScript accepts in a
 *  tsconfig), or `null` when it is not. Comments inside strings are kept. */
export function parseJsonc(text) {
  const t = stripBom(String(text))
  try { return JSON.parse(t) } catch { /* comments or trailing commas: below */ }
  let out = ''
  for (let i = 0; i < t.length;) {
    const c = t[i]
    if (c === '"') {
      let j = i + 1
      while (j < t.length && t[j] !== '"') j += t[j] === '\\' ? 2 : 1
      out += t.slice(i, j + 1); i = j + 1; continue
    }
    if (c === '/' && t[i + 1] === '/') { const n = t.indexOf('\n', i); i = n < 0 ? t.length : n; continue }
    if (c === '/' && t[i + 1] === '*') { const n = t.indexOf('*/', i + 2); i = n < 0 ? t.length : n + 2; out += ' '; continue }
    out += c; i++
  }
  // trailing commas, outside strings: the strings are skipped by the same walk
  let res = ''
  for (let i = 0; i < out.length;) {
    const c = out[i]
    if (c === '"') { let j = i + 1; while (j < out.length && out[j] !== '"') j += out[j] === '\\' ? 2 : 1; res += out.slice(i, j + 1); i = j + 1; continue }
    if (c === ',') { let j = i + 1; while (j < out.length && /\s/.test(out[j])) j++; if (out[j] === '}' || out[j] === ']') { i++; continue } }
    res += c; i++
  }
  try { return JSON.parse(res) } catch { return null }
}

const readJsonc = (abs) => {
  let st
  try { st = fs.lstatSync(abs) } catch { return null }
  if (!st.isFile()) return null
  try { return parseJsonc(readProjectText(abs)) } catch { return null }
}

/** The `{ paths, base }` a tsconfig/jsconfig in `dir` gives (`base`: the absolute folder its
 *  `paths` are relative to), following a relative `extends` and, when neither has `paths`, its
 *  `references`; or null. Only files inside `ROOT` are read. */
function tsPaths(ROOT, dir) {
  const visit = (abs, hops, seen) => {
    if (hops > EXTENDS_HOPS || seen.has(abs) || !insideRoot(ROOT, abs)) return null
    seen.add(abs)
    const j = readJsonc(abs)
    if (!j || typeof j !== 'object') return null
    const co = j.compilerOptions && typeof j.compilerOptions === 'object' ? j.compilerOptions : {}
    const here = path.dirname(abs)
    if (co.paths && typeof co.paths === 'object' && !Array.isArray(co.paths)) {
      const base = typeof co.baseUrl === 'string' ? path.resolve(here, co.baseUrl) : here
      return { paths: co.paths, base }
    }
    const ext = typeof j.extends === 'string' ? [j.extends] : Array.isArray(j.extends) ? j.extends.filter((e) => typeof e === 'string') : []
    for (const e of ext) {
      if (!e.startsWith('.')) continue // a package's tsconfig: not read
      const p = path.resolve(here, e)
      const found = visit(/\.json$/.test(p) ? p : `${p}.json`, hops + 1, seen)
      if (found) {
        // a `baseUrl` of this file still places the inherited `paths`
        return typeof co.baseUrl === 'string' ? { paths: found.paths, base: path.resolve(here, co.baseUrl) } : found
      }
    }
    for (const r of Array.isArray(j.references) ? j.references : []) {
      if (typeof r?.path !== 'string') continue
      let p = path.resolve(here, r.path)
      try { if (fs.statSync(p).isDirectory()) p = path.join(p, 'tsconfig.json') } catch { /* named by the caller as unresolved */ }
      const found = visit(p, hops + 1, seen)
      if (found) return found
    }
    return null
  }
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    const found = visit(path.join(dir, name), 0, new Set())
    if (found) return found
  }
  return null
}

/** `alias` (`@/components/ui`) through `paths` (TypeScript's matching: an exact key, else the
 *  `*` key with the longest prefix), as an absolute path, or null. */
function resolveAlias(alias, ts) {
  let best = null
  for (const [k, targets] of Object.entries(ts.paths)) {
    if (!Array.isArray(targets) || typeof targets[0] !== 'string') continue
    const star = k.indexOf('*')
    if (star < 0) { if (k === alias) return path.resolve(ts.base, targets[0]); continue }
    const pre = k.slice(0, star), suf = k.slice(star + 1)
    if (alias.length >= pre.length + suf.length && alias.startsWith(pre) && alias.endsWith(suf) && (!best || pre.length > best.pre.length)) best = { pre, mid: alias.slice(pre.length, alias.length - suf.length), target: targets[0] }
  }
  return best ? path.resolve(ts.base, best.target.replace('*', best.mid)) : null
}

/** The `components.json` files at the project root and up to CONFIG_DEPTH folders below it
 *  (project-relative, sorted), never in `node_modules` or a dot-folder, never through a link. */
function findConfigs(ROOT) {
  const out = []
  const walk = (rel, depth) => {
    let entries
    try { entries = fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true }) } catch { return }
    for (const e of entries.sort((a, b) => comparePaths(a.name, b.name))) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isFile() && e.name === CONFIG_NAME) out.push(r)
      else if (e.isDirectory() && depth < CONFIG_DEPTH && e.name !== 'node_modules' && !e.name.startsWith('.')) walk(r, depth + 1)
    }
  }
  walk('', 0)
  return out.sort(comparePaths)
}

const relOf = (ROOT, abs) => path.relative(ROOT, abs).split(path.sep).join('/')

/**
 * The vendored directories of the project: `{ on, dirs: [{ dir, from, prefix, cssVariables }],
 * unresolved: [{ file, alias, reason }], exclude, problems }`. `dir` is project-relative; `from` is
 * the `components.json` that names it or `"config"`; `prefix` its `tailwind.prefix` (''), and
 * `cssVariables` false when it sets `tailwind.cssVariables: false`.
 */
export function findVendored(ROOT, cfg) {
  const c = readVendoredConfig(cfg)
  const res = { on: c.on, dirs: [], unresolved: [], exclude: c.exclude, problems: c.problems }
  if (!c.on) return res
  const seen = new Map()
  const add = (dir, from, tailwind = {}) => { if (!seen.has(dir)) { const d = { dir, from, prefix: tailwind.prefix ?? '', cssVariables: tailwind.cssVariables !== false }; seen.set(dir, d); res.dirs.push(d) } }
  for (const file of findConfigs(ROOT)) {
    const j = readJsonc(path.join(ROOT, file))
    const aliases = j?.aliases && typeof j.aliases === 'object' ? j.aliases : null
    const alias = typeof aliases?.ui === 'string' ? aliases.ui : typeof aliases?.components === 'string' ? `${aliases.components.replace(/\/$/, '')}/ui` : null
    if (!j) { res.unresolved.push({ file, alias: null, reason: 'it is not JSON dna can read' }); continue }
    if (!alias) { res.unresolved.push({ file, alias: null, reason: 'it names no "aliases.ui" (nor "aliases.components")' }); continue }
    const here = path.join(ROOT, path.dirname(file))
    let abs = null
    if (alias.startsWith('./') || alias.startsWith('../')) abs = path.resolve(here, alias)
    else {
      const ts = tsPaths(ROOT, here)
      if (!ts) { res.unresolved.push({ file, alias, reason: 'no tsconfig.json or jsconfig.json beside it declares "compilerOptions.paths"' }); continue }
      abs = resolveAlias(alias, ts)
      if (!abs) { res.unresolved.push({ file, alias, reason: 'no "compilerOptions.paths" entry of its tsconfig/jsconfig matches the alias' }); continue }
    }
    if (!insideRoot(ROOT, abs)) { res.unresolved.push({ file, alias, reason: `it resolves to ${abs}, outside this project` }); continue }
    let isDir = false
    try { isDir = fs.lstatSync(abs).isDirectory() } catch { /* below */ }
    if (!isDir) { res.unresolved.push({ file, alias, reason: `it resolves to ${relOf(ROOT, abs) || '.'}, which is not a directory here` }); continue }
    const dir = relOf(ROOT, abs)
    if (!dir) { res.unresolved.push({ file, alias, reason: 'it resolves to the project root itself' }); continue }
    const tw = j.tailwind && typeof j.tailwind === 'object' ? j.tailwind : {}
    add(dir, file, { prefix: typeof tw.prefix === 'string' ? tw.prefix : '', cssVariables: tw.cssVariables })
  }
  for (const d of c.dirs) {
    const abs = path.resolve(ROOT, d)
    let isDir = false
    try { isDir = fs.lstatSync(abs).isDirectory() } catch { /* below */ }
    const dir = relOf(ROOT, abs)
    if (!dir || dir.startsWith('..') || path.isAbsolute(dir) || !insideRoot(ROOT, abs)) { res.unresolved.push({ file: 'config', alias: d, reason: 'vendored.dirs entry outside this project (or the root itself)' }); continue }
    if (!isDir) { res.unresolved.push({ file: 'config', alias: d, reason: 'vendored.dirs entry is not a directory here' }); continue }
    add(dir, 'config')
  }
  res.dirs.sort((a, b) => comparePaths(a.dir, b.dir))
  return res
}

/** The vendored directory `file` (project-relative) is in — the deepest one — or null; a file a
 *  `vendored.exclude` glob matches is the project's (null). */
export function vendoredDirOf(v, file) {
  if (!v?.on || !v.dirs.length) return null
  let best = null
  for (const d of v.dirs) if (file.startsWith(d.dir + '/') && (!best || d.dir.length > best.dir.length)) best = d
  if (!best) return null
  if (v.exclude.some((g) => globMatches(g, file) || g === file)) return null
  return best
}

/**
 * The library lines of the vendored files of one run: `{ problem?, source?, of(file, src) }`.
 * `of` returns null for a file in no vendored directory, else `{ dir, component?, share?,
 * libraryLines?: Set<line number>, reason? }` — `libraryLines` only for a registry copy, `reason`
 * (why it is the project's own code) for any other file. One answer per file per run.
 */
export function vendoredMatcher(v) {
  if (!v?.on || !v.dirs.length) return { of: () => null }
  const fp = loadFingerprint()
  const seen = new Map()
  const of = (file, src) => {
    if (seen.has(file)) return seen.get(file)
    const dir = vendoredDirOf(v, file)
    let res = null
    if (dir) {
      if (fp.problem) res = { dir: dir.dir, reason: `${fp.problem}: no file is matched` }
      else if (!dir.cssVariables) res = { dir: dir.dir, reason: `not matched: its components.json sets "cssVariables": false, and the shadcn CLI then rewrites every colour class` }
      else {
        const m = matchFile(fp, file, src, { prefix: dir.prefix })
        res = { dir: dir.dir, prefix: dir.prefix, ...m, ...(m.reason ? { reason: `not matched to the bundled shadcn registry (snapshot ${String(fp.source?.date ?? '').slice(0, 10)}): ${m.reason}` } : {}) }
      }
    }
    seen.set(file, res)
    return res
  }
  return { of, ...(fp.problem ? { problem: fp.problem } : { source: fp.source }), seen }
}

/** Is line `line` of `file` a library line (a line of the registry component the file copies)? */
export const isLibraryLine = (m, line) => !!m?.libraryLines?.has(line)

/** The forms a class token of a literal may be read as: itself, without the project's Tailwind
 *  prefix, without a `!`, without an opacity (`/80`, `/[.5]`). */
function tokenForms(tok, prefix) {
  const out = new Set([tok, stripPrefix(tok, prefix)])
  for (const f of [...out]) out.add(f.replace(/!/g, ''))
  for (const f of [...out]) out.add(f.replace(/\/(?:\d+|\[[^\]]*\])$/, ''))
  return out
}

/**
 * Is the finding of item `raw` on line `line` (text `text`) a library value (#589 review)? Only
 * when the line is a line of the registry component the file copies AND the finding's class is a
 * class written in a string on that very line. The line match reads only the strings of a line, so
 * this keeps out what the match does not see: a value outside the strings (`style={{ padding: 13 }}`
 * beside a registry `className`), and a string or a style object that only STARTS on the line and
 * goes on below it (the finding is placed on its first line; the rest is not part of the match).
 */
export function isLibraryFinding(m, line, text, raw) {
  if (!isLibraryLine(m, line) || typeof raw !== 'string' || !raw || /\s/.test(raw)) return false
  const want = new Set([raw, raw.replace(/!/g, ''), stripPrefix(raw, m.prefix ?? '')])
  for (const lit of lineLiterals(String(text ?? '').trim())) {
    for (const tok of lit.split(/\s+/)) if (tok && [...tokenForms(tok, m.prefix ?? '')].some((f) => want.has(f))) return true
  }
  return false
}

export { MATCH_SHARE }

const listed = (items, n = 8) => `${items.slice(0, n).join(', ')}${items.length > n ? `, … and ${items.length - n} more` : ''}`

/** The ℹ line naming the vendored directories and what was treated as library. `source`: the
 *  fingerprint's source (its snapshot date is named). */
export function vendoredLine(v, { library = 0, libraryFiles = 0, matched = 0, own = 0, source = null } = {}) {
  const dirs = v.dirs.map((d) => `${d.dir} (${d.from === 'config' ? 'config vendored.dirs' : d.from})`)
  const snap = source?.date ? ` (snapshot ${String(source.date).slice(0, 10)})` : ''
  return `vendored copies (#589): ${listed(dirs)} — ${library} library value(s) in ${libraryFiles} file(s) not judged (lines of the shadcn registry${snap}); ${matched} file(s) matched to a registry component${own ? `, ${own} not matched and judged as the project's own code` : ''}; \`dna doctor\` lists them, \`"vendored": false\` turns this off`
}

/** The ⚠ line for `components.json` aliases (and `vendored.dirs` entries) that resolve to no
 *  directory of this project: nothing under them is treated as vendored. */
export function unresolvedLine(unresolved) {
  return `${unresolved.length} vendored director${unresolved.length === 1 ? 'y' : 'ies'} not resolved, nothing under ${unresolved.length === 1 ? 'it' : 'them'} is treated as a library copy: ${listed(unresolved.map((u) => `${u.file}${u.alias ? ` "${u.alias}"` : ''} (${u.reason})`), 4)} — set "vendored": { "dirs": [...] } to name the folder`
}
