/**
 * Issue #538 (M3, ADR-0006 §2) — learn: how often the project USES each value, and where.
 *
 *   readers ──► facts ──► learn ──► usage { (kind, prop, normalised value) → uses, files }
 *
 * Learned engine only. Each fact a reader read is counted under its key `(kind, prop, normalised
 * value)`: one more use, and its file added to the key's set of files. A fact that DEFINES a
 * variable (a preprocessor variable's definition, core/fact.mjs `DETAIL.definition`) is no usage
 * and is not counted. A file with at least one counted fact is a style-bearing file.
 *
 * The counts are usage, never declarations: what a system source declares (core/model.mjs
 * `declaredValues`) is kept apart, and a value is not declared because it is counted here.
 * They are persisted as structured JSON in `.dna/usage.json` (core/usage.mjs), never in the
 * identity, and the model loads them back as Maps (`usageFromJSON`).
 *
 * Small repos (ADR-0006 §2): below `K` style-bearing files or `U` uses there is no convention
 * tier — declared values only — and the report says so in one line (`smallRepoLine`).
 *
 * It knows no framework: a fact's kind, prop and value are what the reader made of the source
 * (test/generality-guard.test.mjs).
 */
import { DETAIL } from './fact.mjs'

/** The version of `.dna/usage.json`'s shape. A change of shape bumps it (ADR-0006 §7). */
export const USAGE_VERSION = 1

/** ADR-0006 §2: below `K` style-bearing files or `U` uses there is no convention tier.
 *  #541 — calibrated on the corpus in M3; the starting values held (the sweep is in ADR-0006).
 *  #539 — the defaults of `learn.smallRepoFiles` / `learn.smallRepoUses` (`readLearnConfig`). */
export const SMALL_REPO = Object.freeze({ K: 10, U: 50 })

/**
 * Issue #539 (ADR-0006 §2) — the `learn` key of ds-lint.config.json, read by the learned engine:
 *
 *   "learn": {
 *     "conventionMinUses": 3,   // N — a value not declared is a convention from this many uses …
 *     "conventionMinFiles": 2,  // M — … in at least this many files
 *     "smallRepoFiles": 10,     // K — below this many style-bearing files there is no convention tier
 *     "smallRepoUses": 50,      // U — … nor below this many uses
 *     "grid": 4,                // pins the spacing grid (px); absent: inferred (core/learn-tiers.mjs)
 *     "closed": true            // #721: the axes whose framework defaults are NOT declared values
 *   }
 *
 * Each key is optional. `readLearnConfig` → `{ N, M, K, U, grid, closed, problems }`: a value as
 * written when it is one this key takes, else the default — and then one sentence in `problems`
 * naming what was written and the default used (never silent). `grid` is `null` when not pinned.
 *
 * Issue #721 — `closed` (core/closed-axes.mjs reads it): a CLOSED axis is one where a framework's
 * own defaults (the default palette, type scale and spacing steps a system source reads for the
 * project) are not declared values: only the project's own tokens, what it adopted and its
 * conventions are legal there, and a finding on it is raised to at least the axis's level.
 *   true                                  every axis, at error
 *   false                                 no axis (and no old-engine rule closes one either)
 *   ["color", "fontSize"]                 those axes, at error; every other axis open
 *   { "color": "error", "spacing": "warn", "radius": false }   per axis; an axis not named is open
 * `closed` is `null` when the key is not written (core/closed-axes.mjs then derives the axes from
 * the old-engine rules the config turns on), else a frozen `Map` axis → level ('error' | 'warn');
 * `closedOpened` the axes it names as open (`false` / "off"). A value it cannot read is named in
 * `problems` and as `closedProblem` (core/closed-axes.mjs makes the headline ⚠), and the key is
 * then read as not written.
 */
export const LEARN_DEFAULTS = Object.freeze({ conventionMinUses: 3, conventionMinFiles: 2, smallRepoFiles: SMALL_REPO.K, smallRepoUses: SMALL_REPO.U })
const LEARN_KEYS = [...Object.keys(LEARN_DEFAULTS), 'grid', 'closed']
/** #721 — the axes `learn.closed` may name: the kinds a learned verdict judges a value on. */
export const CLOSABLE_AXES = Object.freeze(['color', 'fontSize', 'spacing', 'radius', 'fontFamily'])
const CLOSED_LEVELS = new Map([[true, 'error'], ['error', 'error'], ['warn', 'warn'], [false, null], ['off', null]])
/** The least each count may be: a convention needs at least one use in at least one file; the
 *  small-repo bounds may be 0 (never small). */
const LEARN_MIN = Object.freeze({ conventionMinUses: 1, conventionMinFiles: 1, smallRepoFiles: 0, smallRepoUses: 0 })
const learnCache = new WeakMap()

export function readLearnConfig(cfg) {
  if (cfg && typeof cfg === 'object' && learnCache.has(cfg)) return learnCache.get(cfg)
  const v = { ...LEARN_DEFAULTS }
  let grid = null
  let closed = null, closedOpened = null, closedProblem = null
  const problems = []
  const shown = (x) => JSON.stringify(x) ?? String(x)
  const l = cfg?.learn
  if (l !== undefined) {
    if (l === null || typeof l !== 'object' || Array.isArray(l)) {
      problems.push(`config "learn" is ${shown(l)}, not an object like ${JSON.stringify(LEARN_DEFAULTS)} — the defaults are used`)
    } else {
      for (const k of Object.keys(LEARN_DEFAULTS)) {
        if (!Object.hasOwn(l, k)) continue
        if (Number.isInteger(l[k]) && l[k] >= LEARN_MIN[k]) v[k] = l[k]
        else problems.push(`config "learn.${k}" is ${shown(l[k])}, not a whole number of ${LEARN_MIN[k]} or more — the default ${LEARN_DEFAULTS[k]} is used`)
      }
      if (Object.hasOwn(l, 'grid') && l.grid !== null) {
        if (typeof l.grid === 'number' && Number.isFinite(l.grid) && l.grid > 0) grid = l.grid
        else problems.push(`config "learn.grid" is ${shown(l.grid)}, not a number of px above 0 — the grid is inferred instead`)
      }
      if (Object.hasOwn(l, 'closed')) { const c = readClosed(l.closed, shown); if (c.problem) { problems.push(c.problem); closedProblem = c.problem } else { closed = c.closed; closedOpened = c.opened } }
      const unknown = Object.keys(l).filter((k) => !LEARN_KEYS.includes(k))
      if (unknown.length) problems.push(`config "learn" has ${unknown.length === 1 ? 'a key' : 'keys'} nothing reads: ${unknown.map((k) => JSON.stringify(k)).join(', ')} — the keys are ${LEARN_KEYS.join(', ')}`)
    }
  }
  const out = Object.freeze({ N: v.conventionMinUses, M: v.conventionMinFiles, K: v.smallRepoFiles, U: v.smallRepoUses, grid, closed, closedOpened, closedProblem, problems: Object.freeze(problems) })
  if (cfg && typeof cfg === 'object') learnCache.set(cfg, out)
  return out
}

/** #721 — `learn.closed` as written → `{ closed: Map axis → level }` or `{ problem }` (the whole key
 *  is then read as not written: one bad axis never half-closes a system). */
function readClosed(c, shown) {
  const axes = new Map()
  const opened = new Set() // #721 review — the axes the key names as open (false / "off"; `false` alone: every axis)
  const bad = (what) => ({ problem: `config "learn.closed" ${what} — it is read as not written; write true, false, a list of axes or { "<axis>": "error" | "warn" | false }, the axes being ${CLOSABLE_AXES.join(', ')}` })
  if (c === true || c === false) { for (const a of CLOSABLE_AXES) (c ? axes.set(a, 'error') : opened.add(a)); return { closed: Object.freeze(axes), opened } }
  if (Array.isArray(c)) {
    const wrong = c.filter((a) => !CLOSABLE_AXES.includes(a))
    if (wrong.length) return bad(`names ${wrong.map(shown).join(', ')}, not ${wrong.length === 1 ? 'an axis' : 'axes'}`)
    for (const a of c) axes.set(a, 'error')
    return { closed: Object.freeze(axes), opened }
  }
  if (c === null || typeof c !== 'object') return bad(`is ${shown(c)}`)
  const wrongAxes = Object.keys(c).filter((a) => !CLOSABLE_AXES.includes(a))
  if (wrongAxes.length) return bad(`names ${wrongAxes.map(shown).join(', ')}, not ${wrongAxes.length === 1 ? 'an axis' : 'axes'}`)
  const wrongLevels = Object.entries(c).filter(([, v]) => !CLOSED_LEVELS.has(v))
  if (wrongLevels.length) return bad(`sets ${wrongLevels.map(([a, v]) => `"${a}" to ${shown(v)}`).join(', ')}, not "error", "warn", true or false`)
  for (const [a, v] of Object.entries(c)) { if (CLOSED_LEVELS.get(v)) axes.set(a, CLOSED_LEVELS.get(v)); else opened.add(a) }
  return { closed: Object.freeze(axes), opened }
}

/** A fact's value, normalised: a number as its shortest decimal (`-0` is `0`) with its unit; a
 *  string trimmed, with runs of white space made one space. Colours arrive normalised from the
 *  reader. A font-family list (a fact whose value is a parsed stack, `{ items }`, core/fonts.mjs
 *  `fontStack`) is its entries joined by `, `: a family or generic name lower-cased (family
 *  names are case-insensitive), quoted when it holds a comma or a quote; a `var(--x)` as
 *  written; an entry the reader could not read as `?` (#538 review: without this every font
 *  usage was dropped, unsaid). */
export function normalisedValue(value, unit) {
  if (typeof value === 'number') return Number.isFinite(value) ? `${Object.is(value, -0) ? 0 : value}${unit ?? ''}` : null
  if (typeof value === 'string') { const v = value.trim().replace(/\s+/g, ' '); return v === '' ? null : `${v}${unit ?? ''}` }
  if (value && typeof value === 'object' && Array.isArray(value.items) && value.items.length) return value.items.map(stackEntry).join(', ')
  return null
}
const stackEntry = (it) => {
  if (it?.type === 'var' && typeof it.name === 'string') return `var(--${it.name.replace(/^--/, '')})`
  if ((it?.type === 'family' || it?.type === 'generic') && typeof it.name === 'string') {
    const n = it.name.trim().replace(/\s+/g, ' ').toLowerCase()
    return /[,"']/.test(n) ? JSON.stringify(n) : n
  }
  return '?'
}

const SEP = '\u0000'
/** The key a fact is counted under: `kind \0 prop \0 normalised value`, or null (no value to count). */
export function usageKey(kind, prop, value) {
  return kind == null || prop == null || value == null ? null : `${kind}${SEP}${prop}${SEP}${value}`
}

/** Whether a fact is a variable's definition (no usage). */
const isDefinition = (fact) => !!fact?.[DETAIL]?.definition

/** A counter fed one file at a time. `addFile(file, facts)` counts a file's facts under `file`
 *  (the caller's name for it, project-relative); `notRead(file, reason)` names a file the
 *  caller could not read, so the counts never look complete when they are not; `result()` is the
 *  usage (`{ version, styleBearingFiles, uses, entries: Map, notRead }`). */
export function createLearner() {
  const entries = new Map()
  const styleFiles = new Set()
  const notRead = []
  let uses = 0
  return {
    addFile(file, facts) {
      for (const f of facts ?? []) {
        if (isDefinition(f)) continue
        const value = normalisedValue(f.value, f.unit)
        const key = usageKey(f.kind, f.prop, value)
        if (key == null) continue
        let e = entries.get(key)
        if (!e) { e = { kind: f.kind, prop: f.prop, value, uses: 0, files: new Set() }; entries.set(key, e) }
        e.uses++
        e.files.add(file)
        styleFiles.add(file)
        uses++
      }
    },
    notRead(file, reason) { notRead.push({ file, reason }) },
    result() {
      return { version: USAGE_VERSION, styleBearingFiles: styleFiles.size, uses, entries, notRead: [...notRead].sort((a, b) => cmp(a.file, b.file)) }
    },
  }
}

/** `[[file, facts], …]` → the usage, in one call. */
export function learn(files) {
  const l = createLearner()
  for (const [file, facts] of files) l.addFile(file, facts)
  return l.result()
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** The usage as the JSON written to `.dna/usage.json`: entries sorted by kind, prop, value; each
 *  entry's files sorted. No time stamp, so the same tree writes the same bytes. */
export function usageToJSON(usage) {
  const list = [...usage.entries.values()]
    .sort((a, b) => cmp(a.kind, b.kind) || cmp(a.prop, b.prop) || cmp(a.value, b.value))
    .map((e) => ({ kind: e.kind, prop: e.prop, value: e.value, uses: e.uses, files: [...e.files].sort(cmp) }))
  return {
    version: USAGE_VERSION,
    styleBearingFiles: usage.styleBearingFiles,
    uses: usage.uses,
    ...(usage.notRead?.length ? { notRead: usage.notRead.map(({ file, reason }) => ({ file, reason })) } : {}),
    entries: list,
  }
}

/** The text of `.dna/usage.json` (two-space JSON, a final newline). */
export const usageText = (usage) => JSON.stringify(usageToJSON(usage), null, 2) + '\n'

const isCount = (n) => Number.isInteger(n) && n >= 0
const isName = (s) => typeof s === 'string' && s !== ''

/** Parsed `.dna/usage.json` → the usage with Maps (`entries`: key → `{ kind, prop, value, uses,
 *  files: Set }`), or `{ problem }`: a sentence naming what is wrong with it. Never a partial read:
 *  one malformed entry and the whole file is refused (it is rewritten by the next refresh). */
export function usageFromJSON(data) {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return { problem: 'it is not a JSON object' }
  if (data.version !== USAGE_VERSION) return { problem: `its "version" is ${JSON.stringify(data.version) ?? 'missing'}, and this dna reads version ${USAGE_VERSION}` }
  if (!isCount(data.styleBearingFiles) || !isCount(data.uses)) return { problem: '"styleBearingFiles" and "uses" must be whole numbers' }
  if (!Array.isArray(data.entries)) return { problem: '"entries" must be a list' }
  const entries = new Map()
  let sum = 0
  for (const [i, e] of data.entries.entries()) {
    const ok = e && typeof e === 'object' && isName(e.kind) && isName(e.prop) && isName(e.value) && isCount(e.uses) && e.uses > 0
      && Array.isArray(e.files) && e.files.length > 0 && e.files.every(isName)
    if (!ok) return { problem: `entry ${i + 1} is not { kind, prop, value, uses, files }` }
    const key = usageKey(e.kind, e.prop, e.value)
    if (entries.has(key)) return { problem: `entry ${i + 1} repeats ${e.kind} ${e.prop} ${e.value}` }
    entries.set(key, { kind: e.kind, prop: e.prop, value: e.value, uses: e.uses, files: new Set(e.files) })
    sum += e.uses
  }
  if (sum !== data.uses) return { problem: `"uses" is ${data.uses}, and its entries add up to ${sum}` }
  const notRead = Array.isArray(data.notRead) ? data.notRead.filter((n) => n && isName(n.file)).map((n) => ({ file: n.file, reason: String(n.reason ?? '') })) : []
  return { usage: { version: USAGE_VERSION, styleBearingFiles: data.styleBearingFiles, uses: data.uses, entries, notRead } }
}

/** Whether the usage is big enough for a convention tier (ADR-0006 §2): at least `K`
 *  style-bearing files and at least `U` uses. */
export function hasConventionTier(usage, limits = SMALL_REPO) {
  return usage.styleBearingFiles >= limits.K && usage.uses >= limits.U
}

/** The one report line for a small repo, or null when the usage has a convention tier. */
export function smallRepoLine(usage, limits = SMALL_REPO) {
  if (hasConventionTier(usage, limits)) return null
  const f = usage.styleBearingFiles, u = usage.uses
  return `small repo: ${f} style-bearing file${f === 1 ? '' : 's'}, ${u} use${u === 1 ? '' : 's'} (below ${limits.K} files or ${limits.U} uses) — no convention tier: only declared values are legal (learned engine)`
}
