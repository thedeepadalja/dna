/**
 * Issue #692 — where an allowed value is legal.
 *
 * `dna allow` used to make a value legal in every file: one approved banner colour became a
 * colour any new component could use. An adopted identity entry may now carry `in`, the files
 * and folders it is legal in:
 *
 *   palette:
 *     banner: { value: "#ff5a1f", from: "dna allow", at: 2026-12-02, reason: "…", in: "app/Banner.tsx" }
 *
 *   - `in: "<path>, <path>"`  project-relative, `/`-separated; a folder ends with `/` and covers
 *                             every file under it. The value stays a finding everywhere else, and
 *                             that finding names where it IS allowed.
 *   - `in: "*"`               every file — written by `dna allow … --everywhere`, said explicitly.
 *   - no `in`                 every file, as before 0.2.43 (an entry written by an older dna, or
 *                             by hand). Nothing tightens on upgrade; `dna doctor` names the
 *                             `dna allow` entries that have no `in`.
 *
 * How `dna check` reads it: the project-wide system is the identity WITHOUT the scoped entries
 * (`splitScoped`). A file inside an entry's `in` is judged with the identity WITH the entries
 * that cover it (`identityWith`), built once per distinct set of entries. A renamed file is
 * covered through the path it had at the base of the change (`dna check`'s rename list), so a
 * move that keeps the content does not start to block.
 *
 * The paths come from a command line and from a committed file, so they are data only: each is
 * read through `scopePathProblem` (relative, inside the project, no `..`, no control character),
 * compared as text with the files dna scans, and never handed to a shell, to git, or to the file
 * system for anything but the existence check `dna allow` and `dna doctor` make. A path that does
 * not pass covers nothing, and is named (`dna check` one ⚠ line, `dna doctor` each).
 */
import fs from 'node:fs'
import path from 'node:path'
import { nfc, buildModel, colorKey } from './model.mjs'
import { entryPx } from './identity.mjs'
import { fontKey, fontStack, primaryFamily } from './fonts.mjs'
import { insideRoot } from './inside-root.mjs'
import { scanFiles } from './scope.mjs'
import { resolverFor, readerOpts } from './resolvers.mjs'
import { cachedRead } from './parse-cache.mjs'
import { bindRead } from './bind.mjs'
import { readProjectText, withReadGuard } from './safe-read.mjs'
import { withProjectTypescript } from './ts-capability.mjs'
import { withParseCache } from './parse-cache.mjs'
import { gitTry } from './git.mjs'
import { allowCommand, shellQuote } from './near-match.mjs' // #757
import { matchIgnore, matchBlock, parseBlocks } from './lint.mjs' // (called at run time only: no load-order dependency)
import { OLD_RULE_AXES, NEAR_MISS, UNUSUAL, RAW_VALUE } from './judge.mjs'

/** The entry field, and its value for "every file". */
export const IN_FIELD = 'in'
export const EVERYWHERE = '*'

// The blocks an adopted entry can sit in: the identity map that holds it, its rule prefix, and
// the axis (the `dna allow` axis word) a finding is matched on.
const BLOCKS = [
  { map: 'palette', prefix: 'palette.', axis: 'color' },
  { map: 'typeEntries', flat: 'type', prefix: 'scales.type.', axis: 'type' },
  { map: 'radiusEntries', flat: 'radius', prefix: 'scales.radius.', axis: 'radius' },
  { map: 'fonts', prefix: 'fonts.', axis: 'font' },
  { map: 'spacingScaleAdopted', prefix: 'scales.spacingScaleAdopted.', axis: 'spacing' },
]

const CONTROL = /[\u0000-\u001f\u007f]/

/** Why `p` (one path as stored in `in`) cannot be a scope path, or null. Lexical only: a stored
 *  path is never resolved on disk to decide what it covers. */
export function scopePathProblem(p) {
  if (typeof p !== 'string' || p.trim() === '') return 'an empty path'
  if (CONTROL.test(p)) return 'it holds a control character'
  if (p.includes(',')) return 'it holds a comma, which separates the paths of `in`'
  if (p.includes('*')) return '`*` stands alone for every file and is no part of a path'
  if (p.includes('\\')) return 'it holds a backslash — write the path with `/`'
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) return 'it is absolute — write it relative to the project root'
  const parts = p.split('/')
  if (parts.includes('..')) return 'it holds `..` — a scope path stays inside the project'
  if (parts.filter((s) => s !== '' && s !== '.').length === 0) return 'it names the whole project — that is `in: "*"` (`--everywhere`)'
  return null
}

/** A stored path as it is compared: `./` and repeated `/` taken out (a folder keeps its trailing `/`). */
const canonical = (p) => {
  const dir = p.endsWith('/')
  const s = p.split('/').filter((x) => x !== '' && x !== '.').join('/')
  return nfc(dir ? `${s}/` : s)
}

/**
 * One entry's `in`, read: `null` when it has none (every file, as before 0.2.43), else
 * `{ everywhere: true }` or `{ paths: [p], problems: [{ path, why }] }` — `paths` the ones that
 * pass `scopePathProblem` (canonical), `problems` the ones that do not (they cover nothing).
 */
export function scopeOfEntry(entry) {
  if (!entry || typeof entry !== 'object' || entry[IN_FIELD] == null) return null
  const raw = String(entry[IN_FIELD]).trim()
  if (raw === EVERYWHERE) return { everywhere: true }
  const paths = [], problems = []
  for (const p of raw.split(',').map((s) => s.trim())) {
    const why = scopePathProblem(p)
    if (why) problems.push({ path: p, why })
    else if (!paths.includes(canonical(p))) paths.push(canonical(p))
  }
  return { paths, problems }
}

/** The `in` text for `paths` (canonical), or for every file. */
export const inText = (scope) => (scope.everywhere ? EVERYWHERE : scope.paths.join(', '))

/** Whether the scope path `p` covers the project file `file` (project-relative, either separator). */
export function pathCovers(p, file) {
  const f = nfc(String(file).split(path.sep).join('/'))
  return p.endsWith('/') ? f.startsWith(p) : f === p
}

/**
 * The identity's entries that hold an `in` with paths (not `*`):
 * `[{ rule, block, name, axis, entry, paths, problems }]`, in block then name order.
 */
export function scopedEntries(identity) {
  const out = []
  if (!identity) return out
  for (const b of BLOCKS) {
    for (const [name, entry] of Object.entries(identity[b.map] ?? {})) {
      const s = scopeOfEntry(entry)
      if (!s || s.everywhere) continue
      out.push({ rule: b.prefix + name, block: b, name, axis: b.axis, entry, paths: s.paths, problems: s.problems })
    }
  }
  return out
}

/** The `dna allow` entries with no `in` (legal in every file because they predate the scope):
 *  `[{ rule, axis, name, value }]`. `dna doctor` names them. */
export function unscopedAllows(identity) {
  const out = []
  if (!identity) return out
  for (const b of BLOCKS) {
    for (const [name, entry] of Object.entries(identity[b.map] ?? {})) {
      if (entry?.from !== 'dna allow' || entry[IN_FIELD] != null) continue
      out.push({ rule: b.prefix + name, axis: b.axis, name, value: String(entry.value) })
    }
  }
  return out
}

const without = (map, names) => {
  if (!map) return map
  const out = {}
  for (const [k, v] of Object.entries(map)) if (!names.has(k)) out[k] = v
  return out
}

/** The identity as every file sees it: the scoped entries taken out of their blocks (a copy; the
 *  parse's other fields — lines, annotations, unread text — are the same objects). */
export function projectWideIdentity(identity, scoped = scopedEntries(identity)) {
  if (!identity || !scoped.length) return identity
  const by = (map) => new Set(scoped.filter((s) => s.block.map === map).map((s) => s.name))
  const out = { ...identity }
  for (const b of BLOCKS) {
    const names = by(b.map)
    if (!names.size) continue
    out[b.map] = without(identity[b.map], names)
    if (b.flat) out[b.flat] = without(identity[b.flat], names)
  }
  return out
}

/** `wide` (the project-wide identity) with `entries` (some of `scopedEntries`) put back: the
 *  identity a file inside their `in` is judged with. An adopted spacing step also joins
 *  `spacingScale`, where a project-wide adoption puts it. */
export function identityWith(wide, entries) {
  const out = { ...wide }
  for (const s of entries) {
    const b = s.block
    out[b.map] = { ...(out[b.map] ?? {}), [s.name]: s.entry }
    if (b.flat) { const px = entryPx(s.entry.value); if (px != null) out[b.flat] = { ...(out[b.flat] ?? {}), [s.name]: px } }
    if (b.map === 'spacingScaleAdopted') {
      const px = entryPx(s.entry.value)
      if (px != null && !(out.spacingScale ?? []).includes(px)) out.spacingScale = [...(out.spacingScale ?? []), px].sort((a, c) => a - c)
    }
  }
  return out
}

/** The scoped entries that cover `file` — through its own path, or the path it had at the base
 *  of the change (`baseFile`, a rename dna's diff reported). */
export function entriesCovering(scoped, file, baseFile = null) {
  return scoped.filter((s) => s.paths.some((p) => pathCovers(p, file) || (baseFile != null && pathCovers(p, baseFile))))
}

/** A font usage's primary family, as the rules read it (a `var()` followed through `fontProps`). */
const familyOf = (d, model) => d.family ?? primaryFamily(d.stack, model?.fontProps)?.family ?? null

/** Whether a bound fact `d` holds the value of scoped entry `s` (on its axis); `model` reads a font
 *  usage's primary family through the custom properties it names. */
export function factHolds(s, d, model = null) {
  if (!d) return false
  const v = s.entry?.value
  switch (s.axis) {
    case 'color': return d.kind === 'color' && !d.family && d.hex != null && colorKey(String(d.hex)) === colorKey(String(v))
    case 'type': return d.kind === 'fontSize' && d.px != null && d.px === entryPx(v)
    case 'radius': return d.kind === 'radius' && d.px != null && d.px === entryPx(v)
    case 'spacing': return d.kind === 'spacing' && d.px != null && Math.abs(d.px) === Math.abs(entryPx(v) ?? NaN)
    case 'font': { if (d.kind !== 'fontFamily') return false; const f = familyOf(d, model); return f != null && fontKey(f) === fontKey(v) }
    default: return false
  }
}

/** #757 — a value on an axis, as the bound fact `factHolds` compares: `dna start --force` and
 *  `dna doctor` ask it whether an entry holds a value, so they and the check cannot disagree. */
export function factOf(axis, value) {
  switch (axis) {
    case 'color': return { kind: 'color', hex: String(value) }
    case 'type': return { kind: 'fontSize', px: entryPx(value) }
    case 'radius': return { kind: 'radius', px: entryPx(value) }
    case 'spacing': return { kind: 'spacing', px: entryPx(value) }
    case 'font': return { kind: 'fontFamily', family: String(value) }
    default: return null
  }
}

/**
 * Issue #757 — asked by `dna start --force` before it records a value seen in usage: `scoped` (some
 * of `scopedEntries(identity)`, the ones the run writes back) → `(block, value) => entries`, the
 * scoped entries that hold it when `identity` (the previous one) holds it nowhere for every file.
 * A new entry has no `in`, so it would undo their "these files only". `[]`: record it as ever.
 * `block` is where the entry would go. A value held there, or where it is as legal or more, is
 * already project-wide (a type step also covers the sizes only seen in classes).
 */
export function scopedOnlyHolders(identity, scoped) {
  if (!scoped.length) return () => []
  const wide = projectWideIdentity(identity)
  const values = (map) => Object.values(map ?? {}).flatMap((e) => (e && typeof e === 'object' ? [e.value, e.resolves] : [e])).filter((v) => v != null)
  const HELD = {
    palette: ['color', values(wide.palette)],
    type: ['type', values(wide.type)],
    fontSizeObserved: ['type', [...values(wide.type), ...(wide.fontSizeObserved ?? [])]],
    radius: ['radius', [...values(wide.radius), ...(wide.radiusIdioms ?? [])]],
    spacingObserved: ['spacing', [...(wide.spacingObserved ?? []), ...(wide.spacingScale ?? []), ...(wide.declaredScale ?? []), ...values(wide.spacingScaleAdopted)]],
    fonts: ['font', values(wide.fonts)],
  }
  return (block, value) => {
    const [axis, held] = HELD[block]
    const fact = factOf(axis, value)
    const entries = scoped.filter((s) => s.axis === axis && factHolds(s, fact))
    return entries.length && !held.some((v) => factHolds({ axis, entry: { value: v } }, fact)) ? entries : []
  }
}

/**
 * #757 — the `dna allow` command that adds `files` to the `in` of the entry holding `value`, or with
 * no file it can name (`in` takes no path with a comma or a control character) allows it everywhere:
 * `{ command, unnamed }`, `unnamed` the files left out. `command` is null when the value cannot be
 * written on a command line.
 */
export function allowInCommand({ axis, value, name }, files) {
  const base = allowCommand(axis, value)
  if (base == null) return { command: null, unnamed: files }
  const named = files.filter((f) => scopePathProblem(f) == null && !/[\p{Cf}\u2028\u2029]/u.test(f))
  const paths = named.map((f) => (f.startsWith('-') ? `./${f}` : f)).join(',')
  return {
    // (the entry's own name where `--as` is required; it is kept whatever is given)
    command: `${base.replace('--as "<name>"', () => `--as ${/^[A-Za-z][\w-]*$/.test(name) ? name : 'allowed'}`)} ${named.length ? `--in ${/^[\w./@+,-]+$/.test(paths) ? paths : shellQuote(paths)}` : '--everywhere'}`,
    unnamed: files.filter((f) => !named.includes(f)),
  }
}

/** The note a finding elsewhere carries: where the value IS allowed. */
export function allowedOnlyNote(entries, file) {
  const parts = entries.map((s) => `${s.paths.length ? s.paths.join(', ') : 'no file (its `in` paths are not valid — dna doctor)'} (${s.rule})`)
  const here = String(file).split(path.sep).join('/')
  return `allowed only in ${parts.join('; ')}; to allow it here as well, add --in ${/^[\w./@+-]+$/.test(here) ? here : JSON.stringify(here)} to the dna allow command`
}

/** Whether a value written on the command line (`dna allow <axis> <value>`) matches fact `d`. */
function matcherFor(axis, value, model) {
  switch (axis) {
    case 'color': { const k = colorKey(String(value)); return (d) => d.kind === 'color' && !d.family && d.hex != null && colorKey(String(d.hex)) === k }
    case 'type': return (d) => d.kind === 'fontSize' && d.px === value
    case 'radius': return (d) => d.kind === 'radius' && d.px === value
    case 'spacing': return (d) => d.kind === 'spacing' && d.px != null && Math.abs(d.px) === Math.abs(value)
    case 'font': { const k = fontKey(fontStack(String(value))?.items?.[0]?.name ?? value); return (d) => { if (d.kind !== 'fontFamily') return false; const f = familyOf(d, model); return f != null && fontKey(f) === k } }
    default: return () => false
  }
}

/**
 * The default scope of `dna allow` (the files of the findings), read as `dna check` reads them: its
 * model, readers and binding.
 *   - a use on a line a ds-lint-ignore covers (a rule of its axis, or every rule) is no use here:
 *     the ignore already settles it, and E6's rule is that an ignore never widens what is legal;
 *   - in a git repository, when a staged file uses the value, only the staged files that do; else,
 *     when a changed or untracked file does, only those; else every file that uses it (`basis`
 *     says which: 'staged' | 'changed' | 'all');
 *   - `outsideChange`: with basis 'all' in a git repository, the files chosen though no change
 *     touches them — `dna allow` names them on a line of their own.
 * → `{ files, basis, outsideChange, ignoredOnly, notRead, using }` (`using`: every file with a use not
 *   under an ignore, whatever the basis); files in project path order.
 */
export function filesUsingValue(ROOT, cfg, axis, value) {
  // the project's typescript, one parse cache and the read guard, as `dna check` runs
  return withParseCache(() => withProjectTypescript(ROOT, () => withReadGuard(ROOT, () => filesUsingValueIn(ROOT, cfg, axis, value))))
}
const IGNORE_NAMES = (kind) => [NEAR_MISS, UNUSUAL, RAW_VALUE, 'prefer-token-class', ...Object.keys(OLD_RULE_AXES).filter((r) => OLD_RULE_AXES[r].includes(kind))]
/** The project files git calls staged, and changed or untracked (project-relative, `/`); null outside git. */
function changedFiles(ROOT) {
  // inside a work tree, the project root or a folder below it (a project at repo/web/ too)
  const inside = gitTry(['rev-parse', '--is-inside-work-tree'], ROOT)
  if (!inside.ok || inside.out.trim() !== 'true') return null
  const list = (args) => { const r = gitTry(args, ROOT); return r.ok ? r.out.split('\0').filter(Boolean).map((f) => nfc(f)) : [] }
  const staged = new Set(list(['diff', '--cached', '--name-only', '-z', '--relative', '--no-renames']))
  const changed = new Set([...list(['diff', '--name-only', '-z', '--relative', '--no-renames']), ...list(['ls-files', '--others', '--exclude-standard', '-z'])])
  return { staged, changed }
}
async function filesUsingValueIn(ROOT, cfg, axis, value) {
  const model = await buildModel(cfg, ROOT) // config-load: not reported here — a config that does not load leaves its classes unread; `dna check` and `dna doctor` name it
  const holds = matcherFor(axis, value, model)
  // (a font usage is read only when the identity has a `fonts` block — `dna allow font` asks for one)
  const using = [], ignoredOnly = [], notRead = []
  for (const f of scanFiles(ROOT, cfg)) {
    if (model.tokenSourceFiles.has(f) && !/\.(css|scss|less|pcss)$/.test(f)) continue // all definitions, never usage
    const r = resolverFor(f, cfg)
    if (!r) continue
    let src
    try { src = readProjectText(path.join(ROOT, f)) } catch (e) { notRead.push({ file: f, why: e?.code ?? 'unreadable' }); continue }
    let items
    try { items = bindRead(cachedRead(r, f, src, readerOpts(model)), model) } catch { notRead.push({ file: f, why: 'parse-error' }); continue }
    const uses = items.filter((d) => d && holds(d))
    if (!uses.length) continue
    const rel = nfc(f.split(path.sep).join('/'))
    let bare = uses
    if (src.includes('ds-lint-ignore')) {
      const lines = src.split('\n')
      const { blocks } = parseBlocks(lines)
      bare = uses.filter((d) => d.line == null || !(matchIgnore(IGNORE_NAMES(d.kind), lines[d.line - 1] || '', lines[d.line - 2] || '') || matchBlock(IGNORE_NAMES(d.kind), d.line, blocks)))
    }
    if (bare.length) using.push(rel)
    else ignoredOnly.push(rel)
  }
  const git = changedFiles(ROOT)
  const staged = git ? using.filter((f) => git.staged.has(f)) : []
  const changed = git ? using.filter((f) => git.staged.has(f) || git.changed.has(f)) : []
  if (staged.length) return { files: staged, basis: 'staged', outsideChange: [], ignoredOnly, notRead, using }
  if (changed.length) return { files: changed, basis: 'changed', outsideChange: [], ignoredOnly, notRead, using }
  return { files: using, basis: 'all', outsideChange: git ? using : [], ignoredOnly, notRead, using }
}

/**
 * One `--in` argument (relative to the project root, or absolute inside it) → `{ path }` (canonical,
 * a folder with a trailing `/`) or `{ problem }`. It must stay inside the project, links included;
 * it may name a file not written yet (`{ path, missing: true }`).
 */
export function scopeArg(ROOT, raw) {
  const given = String(raw ?? '').trim()
  if (given === '') return { problem: 'an empty --in' }
  if (CONTROL.test(given)) return { problem: `--in ${JSON.stringify(given)} holds a control character` }
  if (given === EVERYWHERE) return { problem: '--in "*": to allow it in every file, use --everywhere' }
  const abs = path.resolve(ROOT, given)
  const rel = path.relative(path.resolve(ROOT), abs)
  if (rel === '') return { problem: `--in ${JSON.stringify(given)} is the whole project — use --everywhere to allow it in every file` }
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return { problem: `--in ${JSON.stringify(given)} is outside the project — a value is allowed in files of this project only` }
  // a file not written yet is fine (allowed before the code that uses it); a folder is one with a
  // trailing `/`, or one that exists. Links in the part that exists must stay inside the project.
  let st = null
  try { st = fs.statSync(abs) } catch { /* not there yet */ }
  if (!insideRoot(ROOT, abs)) return { problem: `--in ${JSON.stringify(given)} leads outside the project through a link` }
  const posix = rel.split(path.sep).join('/')
  const p = st?.isDirectory() || /[\\/]$/.test(given) ? `${posix}/` : posix
  const why = scopePathProblem(p)
  if (why) return { problem: `--in ${JSON.stringify(given)}: ${why}` }
  return { path: canonical(p), ...(st ? {} : { missing: true }) }
}
