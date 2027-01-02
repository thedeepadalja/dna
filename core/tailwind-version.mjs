/**
 * Issue #638 — which Tailwind major a project uses, read STATICALLY: package.json's declared range
 * and, as a check or a tie-break, the lockfile's resolved version. Nothing is executed, imported or
 * installed; this only reads text files. Learned engine only (core/source-tailwind-config.mjs
 * calls it when the Tailwind config did not load).
 *
 * `readTailwind3(root)` → `{ assumed: true, version, via }` when the project is on Tailwind 3,
 * else `{ assumed: false, declared, why? }`:
 *   - `declared: false`: no `tailwindcss` dependency was found; `why` is absent (nothing to say).
 *   - `declared: true` with a `why`: tailwindcss is declared but the version is not known to be 3.x
 *     (a range that is not plain 3.x, a lockfile that disagrees, nothing to decide it). No claim is
 *     made; `why` names the fact so the start/check line can say so.
 *   - `declared: true`, no `why`: plainly not Tailwind 3 (a `^4` range): silent, no-op.
 *
 * Which package.json: the NEAREST one from the checked root upward, never above the repository
 * root (the nearest ancestor holding `.git`; without one, only the root itself). The checked
 * subdirectory's own package.json decides: if it exists and does not declare `tailwindcss`, that is
 * "no dependency" (a hoisted root declaration is not assumed to apply to it). When it declares one,
 * the range is read from `dependencies`, `devDependencies` and `optionalDependencies` (two different
 * ranges are ambiguous). A range is "3.x" only when every alternative is contained in major 3
 * (`^3.4.1`, `~3.3`, `3.x`, `>=3.0.0 <4`, `3.0.0 - 3.4.1`, `||` of such). A tag, `*`, `workspace:`,
 * `catalog:`, `npm:` or an open range (`>=3`) is not: then only the lockfile can decide.
 *
 * The lockfile: the nearest `package-lock.json`, `pnpm-lock.yaml` or `yarn.lock` from the package
 * directory up to the repository root. It gives the resolved version of the package's own
 * `tailwindcss` (npm: `<path>/node_modules/tailwindcss` then the hoisted one; pnpm: the importer
 * entry; yarn: the entry of the declared specifier). A 3.x range plus a lockfile that resolves a
 * different major is ambiguous: no defaults. A 3.x range with no readable lockfile entry stands on
 * the range alone. `bun.lock`/`bun.lockb` are not read. Never throws: an unreadable file is "no lock".
 */
import fs from 'node:fs'
import path from 'node:path'
import { readText, MAX_PACKAGE_JSON } from './safe-read.mjs'

const DEP_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies']
const LOCKFILES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']

const MAX_LOCKFILE = 64 * 1024 * 1024
// S2 — a regular file, within the size cap, whose real path is inside the repository root `top`;
// anything else (a device, a FIFO, a link leading out) reads as absent: `readText`, core/safe-read.mjs (#613)
/** `undefined` absent, `'unsafe'` present but not read (not a regular file, over the cap, outside the
 *  root), `null` present but not a JSON object, else the object. */
function readPackage(p, top) {
  try { fs.lstatSync(p) } catch { return undefined }
  const t = readText(p, MAX_PACKAGE_JSON, top)
  if (t == null) return 'unsafe'
  try { const j = JSON.parse(t.replace(/^\uFEFF/, '')); return j && typeof j === 'object' && !Array.isArray(j) ? j : null } catch { return null }
}
const shownRange = (r) => JSON.stringify(String(r).slice(0, 80))
const exists = (p) => { try { fs.statSync(p); return true } catch { return false } }
const posix = (p) => p.split(path.sep).join('/')

/** The directory holding `.git` at or above `root`, else `root` itself. */
function repoRoot(root) {
  for (let d = root; ; d = path.dirname(d)) {
    if (exists(path.join(d, '.git'))) return d
    if (path.dirname(d) === d) return root
  }
}

/** One alternative of a range as `{ major, plain }`: `plain` when it is wholly inside `major`. */
const NUM = String.raw`v?=?\s*(\d+)(?:\.(?:\d+|[xX*]))?(?:\.(?:\d+|[xX*]))?(?:-[0-9A-Za-z.-]+)?`
function alternativeMajor(alt) {
  const a = alt.trim()
  let m = a.match(new RegExp(`^[\\^~]?\\s*${NUM}$`))
  if (m) return Number(m[1])
  m = a.match(new RegExp(`^${NUM}\\s+-\\s+${NUM}$`)) // hyphen range: both ends in one major
  if (m) {
    const [lo, hi] = a.split(/\s+-\s+/).map((x) => x.trim().match(new RegExp(`^${NUM}$`)))
    return lo && hi && lo[1] === hi[1] ? Number(lo[1]) : null
  }
  m = a.match(new RegExp(`^>=?\\s*${NUM}\\s+<=?\\s*${NUM}$`)) // `>=3.0.0 <4` or `>=3.1 <3.5`
  if (m) {
    const [, loMajor, hiMajor] = m
    const upper = a.split(/\s+/).slice(-1)[0]
    const strict = upper.startsWith('<') && !upper.startsWith('<=')
    const hiBare = /^<\s*v?=?\s*\d+(\.0)*(\.[xX*])*$/.test(upper) // `<4`, `<4.0.0`
    if (Number(hiMajor) === Number(loMajor)) return Number(loMajor)
    if (strict && hiBare && Number(hiMajor) === Number(loMajor) + 1) return Number(loMajor)
  }
  return null
}

/** `'v3'` (every alternative inside 3.x), `'other'` (a plain range of another major only) or
 *  `'unknown'` (a tag, `*`, a protocol, an open range, a mix). */
export function classifyRange(range) {
  const r = String(range ?? '').trim()
  if (r.length > 256 || r === '') return 'unknown'
  const majors = r.split('||').map(alternativeMajor)
  if (majors.some((m) => m == null)) return 'unknown'
  if (majors.every((m) => m === 3)) return 'v3'
  if (majors.every((m) => m !== 3)) return 'other'
  return 'unknown'
}

/** The nearest package.json from `root` up to `top`: `{ dir, pkg }` (`pkg` null when it is not a
 *  JSON object: C3, the search stops there), or null. */
function nearestPackage(root, top) {
  for (let d = root; ; d = path.dirname(d)) {
    const pkg = readPackage(path.join(d, 'package.json'), top)
    if (pkg !== undefined) return { dir: d, pkg }
    if (d === top || path.dirname(d) === d) return null
  }
}

function declaredRanges(pkg) {
  const out = []
  for (const s of DEP_SECTIONS) {
    const v = pkg[s]?.tailwindcss
    if (typeof v === 'string' && !out.includes(v)) out.push(v)
  }
  return out
}

const versionOf = (s) => String(s ?? '').replace(/^['"]|['"]$/g, '').match(/^\d+\.\d+\.\d+[0-9A-Za-z.+-]*/)?.[0] ?? null

function npmLock(text, rel) {
  let j
  try { j = JSON.parse(text) } catch { return null }
  if (j?.packages && typeof j.packages === 'object') {
    for (const key of [...(rel ? [`${rel}/node_modules/tailwindcss`] : []), 'node_modules/tailwindcss']) {
      const v = versionOf(j.packages[key]?.version)
      if (v) return [v]
    }
    return []
  }
  const v = versionOf(j?.dependencies?.tailwindcss?.version)
  return v ? [v] : []
}

function pnpmLock(text, rel) {
  const lines = text.split(/\r?\n/)
  const indent = (l) => l.length - l.trimStart().length
  let from = 0, to = lines.length
  const imp = lines.findIndex((l) => /^importers:\s*$/.test(l))
  if (imp >= 0) {
    const key = rel || '.'
    const start = lines.findIndex((l, i) => i > imp && indent(l) === 2 && l.trim().replace(/:$/, '').replace(/^['"]|['"]$/g, '') === key)
    if (start < 0) return []
    from = start + 1
    to = lines.findIndex((l, i) => i >= from && l.trim() !== '' && indent(l) <= 2)
    if (to < 0) to = lines.length
  } else {
    const pk = lines.findIndex((l) => /^(packages|snapshots):\s*$/.test(l))
    if (pk >= 0) to = pk
  }
  const stack = [] // { ind, key }: the enclosing keys, so the parent is known in one forward pass
  for (let i = from; i < to; i++) {
    const l = lines[i]
    if (l.trim() === '') continue
    const ind = indent(l)
    while (stack.length && stack[stack.length - 1].ind >= ind) stack.pop()
    const m = l.match(/^(\s+)tailwindcss:\s*(.*)$/s)
    // C1 — only under a dependency block (v5 also lists it under `specifiers:`)
    if (m && /^(dependencies|devDependencies|optionalDependencies):$/.test(stack[stack.length - 1]?.key ?? '')) {
      if (m[2].trim() !== '') return [versionOf(m[2].trim())].filter(Boolean)
      for (let k = i + 1; k < to && (lines[k].trim() === '' || indent(lines[k]) > m[1].length); k++) {
        const v = lines[k].match(/^\s+version:\s*(.+)$/s)
        if (v) return [versionOf(v[1].trim())].filter(Boolean)
      }
      return []
    }
    stack.push({ ind, key: l.trim() })
  }
  return []
}

function yarnLock(text, ranges) {
  const wanted = new Set(ranges.flatMap((r) => [`tailwindcss@${r}`, `tailwindcss@npm:${r}`]))
  const out = []
  let hit = false
  for (const line of text.split(/\r?\n/)) {
    if (line !== '' && !/^\s/.test(line) && !line.startsWith('#')) {
      hit = line.replace(/:\s*$/, '').split(',').some((s) => wanted.has(s.trim().replace(/^['"]|['"]$/g, '')))
    } else if (hit) {
      const v = line.match(/^\s+version:?\s+"?([^"\s]+)"?\s*$/s)
      if (v) { const x = versionOf(v[1]); if (x && !out.includes(x)) out.push(x); hit = false }
    }
  }
  return out
}

/** The resolved tailwindcss versions the nearest lockfile gives the package at `dir`:
 *  `{ file, versions }`, or null when there is no lockfile. `versions` may be empty (no entry). */
function lockedVersions(dir, top, ranges) {
  for (let d = dir; ; d = path.dirname(d)) {
    for (const name of LOCKFILES) {
      const file = path.join(d, name)
      const text = readText(file, MAX_LOCKFILE, top)
      if (text == null) continue
      const rel = posix(path.relative(d, dir))
      const versions = (name === 'package-lock.json' ? npmLock(text, rel) : name === 'pnpm-lock.yaml' ? pnpmLock(text, rel) : yarnLock(text, ranges)) ?? []
      return { file: name, versions }
    }
    if (d === top || path.dirname(d) === d) return null
  }
}

const three = (v) => /^3\./.test(v)

/** #2: the major of the `tailwindcss` installed for `root` (the nearest `node_modules` up to the
 *  repository root, its package.json read as text), or null when none is found or readable. */
export function installedTailwindMajor(root) {
  const start = path.resolve(root)
  const top = repoRoot(start)
  for (let d = start; ; d = path.dirname(d)) {
    const file = path.join(d, 'node_modules', 'tailwindcss', 'package.json')
    if (exists(file)) {
      // pnpm links the package inside the repository's own node_modules/.pnpm
      try { return Number(/^(\d+)\./.exec(JSON.parse(readText(file, MAX_PACKAGE_JSON, top)).version)?.[1]) || null } catch { return null }
    }
    if (d === top || path.dirname(d) === d) return null
  }
}

/** #2: whether the nearest package.json lists a build package that exists for Tailwind 4 only. */
export function declaresTailwind4Build(root) {
  const start = path.resolve(root)
  const pkg = nearestPackage(start, repoRoot(start))?.pkg
  return !!pkg && typeof pkg === 'object' && DEP_SECTIONS.some((s) => ['vite', 'postcss', 'cli'].some((n) => typeof pkg[s]?.[`@tailwindcss/${n}`] === 'string'))
}

/** See the header. */
export function readTailwind3(root) {
  try {
    const top = repoRoot(root)
    const near = nearestPackage(root, top)
    if (!near) return { assumed: false, declared: false }
    if (near.pkg === 'unsafe') return { assumed: false, declared: false, why: 'package.json could not be read safely (not a regular file, too large, or outside the repository)' }
    if (near.pkg === null) return { assumed: false, declared: false, why: 'package.json is not valid JSON' }
    const ranges = declaredRanges(near.pkg)
    if (ranges.length === 0) return { assumed: false, declared: false }
    const lock = lockedVersions(near.dir, top, ranges)
    const locked = lock?.versions ?? []
    const shown = ranges.map(shownRange).join(' and ')
    if (ranges.length === 1 && classifyRange(ranges[0]) === 'v3') {
      const bad = locked.find((v) => !three(v))
      if (bad) return { assumed: false, declared: true, why: `package.json declares tailwindcss ${shown} but ${lock.file} resolves ${JSON.stringify(bad.slice(0, 40))}, so the Tailwind version is ambiguous` }
      return { assumed: true, version: locked[0] ?? shownRange(ranges[0]), via: locked.length ? `package.json ${shown}, ${lock.file} ${locked[0]}` : `package.json ${shown}` }
    }
    if (ranges.length === 1 && classifyRange(ranges[0]) === 'other') return { assumed: false, declared: true }
    if (locked.length && locked.every((v) => !three(v))) return { assumed: false, declared: true }
    if (locked.length && locked.every(three)) return { assumed: true, version: locked[0], via: `${lock.file} ${locked[0]} (package.json declares ${shown}, which does not pin a major)` }
    return { assumed: false, declared: true, why: `package.json declares tailwindcss ${shown}, which does not pin Tailwind 3, and ${lock ? (locked.length ? `${lock.file} resolves ${locked.map((v) => JSON.stringify(v.slice(0, 40))).join(', ')}` : `${lock.file} has no entry for it`) : 'no readable lockfile decides it'}` }
  } catch {
    return { assumed: false, declared: false }
  }
}
