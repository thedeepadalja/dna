/**
 * Issue #618 (ADR-0006 "Declared in this change") — learned engine, diff, hook and `--base` mode.
 *
 * A value made legal only by a declaration the change itself adds is not silently legal, and a
 * declaration the change removes does not loosen how the change's own values are judged. The
 * system sources read the working tree (ADR-0006 §1), so without this an agent could make any
 * drift legal by declaring it beside its use (`$spacing-x: 22px`, a TS theme key, a token-source
 * custom property, a Tailwind config or `@theme` entry, an identity entry), or escape a near miss
 * by deleting the declared step it was near (#617: deleting 1 of 3 steps made the axis sparse).
 *
 * How (`baseDeclarations`):
 *   1. which files the change touches: `git diff --name-status --no-renames <base commit>` (the
 *      working tree, which the head model reads, against the commit count-rose compares with) and
 *      the untracked files (`ls-files --others --exclude-standard`), both from the project root;
 *   2. which of them are declaration files: `.dna/identity.yaml`, a token source (by the head's
 *      list, or a `tokenSources` pattern for a file the change deleted), the Tailwind config, a
 *      `.scss`/`.less` file in scope (SCSS/Less variables), a JS/TS file in scope that may hold a
 *      theme object (core/ts-theme.mjs `mayHoldTheme`, at the head or the base);
 *   3. their text at the base, read from git blobs only (`baseBlobs` + `blobTexts`: one `ls-tree`,
 *      one `cat-file --batch`, the size caps of count-rose). Nothing new is read from the file
 *      system: a file the change does not touch is read as the head model read it;
 *   4. the base model: the model built again, inside `withSourceOverlay` (core/source-read.mjs), so the
 *      same sources and parsers read the base texts. The Tailwind config is never run at the base:
 *      unchanged, the head's result is given; changed, the head's result with the steps a static
 *      reading (core/ts-theme.mjs `readTsThemes`, nothing run) finds added taken out and the ones it
 *      finds removed put back; not readable statically, it is named as not compared;
 *   5. the declared values of both models (core/system-declared.mjs `declaredSystem`) compared by
 *      axis and value (`declaredKeys`): what the change declares that the base did not, and what the
 *      base declared that the change no longer does. With neither, nothing below runs.
 *
 * Judging (`combineVerdicts`): every fact is judged by the head's system (as before) and by the
 * base's, with the same recorded usage (`.dna/usage.json`):
 *   - a finding at the base and legal at the head, the axis having gained a declaration: the base's
 *     finding, held at warn and named "declared in this change at <file:line>" (`IN_CHANGE`);
 *   - legal at the head because the axis only LOST declarations (a sparse axis, a convention a
 *     removed step no longer outranks): the base's finding, at its own severity (`AGAINST_BASE`);
 *   - a finding at both, the base's more severe: the base's (`AGAINST_BASE`), else the head's;
 *   - legal at the base: the head's verdict, unchanged (a value already legal another way — a base
 *     declaration, a convention, a framework default — never warns).
 * An audit is not judged this way: it has no base, and judges the repository as a whole, where
 * every declaration is part of the system.
 */
import path from 'node:path'
import { gitTry, DIFF_FLAGS } from './git.mjs'
import { baseBlobs, blobTexts } from './count-rose.mjs'
import { withSourceOverlay } from './source-read.mjs'
import { projectWideIdentity } from './allow-scope.mjs' // #692 — the base identity without its scoped allows, as the head's
import { sourceResultsOf, expandTokenSources, globMatches, nfc, buildModel, themeConfigSkips } from './model.mjs'
import { STYLESHEET_RE } from './style-syntax.mjs'
import { DTCG_FILE_RE } from './dtcg.mjs'
import { TOKEN_CONFIG_RE, TAILWIND_CONFIG } from './source-tailwind-config.mjs'
import { parseIdentityText } from './identity.mjs'
import { mayHoldTheme, readTsThemes } from './ts-theme.mjs'
import { activeTypescript, scriptKindOf } from './ts-capability.mjs'
import { declaredSystem } from './system-declared.mjs'
import { colorKey } from './token-lookup.mjs'
import { fontKey } from './fonts.mjs'
import { NEAR_MISS, UNUSUAL, KEEP_COMMAND } from './judge.mjs'
import { SHOWN_VALUE } from './rules.mjs'
import { BOUND } from './fact.mjs'
import { showToken } from './class-names.mjs'
import { shownName } from './moved-in.mjs'
import { readProjectText } from './safe-read.mjs'

/** Where the identity is (core/identity.mjs `readIdentity`). */
export const IDENTITY_FILE = '.dna/identity.yaml'
const JSTS_RE = /\.[cm]?[jt]sx?$/
const STYLE_VAR_RE = /\.(?:scss|less)$/i
/** On a finding: the declarations of this change it is legal only through (`{ at: [{file, line?}], values }`). */
export const IN_CHANGE = Symbol('declaredInChange')
/** On a finding: judged against the base's declared axis (`{ removed: [{ value, at }] }`). */
export const AGAINST_BASE = Symbol('judgedAgainstBase')
const AXES = ['spacing', 'fontSize', 'radius', 'color', 'fontFamily']
const AXIS_WORDS = { spacing: 'spacing', fontSize: 'font size', radius: 'radius', color: 'colour', fontFamily: 'font' }

/** The files the change touches, project-relative: `{ files: Map<file, 'M'|'A'|'D'|'T'> }` or `{ problem }`. */
export function changedFiles(ROOT, rev) {
  const files = new Map()
  const d = gitTry(['diff', '--name-status', '-z', '--no-renames', '--relative', ...DIFF_FLAGS, rev, '--'], ROOT)
  if (!d.ok) return { problem: d.message }
  const parts = d.out.split('\0')
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i].charAt(0), file = parts[i + 1]
    if (!file) continue
    files.set(file, status === 'A' || status === 'D' || status === 'T' ? status : 'M')
  }
  const u = gitTry(['ls-files', '-z', '--others', '--exclude-standard'], ROOT)
  if (!u.ok) return { problem: u.message }
  // an untracked identity is this checkout's own (`dna start` writes it; a project that keeps `.dna`
  // out of git): it is not part of any change, so it is read as the head reads it at both ends
  for (const f of u.out.split('\0')) if (f && !files.has(f) && f !== IDENTITY_FILE) files.set(f, 'A')
  return { files }
}

/** The declared values of a `declaredSystem`, by axis: `{ <axis>: Map<key, { label, at: [{file, line?}] }> }`
 *  (a length by px, spacing by its magnitude; a colour by `colorKey`; a font by its family's
 *  `fontKey`). A step the framework only permits declares nothing (#598), so it is not here. */
export function declaredKeys(D) {
  const out = Object.fromEntries(AXES.map((a) => [a, new Map()]))
  const put = (axis, key, label, at) => {
    if (key == null) return
    const m = out[axis]
    if (!m.has(key)) m.set(key, { label, at: [] })
    if (at) m.get(key).at.push(at)
  }
  for (const axis of ['spacing', 'fontSize', 'radius']) {
    for (const e of D[axis] ?? []) {
      if (e.permitted || typeof e.px !== 'number') continue
      const px = axis === 'spacing' ? Math.abs(e.px) : e.px
      put(axis, px, `${px}px`, e.at)
    }
  }
  for (const e of D.color?.values ?? []) { const k = colorKey(e.value); put('color', k, String(e.value), e.at) }
  for (const [k] of D.fontFamily ?? []) { put('fontFamily', k, k); for (const at of D.fontFamilyAt?.get(k) ?? []) out.fontFamily.get(k).at.push(at) }
  return out
}

/** `a` less `b`, by axis and key (the entries of `a`). */
function minus(a, b) {
  const out = Object.fromEntries(AXES.map((x) => [x, new Map()]))
  for (const x of AXES) for (const [k, v] of a[x]) if (!b[x].has(k)) out[x].set(k, v)
  return out
}
const countOf = (byAxis) => AXES.reduce((n, x) => n + byAxis[x].size, 0)

/** A fact's axis and key, as `declaredKeys` keys a declared value, or null. */
export function factAxisKey(d) {
  switch (d?.kind) {
    case 'spacing': return typeof d.px === 'number' ? ['spacing', Math.abs(d.px)] : null
    case 'fontSize': return typeof d.px === 'number' ? ['fontSize', d.px] : null
    case 'radius': return typeof d.px === 'number' ? ['radius', d.px] : null
    case 'color': return d.hex ? ['color', colorKey(d.hex)] : null
    case 'fontFamily': { const p = d[BOUND]?.primaryFamily; return p?.family != null ? ['fontFamily', fontKey(p.family)] : null }
    default: return null
  }
}

/** A place, escaped (control and format characters by code point). */
export const showAt = (at) => `${shownName(at.file)}${Number.isInteger(at.line) ? `:${at.line}` : ''}`
const SHOWN = 3
const listed = (items, n = SHOWN) => `${items.slice(0, n).join(', ')}${items.length > n ? `, … and ${items.length - n} more` : ''}`
const placesOf = (entries) => { const seen = new Set(), out = []; for (const e of entries) for (const at of e.at) { const k = showAt(at); if (!seen.has(k)) { seen.add(k); out.push(at) } } return out }

/**
 * #618 — the verdicts of one fact, head and base together. `head`/`base`: judge's findings of the
 * fact in the head's and the base's system; `change`: `{ added, removed }` (`declaredKeys` by axis);
 * `sev(rule)`: the run's severity. Returns the findings to report (the head's when the base adds
 * nothing); a finding taken from the base carries `IN_CHANGE` (held at warn by the caller) or
 * `AGAINST_BASE`, and says so on its printed line.
 */
const VERDICT = new Set([NEAR_MISS, UNUSUAL])
const RANK = { off: 0, warn: 1, error: 2 }
export function combineVerdicts(head, base, d, change, sev) {
  const bv = base.find((v) => VERDICT.has(v.rule))
  if (!bv) return head
  const hv = head.find((v) => VERDICT.has(v.rule))
  const k = factAxisKey(d)
  const added = k ? change.added[k[0]] : null
  const removed = k ? change.removed[k[0]] : null
  if (hv) {
    if ((RANK[sev(bv.rule)] ?? 0) <= (RANK[sev(hv.rule)] ?? 0)) return head
    return head.map((v) => (v === hv ? againstBase(bv, k, removed) : v))
  }
  const exact = k ? added?.get(k[1]) : null
  // the declaration itself (a theme's exported table judged as usage, #570): a value is not a use of its own declaration
  if (exact && typeof d.file === 'string' && exact.at.some((at) => at.file === d.file && at.line === d.line)) return head
  // legal at the head only because the axis lost declarations: judged as the base judged it
  if (!exact && !added?.size && removed?.size) return base.map((v) => (v === bv ? againstBase(bv, k, removed) : v))
  const viaUnseen = !!(exact && change.unseenKeys?.has(`${k[0]}\0${k[1]}`))
  return [...head, inChange(bv, k, exact ? [exact] : [...(added?.values() ?? [])], viaUnseen, change.againstHead === true)]
}

function inChange(bv, k, entries, viaUnseen = false, againstHead = false) {
  const places = placesOf(entries)
  const where = places.length ? `at ${listed(places.map(showAt))}` : 'by a declaration this change adds or edits'
  const what = entries.length === 1 && k ? `${AXIS_WORDS[k[0]]} ${showToken(entries[0].label)} ` : ''
  // #618 review — a Tailwind config step dna sees only by running the config (an import, a computed
  // value): its base is never run, so whether this change added it is not known
  // #720 — declared only by the identity (a `dna allow` not committed yet): the line's "to keep it:
  // dna allow …" is already done, so it says why the value is still a finding instead
  const inIdentity = !viaUnseen && places.length > 0 && places.every((at) => at.file === IDENTITY_FILE)
  const note = viaUnseen
    ? `${what}declared by ${listed(places.map(showAt))} only through code dna runs but does not read (an import or a computed value), so it is not known at the base: confirm it belongs to the system — a warning, not an error`
    : inIdentity
      ? againstHead
        ? `${what}already allowed ${where}, but the allow is recorded, not committed yet: commit .dna/identity.yaml — a warning, not an error, until then`
        : `${what}already allowed ${where}, but the allow is not in the base yet — a warning, not an error, until it is`
      : `${what}declared in this change ${where}: confirm it belongs to the system — a warning, not an error, until the declaration is in the base`
  const keep = inIdentity && typeof bv[KEEP_COMMAND] === 'string' ? `; to keep it: ${bv[KEEP_COMMAND]}` : null
  const shown = String(bv[SHOWN_VALUE] ?? bv.value)
  return { ...bv, [IN_CHANGE]: { at: places, values: entries.map((e) => e.label), ...(viaUnseen ? { notKnownAtBase: true } : {}) }, [SHOWN_VALUE]: `${keep ? shown.replace(keep, '') : shown} (${note})` }
}

function againstBase(bv, k, removed) {
  // the removed step the base's near miss names, when it names one; else every removed value of the axis
  const all = [...(removed?.values() ?? [])]
  const meant = typeof bv.nearMatch === 'string' ? all.filter((e) => bv.nearMatch.startsWith(`did you mean ${e.label}?`)) : []
  const gone = meant.length ? meant : all
  const shown = gone.map((e) => `${showToken(e.label)}${e.at.length ? ` (${showAt(e.at[0])})` : ''}`)
  const note = `judged against the base's declared ${k ? AXIS_WORDS[k[0]] : 'values'}${gone.length ? `: this change removes ${listed(shown)}` : ''}`
  return { ...bv, [AGAINST_BASE]: { removed: gone.map((e) => ({ value: e.label, ...(e.at[0] ? { at: e.at[0] } : {}) })) }, [SHOWN_VALUE]: `${bv[SHOWN_VALUE] ?? bv.value} (${note})` }
}

/** #618 — the Tailwind config's spacing and font-size steps read statically from `src` (nothing
 *  run): `{ steps: Map<kind\0name, px> }`, or `{ problem }`. */
function staticConfigSteps(ts, file, src) {
  let sf
  try { sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, scriptKindOf(file)) } catch (e) { return { problem: `it does not parse (${e.message})` } }
  if (Array.isArray(sf.parseDiagnostics) && sf.parseDiagnostics.length) return { problem: 'it does not parse' }
  let r
  try { r = readTsThemes(ts, sf, file) } catch (e) { return { problem: `dna could not read it (${e.message})` } }
  if (!r.themes.length) return { problem: 'dna finds no theme in it it can read without running it' }
  const steps = new Map()
  for (const t of r.themes) for (const d of t.declared) if ((d.kind === 'spacing' || d.kind === 'fontSize') && typeof d.px === 'number') steps.set(`${d.kind}\0${d.name}`, d.px)
  return { steps }
}

/** #618 review — the steps the head's Tailwind config declares when it runs that a static reading of
 *  its text does not see (`hSteps`: `staticConfigSteps(…).steps`, or null when the text cannot be read
 *  statically): an imported module, a preset's own step the config spreads, a computed value. dna
 *  never runs the base's config, so they are not known at the base: `[{ kind, name, px }]`. */
function unseenSteps(head, hSteps) {
  return head.declared.filter((d) => d.source === undefined && (d.kind === 'spacing' || d.kind === 'fontSize') && typeof d.px === 'number' && hSteps?.get(`${d.kind}\0${d.name}`) !== d.px).map((d) => ({ kind: d.kind, name: d.name, px: d.px }))
}

/** The base's Tailwind config result, as far as it can be known without running it: the head's,
 *  without the steps the static reading does not see (`unseen`, stricter-wins: a use legal only
 *  through one of them is held at warn), and, when the change edits the config (`baseSrc`), without
 *  the steps a static reading finds added and with the ones it finds removed. */
function baseTailwindResult(head, file, hSteps, unseen, baseSrc) {
  let add = [], gone = [], problem = null
  if (baseSrc != null && hSteps) {
    const { ts } = activeTypescript()
    const b = ts ? staticConfigSteps(ts, file, baseSrc) : { problem: 'no typescript to read it with' }
    if (b.problem) problem = `at the base ${b.problem}: the steps it declares are not compared with the base (dna does not run its base version)`
    else {
      const changed = (x, y) => [...x].filter(([k, px]) => y.get(k) !== px)
      add = changed(hSteps, b.steps); gone = changed(b.steps, hSteps)
    }
  }
  const out = new Set([...add.map(([k]) => k), ...unseen.map((u) => `${u.kind}\0${u.name}`)])
  if (!out.size && !gone.length) return { result: head, problem }
  const declared = head.declared.filter((d) => d.source !== undefined || !out.has(`${d.kind}\0${d.name}`))
  for (const [k, px] of gone) { const [kind, name] = k.split('\0'); declared.push({ kind, name, px, file: head.outcome?.file ?? file }) }
  return { result: { ...head, declared }, problem }
}

/**
 * #618 — the base's declarations, and the model judged by them. `ctx`: `{ ROOT, cfg, model, rev,
 * prepare(cfg, model), inScope(file) }` (`rev`: the commit count-rose compares with).
 * → `{ files: [], … }` when the change touches no declaration file, or
 *   `{ files, added, removed, addedCount, removedCount, notCompared: [{file, reason}], baseModel, baseCfg }`,
 *   or `{ problem }` (git could not list the change: nothing is compared, and the line says so).
 */
export async function baseDeclarations({ ROOT, cfg, model, rev, prepare, inScope }) {
  const ch = changedFiles(ROOT, rev)
  if (ch.problem) return { problem: ch.problem }
  const tokenAbs = expandTokenSources(cfg.tokenSources || [], ROOT)
  const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join('/')
  const tokenRel = new Set(tokenAbs.files.map(rel))
  const configRel = new Set(tokenAbs.configs.map(rel))
  const patterns = (cfg.tokenSources || []).filter((p) => typeof p === 'string')
  const isTokenSource = (f) => tokenRel.has(f) || patterns.some((p) => { try { return globMatches(p, f) } catch { return false } })
  // which changed files are declaration files, and of which kind
  const cands = new Map() // file → { status, kind }
  for (const [f, status] of ch.files) {
    if (f.split('/').includes('node_modules')) continue
    let kind = null
    if (f === IDENTITY_FILE) kind = 'identity'
    else if (TOKEN_CONFIG_RE.test(f) && (configRel.has(f) || isTokenSource(f))) kind = 'tailwind-config'
    else if (isTokenSource(f) && (STYLESHEET_RE.test(f) || DTCG_FILE_RE.test(f) || JSTS_RE.test(f))) kind = 'token'
    else if (inScope(f) && (STYLE_VAR_RE.test(f) || (JSTS_RE.test(f) && !TOKEN_CONFIG_RE.test(f)))) kind = 'scan'
    if (kind) cands.set(f, { status, kind })
  }
  // #618 review — the head's Tailwind config: the steps it declares that a static reading of its text
  // does not see are not known at the base (an imported module, a computed value): taken out there
  const headSources = sourceResultsOf(model)
  const headTw = headSources?.get(TAILWIND_CONFIG.id) ?? null
  const twFile = headTw?.outcome?.loaded ? headTw.outcome.file : null
  let hSteps = null, unseen = []
  if (twFile) {
    const { ts } = activeTypescript()
    let src = null
    try { src = readProjectText(path.join(ROOT, twFile)) } catch { src = null } // the file the head ran
    const h = ts && src != null ? staticConfigSteps(ts, twFile, src) : { problem: 'not read' }
    hSteps = h.steps ?? null
    unseen = unseenSteps(headTw, hSteps)
  }
  if (!cands.size && !unseen.length) return { files: [] }
  // their base text: git blobs only (the caps of count-rose)
  const atBase = [...cands].filter(([, c]) => c.status !== 'A').map(([f]) => f)
  const baseText = new Map() // file → text
  const notCompared = []
  // removals are judged by value: a declaration file moved to a path dna reads declares the same values
  // there (nothing removed); one moved out of what dna reads has left the system (review round 2)
  if (atBase.length) {
    const bl = baseBlobs(ROOT, rev, atBase)
    if (bl.problem) return { problem: bl.problem }
    const texts = blobTexts(ROOT, [...bl.blobs.values()])
    for (const f of atBase) {
      const b = bl.blobs.get(f)
      if (!b) { cands.get(f).status = 'A'; continue } // not at the base after all
      const t = texts.get(b.sha)
      if (!t || t.problem) { notCompared.push({ file: f, reason: t?.problem ?? 'git cat-file gave no text' }); cands.delete(f); continue }
      baseText.set(f, t.src)
    }
  }
  // a JS/TS file in scope is a declaration file only if it may hold a theme, at the head or the base
  for (const [f, c] of [...cands]) {
    if (c.kind !== 'scan' || !JSTS_RE.test(f)) continue
    let head = ''
    if (c.status !== 'D') { try { head = readProjectText(path.join(ROOT, f)) } catch { head = '' } }
    if (!mayHoldTheme(f, head) && !(baseText.has(f) && mayHoldTheme(f, baseText.get(f)))) { cands.delete(f); baseText.delete(f) }
  }
  if (!cands.size && !notCompared.length && !unseen.length) return { files: [] }
  // the base's Tailwind config result: never run again
  const preloaded = new Map()
  preloaded.set(TAILWIND_CONFIG.id, headTw)
  const twCand = twFile ? cands.get(twFile) : null
  for (const [f, c] of cands) {
    if (c.kind !== 'tailwind-config') continue
    if (c.status === 'A' && headTw?.outcome?.file === f) preloaded.set(TAILWIND_CONFIG.id, null)
    if (c.status === 'D') notCompared.push({ file: f, reason: 'a Tailwind config this change deletes: dna does not run its base version' })
  }
  if (twFile && !(twCand?.status === 'A')) {
    const b = baseTailwindResult(headTw, twFile, hSteps, unseen, twCand && baseText.has(twFile) ? baseText.get(twFile) : null)
    if (b.problem) notCompared.push({ file: twFile, reason: b.problem })
    preloaded.set(TAILWIND_CONFIG.id, b.result)
  }
  // the identity at the base; the rules' derived options are made again from it and the base model
  // (`prepare`), so the head's config object is never changed
  let identity = cfg.identity
  const idc = cands.get(IDENTITY_FILE)
  if (idc) {
    identity = null
    if (idc.status !== 'A') { try { identity = projectWideIdentity(parseIdentityText(baseText.get(IDENTITY_FILE))) /* #692: as the head's is read */ } catch (e) { notCompared.push({ file: IDENTITY_FILE, reason: `it does not parse at the base (${e.message})` }); identity = cfg.identity } }
  }
  const baseCfg = { ...cfg, identity }
  // the base model: the head's sources, the changed declaration files read as the base had them
  const added = new Set([...cands].filter(([, c]) => c.status === 'A').map(([f]) => nfc(f)))
  const deleted = [...cands].filter(([, c]) => c.status === 'D' && c.kind !== 'identity')
  const overlay = {
    read(abs) {
      const f = nfc(rel(abs))
      if (baseText.has(f) && cands.has(f)) return baseText.get(f)
      if (added.has(f)) throw Object.assign(new Error('not in the base'), { code: 'ENOENT' })
      return readProjectText(abs)
    },
    files(kind, list) {
      if (kind === 'tokens') {
        const kept = list.filter((abs) => !added.has(nfc(rel(abs))))
        const have = new Set(kept.map((abs) => nfc(rel(abs))))
        for (const [f, c] of deleted) if ((c.kind === 'token' || c.kind === 'tailwind-config') && !have.has(f)) kept.push(path.join(ROOT, f))
        return kept
      }
      const kept = list.filter((f) => !added.has(nfc(f)))
      const have = new Set(kept.map(nfc))
      for (const [f, c] of deleted) if ((c.kind === 'scan' || inScope(f)) && !have.has(f)) kept.push(f)
      return kept
    },
    preloaded,
  }
  const baseModel = await withSourceOverlay(overlay, async () => {
    const built = await buildModel(baseCfg, ROOT)
    // the base's theme configs: the head's result is given (never run again), so what it did not read
    // is the head's and `dna check` already names it; anything else the base did not read is named here
    const headSkips = new Set(themeConfigSkips(model).map((x) => `${x.file}\0${x.reason}\0${x.section ?? ''}`))
    for (const x of themeConfigSkips(built)) if (!headSkips.has(`${x.file}\0${x.reason}\0${x.section ?? ''}`)) notCompared.push({ file: x.file, reason: `at the base: ${x.reason}${x.detail ? ` (${x.detail})` : ''}` })
    return built
  })
  prepare(baseCfg, baseModel)
  const H = declaredKeys(declaredSystem(model, cfg)), B = declaredKeys(declaredSystem(baseModel, baseCfg))
  const plus = minus(H, B), gone = minus(B, H)
  // the steps only the unseen Tailwind steps declare (named apart: not necessarily this change's)
  const unseenKeys = new Set(unseen.map((u) => `${u.kind}\0${u.px}`).filter((k) => { const [kind, px] = k.split('\0'); return plus[kind]?.has(Number(px)) }))
  return {
    files: [...cands.keys()],
    unseen: unseen.map((u) => ({ ...u, file: twFile })),
    unseenKeys,
    added: plus,
    removed: gone,
    addedCount: countOf(plus),
    removedCount: countOf(gone),
    notCompared,
    baseModel,
    baseCfg,
  }
}

/** The values of one side (`added` or `removed`) as data: `[{ axis, value, at: [{file, line?}] }]`. */
export function keysAsData(byAxis) {
  const out = []
  for (const x of AXES) for (const [, v] of byAxis[x]) out.push({ axis: x, value: v.label, at: v.at })
  return out
}

/** The ℹ line of a run whose change adds or removes declared values (`d`: `baseDeclarations`' result,
 *  `held`: findings held at warn, `strict`: findings judged against the base). */
/** #618 review — `added` without the values only the unseen Tailwind steps declare (`unseenKeys`). */
export function changeAdded(d) {
  const out = Object.fromEntries(AXES.map((x) => [x, new Map()]))
  for (const x of AXES) for (const [k, v] of d.added?.[x] ?? []) if (!d.unseenKeys?.has(`${x}\0${k}`)) out[x].set(k, v)
  return out
}
/** Whether a run says anything about this change's declarations (`heldUnseen`: findings held only
 *  through unseen Tailwind steps): a project whose config imports its steps gets no line on a change
 *  where no use depends on one. */
export function declarationsToReport(d, { heldUnseen = 0 } = {}) {
  return !!d && !d.problem && (countOf(changeAdded(d)) > 0 || d.removedCount > 0 || d.notCompared?.length > 0 || heldUnseen > 0)
}

export function declaredInChangeLine(d, { held = 0, strict = 0, heldUnseen = 0 } = {}) {
  const show = (byAxis, where) => listed(keysAsData(byAxis).map((v) => `${AXIS_WORDS[v.axis]} ${showToken(v.value)}${v.at.length ? ` ${where(showAt(v.at[0]))}` : ''}`), 5)
  const parts = []
  const own = changeAdded(d), ownCount = countOf(own)
  if (ownCount) parts.push(`${ownCount} value(s) declared that the base did not declare (${show(own, (a) => `at ${a}`)})`)
  if (heldUnseen && d.unseen?.length) parts.push(`${d.unseen.length} Tailwind config step(s) of ${shownName(d.unseen[0].file)} dna sees only by running it (${listed(d.unseen.map((u) => `${u.kind === 'fontSize' ? 'font size' : 'spacing'} ${showToken(u.name)} ${u.px}px`), 5)}: an import or a computed value), not known at the base, so a use legal only through one warns (${heldUnseen} here)`)
  if (d.removedCount) parts.push(`${d.removedCount} value(s) the base declared and this change no longer does (${show(d.removed, (a) => `was at ${a}`)})`)
  const judged = parts.length ? ` — a new use legal only through an added declaration is a warning (${held} here), and the change's values are judged against the base's declared values as well (${strict} judged against the base)` : ''
  const nc = d.notCompared?.length ? `${parts.length ? '; ' : ''}${d.notCompared.length} declaration file(s) not compared with the base: ${listed(d.notCompared.map((n) => `${shownName(n.file)} (${shownName(n.reason)})`), 5)}` : ''
  return `declared in this change (#618): ${parts.join('; ')}${judged}${nc}`
}
