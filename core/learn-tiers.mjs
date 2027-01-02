/**
 * Issue #539 (M3, ADR-0006 §2) — the learned system: every value the project uses, in one of three
 * tiers, and the spacing grid.
 *
 *   declared    the value is one the system declares: a system source (with the framework's
 *               defaults, #537), an entry adopted with `dna allow`, or a hand entry. Legal.
 *   convention  not declared, but used at least N times in at least M files, and not a near-miss
 *               of a declared value. Legal.
 *   suspect     everything else used. Not legal; never baked in.
 *
 *   - Declared outranks usage: a value within the near-miss distance of a declared value (ΔE2000
 *     `nearMatch.colorDeltaE` for a colour, `nearMatch.lengthPx` for a length — 2 and 2px by
 *     default, core/near-match.mjs) is never a convention, however often it is used. It is a
 *     suspect that names the declared value it probably meant.
 *   - #598 — except a PERMITTED length: a step the system's scale allows without naming it
 *     (`permitted` in `declared`). It is not declared, but used at least N times in at least M
 *     files it is a convention even within the near-miss distance of a declared value: the scale
 *     offers it, and the project chose it. Used less, it is a suspect like any other value.
 *   - Small repos: below K style-bearing files or U uses (or with no usage counts at all) there is
 *     no convention tier: declared values only, and the report says so.
 *   - Grid: inferred from the spacing values in use that are declared or convention, weighted by
 *     their uses — the largest step (2px to 64px) that at least `GRID_SHARE` of the uses are multiples
 *     of: the mode of the steps, not their greatest common divisor, so a few off-grid uses do not
 *     shrink the grid to fit them (that would bake the drift in). It needs two values at least. With no usage counts, from the
 *     spacing values the project itself declares (not the framework's defaults). `learn.grid`
 *     pins it. The report names the grid and how it was found.
 *
 * A value is grouped on its axis, whatever property it is used under: a kind and the value read
 * as the axis reads it (a length as px — spacing by magnitude —, a colour by `colorKey`, a font
 * list by its primary family). Its uses are summed, its files joined.
 *
 * It computes; it judges nothing. The verdict function (core/judge.mjs, #540) reads the tiers through
 * `verdictOf`. It knows no
 * framework: `declared` is plain data (core/system-declared.mjs builds it from the model), and the
 * thresholds come from the config (core/learn.mjs `readLearnConfig`).
 */
import { deltaE2000, colourLab } from './near-match.mjs'
import { colorKey, translucentParts } from './token-lookup.mjs'
import { toPx } from './style-syntax.mjs'
import { fontKey, GENERIC_FAMILIES } from './fonts.mjs'
import { wholeVarRefName } from './custom-props.mjs'
import { hasConventionTier, smallRepoLine } from './learn.mjs'

export const TIERS = Object.freeze(['declared', 'convention', 'suspect'])
/** The share of the uses a step must hold to be inferred as the grid. #541 — calibrated on the
 *  corpus (ADR-0006): 80% gave one repo a grid that made a real drift legal; 95% turned five 4px
 *  grids into 2px ones. A 4px floor instead of 2px left six Tailwind repos with no grid at all. */
export const GRID_SHARE = 0.9
/** The largest step tried as a grid. */
const GRID_MAX = 64
/** How many near-miss values the report names before it counts the rest. */
export const NEAR_MISS_SHOWN = 5
/**
 * Issue #643 (ADR-0006 §2, founder-approved 2026-12-02) — a near miss with a declared value within
 * the near-miss distance (#702: the declared value need not be the closest target; a near miss with
 * only a convention in range is not held) that the RECORDED usage (`.dna/usage.json`, never this run's own counts) shows at least `uses` times in at
 * least `files` distinct files is a house value, not confident drift: core/judge.mjs marks it and
 * core/block-policy.mjs holds it at warn. It stays a suspect (never legal, never a target).
 * Set once from blind grade #2 (28 unseen repos, dna's own counts): every real-drift block was used
 * at most 6 times in at most 2 files; 17 of the 30 false blocks were used 7 times or more in 3 files
 * or more. See ADR-0006 "Frequent near misses (#643)".
 */
export const FREQUENT_NEAR_MISS = Object.freeze({ uses: 7, files: 3 })

const LENGTH_KINDS = new Set(['spacing', 'fontSize', 'radius'])
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const round6 = (n) => Number(n.toFixed(6))
const pxText = (n) => `${n}px`

/** A colour-looking value (a hex, or a colour function) rather than a name. */
const isColourText = (v) => /^#|\(/.test(v)

/** The entries of a font list as `normalisedValue` writes it (core/learn.mjs): `a, "b, c", var(--x), ?`. */
function stackEntries(v) {
  const out = []
  let i = 0
  while (i < v.length) {
    if (v[i] === '"') {
      let j = i + 1
      while (j < v.length && v[j] !== '"') j += v[j] === '\\' ? 2 : 1
      try { out.push(JSON.parse(v.slice(i, j + 1))) } catch { out.push('?') }
      i = j + 1
    } else {
      const j = v.indexOf(', ', i)
      out.push(v.slice(i, j < 0 ? v.length : j))
      i = j < 0 ? v.length : j
    }
    if (v.startsWith(', ', i)) i += 2
  }
  return out
}

/** A used font list's primary entry: `{ family }` (its `fontKey`), `{ variable }` (a `var(--x)`
 *  first), `{ unread: true }` (`?` first), or `{}` (generic names only). */
export function primaryOfStack(v) {
  for (const e of stackEntries(v)) {
    const t = fontKey(e)
    if (GENERIC_FAMILIES.has(t)) continue
    const v = wholeVarRefName(t) // the one custom-property name rule (core/custom-props.mjs)
    if (v != null) return { variable: v }
    if (t === '?') return { unread: true }
    return { family: t }
  }
  return {}
}

/** How a value is read on its axis: `{ canonical, px?, family?, variable? }`. */
function readValue(kind, value) {
  if (LENGTH_KINDS.has(kind)) {
    const px = toPx(value)
    if (px == null) return { canonical: value }
    const at = kind === 'spacing' ? Math.abs(px) : px
    return { canonical: pxText(at), px: at }
  }
  if (kind === 'color') return { canonical: isColourText(value) ? colorKey(value) : value }
  if (kind === 'fontFamily') {
    const p = primaryOfStack(value)
    if (p.family != null) return { canonical: p.family, family: p.family }
    if (p.variable != null) return { canonical: `var(--${p.variable})`, variable: p.variable }
    return { canonical: value, generic: !p.unread }
  }
  return { canonical: value }
}

/**
 * The lookups of a declared system: `{ declaredBy(kind, read, value) → origin | null,
 * near(kind, read, value, near) → { value, distance } | null }`. `declared` is
 * core/system-declared.mjs's plain data:
 *   { names: Map<name, origin>, color: { names: Map, values: [{ value, origin }] },
 *     spacing | fontSize | radius: [{ px?, value?, origin, guessed?, exception?, permitted?, sparse?, theme? }],
 *     fontFamily: Map<fontKey, origin>, sparse?: { <axis>: [px] } }
 *   (colour values `{ value, origin, theme? }`; `theme`: the TS/JS theme file that declares it, #588)
 *   (`guessed`: on the axis by a guess; `exception`: a step adopted off the grid — either declares
 *   its value, and is no near-miss target and no grid step; #598 `permitted`: a step the scale
 *   allows without naming it — it declares nothing, is no near-miss target and no grid step, and
 *   only lets usage make it a convention near a declared value, `permitted(kind, read)`; #617
 *   `sparse`: a step of an axis the project declares with fewer than 3 steps — it declares its
 *   value, and is no near-miss target; `declared.sparse` names those axes and their steps)
 */
function lookups(declared) {
  const px = {}
  const text = {}
  const targets = {} // the px a used length can be a near miss of: not `guessed`, not an `exception`, not zero
  const pxThemes = {} // #588 — px → the theme files that declare it (`scopeOf`)
  const allowed = {} // #598 — px of the `permitted` steps
  const ownPx = {} // #721 review — px declared by something other than a framework default
  for (const kind of LENGTH_KINDS) {
    ownPx[kind] = new Set()
    px[kind] = new Map()
    text[kind] = new Map()
    targets[kind] = new Set()
    pxThemes[kind] = new Map()
    allowed[kind] = new Set()
    for (const d of declared?.[kind] ?? []) {
      if (d.permitted) { if (typeof d.px === 'number') allowed[kind].add(kind === 'spacing' ? Math.abs(d.px) : d.px); continue }
      if (typeof d.px === 'number') {
        const at = kind === 'spacing' ? Math.abs(d.px) : d.px
        if (!px[kind].has(at)) px[kind].set(at, d.origin)
        if (d.origin !== 'default') ownPx[kind].add(at)
        if (!d.guessed && !d.exception && !d.sparse && at !== 0) targets[kind].add(at)
        scopeOf(pxThemes[kind], at, d)
      }
      if (typeof d.value === 'string' && !text[kind].has(d.value)) text[kind].set(d.value, d.origin)
    }
  }
  // the steps a used length can be a near miss of: never zero (1px is not "probably 0px"), never a
  // length only guessed onto the axis (core/system-declared.mjs `guessed`: `--radius: 10px` makes
  // no 8px "probably 10px"), never an exception adopted off the grid (`exception`), never a step of
  // an axis the project declares too sparsely to say what a near value meant (#617 `sparse`)
  const pxSteps = Object.fromEntries([...LENGTH_KINDS].map((k) => [k, [...targets[k]].sort((a, b) => a - b)]))
  const colourByKey = new Map()
  const colourThemes = new Map() // #588 — colour key → the theme files that declare it (`scopeOf`)
  for (const d of declared?.color?.values ?? []) {
    const k = colorKey(d.value)
    if (!k) continue
    if (!colourByKey.has(k)) colourByKey.set(k, { value: d.value, origin: d.origin })
    scopeOf(colourThemes, k, d)
  }
  let labs = null // measured once, on the first near-miss asked
  const colourLabs = () => (labs ??= [...colourByKey.entries()].map(([k, d]) => ({ ...d, key: k, lab: colourLab(d.value).lab })).filter((d) => d.lab))
  const names = declared?.names ?? new Map()
  const colourNames = declared?.color?.names ?? new Map()
  const families = declared?.fontFamily ?? new Map()
  const nameOf = (v) => names.get(v) ?? names.get(v.toLowerCase()) ?? null

  function declaredBy(kind, r, value) {
    if (LENGTH_KINDS.has(kind)) {
      if (r.px === 0) return 'zero'
      return (r.px != null ? px[kind].get(r.px) : null) ?? text[kind].get(value) ?? null
    }
    if (kind === 'color') return colourNames.get(value) ?? colourNames.get(value.toLowerCase()) ?? (isColourText(value) ? colourByKey.get(r.canonical)?.origin : null) ?? nameOf(value)
    if (kind === 'fontFamily') {
      if (r.family != null) return families.get(r.family) ?? null
      if (r.variable != null) return nameOf(r.variable)
      return r.generic ? 'generic' : null
    }
    return nameOf(value)
  }

  /**
   * #588 — EVERY declared value a used value is within the near-miss distance of, nearest first:
   * `[{ value, distance, unit, themes? }]`. The order is the one `near` always picked by: a length
   * by its distance, then the smaller step; a colour by its ΔE, then its text in code-unit order.
   * `themes` (a sorted list of theme files) only when the value is declared by TS/JS theme objects
   * alone (`scopeOf`); a value any other declaration holds is the whole project's.
   */
  function nearAll(kind, r, value, thresholds) {
    const out = []
    if (LENGTH_KINDS.has(kind)) {
      if (r.px == null) return out
      for (const s of pxSteps[kind]) {
        const d = round6(Math.abs(s - r.px))
        if (d > 0 && d <= thresholds.lengthPx) out.push({ value: pxText(s), distance: d, unit: 'px', ...themesOf(pxThemes[kind].get(s)) })
      }
      return out.sort((a, b) => a.distance - b.distance) // stable: steps ascend
    }
    if (kind === 'color' && isColourText(value)) {
      const q = colourLab(value)
      if (!q.lab) return out
      const found = []
      for (const d of colourLabs()) {
        const e = deltaE2000(q.lab, d.lab)
        if (e <= thresholds.colorDeltaE) found.push({ d, e })
      }
      found.sort((a, b) => a.e - b.e || cmp(a.d.value, b.d.value))
      for (const { d, e } of found) out.push({ value: d.value, distance: Math.round(e * 10) / 10, unit: 'ΔE', ...themesOf(colourThemes.get(d.key)) })
    }
    return out
  }
  /** The nearest declared value (`nearAll`'s first), as the tiers have always named it: `{ value, distance, unit }`. */
  function near(kind, r, value, thresholds) {
    const n = nearAll(kind, r, value, thresholds)[0]
    return n ? { value: n.value, distance: n.distance, unit: n.unit } : null
  }
  const permitted = (kind, r) => LENGTH_KINDS.has(kind) && r.px != null && allowed[kind].has(r.px)
  // #694 — how many distinct non-zero steps the system declares on a length axis (its token scale:
  // a step only guessed onto the axis counts, a `permitted` or adopted `exception` step does not),
  // and the declared colour a translucent colour is written from, if any (`{ value, origin }`)
  const declaredSteps = Object.fromEntries([...LENGTH_KINDS].map((k) => [k, new Set((declared?.[k] ?? []).filter((d) => typeof d.px === 'number' && d.px !== 0 && !d.permitted && !d.exception).map((d) => (k === 'spacing' ? Math.abs(d.px) : d.px))).size]))
  const scaleSteps = (kind) => declaredSteps[kind] ?? 0
  // a translucent colour's opaque colour, when the system declares it (`translucentParts`). Not a fully
  // transparent one (alpha 0 is no colour), and not a grey, white or black base (r = g = b): a
  // neutral overlay or shadow is not a brand colour written raw (#694 review)
  const declaredColour = (value) => {
    const p = translucentParts(value)
    if (!p || p.alpha === 0 || (p.base.slice(1, 3) === p.base.slice(3, 5) && p.base.slice(3, 5) === p.base.slice(5, 7))) return null
    return colourByKey.get(p.base) ?? null
  }
  // #721 review — whether something other than a framework default declares a length (a px both
  // declare is recorded under the first origin read, which may be the default's)
  const declaredOwn = (kind, value) => { if (!LENGTH_KINDS.has(kind)) return false; const r = readValue(kind, value); return r.px != null && ownPx[kind].has(kind === 'spacing' ? Math.abs(r.px) : r.px) }
  return { declaredBy, near, nearAll, permitted, scaleSteps, declaredColour, declaredOwn }
}

/**
 * #588 — which theme files declare a value: `scope` is a Map of value → a Set of theme files, or
 * `null` once any declaration that is not a TS/JS theme object's (`d.theme`, core/system-declared.mjs)
 * holds it — a custom property, a theme config, a DTCG token, a framework default, the identity,
 * a keyword: those are the whole project's.
 */
function scopeOf(scope, key, d) {
  if (typeof d.theme !== 'string') { scope.set(key, null); return }
  const s = scope.get(key)
  if (s === null) return
  if (s) s.add(d.theme)
  else scope.set(key, new Set([d.theme]))
}
const themesOf = (s) => (s ? { themes: [...s].sort(cmp) } : {})

/**
 * The tiers and the grid. `usage` is core/learn.mjs's (Maps; null when there are no counts);
 * `declared` is core/system-declared.mjs's; `opts`: `{ limits: readLearnConfig(cfg), near:
 * { colorDeltaE, lengthPx } }`. →
 *   {
 *     conventionTier,                     // false: small repo or no counts — declared values only
 *     reason: null | 'small-repo' | 'no-usage',
 *     limits: { N, M, K, U },
 *     values: [{ kind, value, uses, files: Set, props: Set, keys: [usage key], tier,
 *                declaredBy?, near?: { value, distance, unit }, notConvention?: 'near-miss' }],
 *     tierOf: Map<usage key, value>,      // each usage entry → its value
 *     counts: { declared|convention|suspect: { values, uses } },
 *     nearMisses: [value],                // met N and M, kept out of the convention tier by a declared value
 *     sparse?: { <axis>: [px] },          // #617 — the axes declared too sparsely for a near-miss target
 *     grid: { px, how: 'pinned'|'all'|'share'|null, from: 'usage'|'declared'|null, share?, uses?, values?, inferred? , reason? },
 *   }
 */
export function learnedTiers(usage, declared, opts = {}) {
  const limits = opts.limits ?? { N: 3, M: 2, K: 10, U: 50, grid: null }
  // #643 — the recorded counts (`.dna/usage.json` as read before this run, core/system-declared.mjs
  // `learnedSystem`): the frequency of a near miss is read from them, never from this run's counts
  const recorded = Object.hasOwn(opts, 'recorded') ? opts.recorded ?? null : usage ?? null
  const thresholds = opts.near ?? { colorDeltaE: 2, lengthPx: 2 }
  const { declaredBy, near, nearAll, permitted, scaleSteps, declaredColour, declaredOwn } = lookups(declared)
  const conventionTier = usage ? hasConventionTier(usage, limits) : false
  const reason = !usage ? 'no-usage' : conventionTier ? null : 'small-repo'

  const groups = new Map()
  const tierOf = new Map()
  for (const [key, e] of usage?.entries ?? []) {
    const r = readValue(e.kind, e.value)
    const gk = `${e.kind}\u0000${r.canonical}`
    let g = groups.get(gk)
    if (!g) { g = { kind: e.kind, value: e.value, read: r, uses: 0, files: new Set(), props: new Set(), keys: [] }; groups.set(gk, g) }
    if (cmp(e.value, g.value) < 0) g.value = e.value // the spelling shown: the first in code-unit order
    g.uses += e.uses
    for (const f of e.files) g.files.add(f)
    g.props.add(e.prop)
    g.keys.push(key)
    tierOf.set(key, g)
  }

  const values = [...groups.values()].sort((a, b) => cmp(a.kind, b.kind) || cmp(a.read.canonical, b.read.canonical))
  const counts = Object.fromEntries(TIERS.map((t) => [t, { values: 0, uses: 0 }]))
  const nearMisses = []
  for (const g of values) {
    const by = declaredBy(g.kind, g.read, g.value)
    if (by) { g.tier = 'declared'; g.declaredBy = by }
    else {
      const n = near(g.kind, g.read, g.value, thresholds)
      const frequent = conventionTier && g.uses >= limits.N && g.files.size >= limits.M
      // #598 — a permitted step used often enough is a convention, near a declared value or not
      if (frequent && (!n || permitted(g.kind, g.read))) g.tier = 'convention'
      else {
        if (n) g.near = n
        g.tier = 'suspect'
        if (frequent) { g.notConvention = 'near-miss'; nearMisses.push(g) }
      }
    }
    counts[g.tier].values++
    counts[g.tier].uses += g.uses
  }
  nearMisses.sort((a, b) => b.uses - a.uses || b.files.size - a.files.size || cmp(a.kind, b.kind) || cmp(a.read.canonical, b.read.canonical))
  for (const g of values) delete g.read

  const grid = gridOf(values, declared, limits.grid, usage != null, opts.recordedGrid ?? null)
  const verdictOf = makeVerdictOf(groups, values, declaredBy, nearAll, thresholds)
  // #540 — `verdictOf` is a function, never data: not enumerable, so the tiers serialise as before
  const out = { conventionTier, reason, limits: { N: limits.N, M: limits.M, K: limits.K, U: limits.U }, values, tierOf, counts, nearMisses, grid, ...(declared?.sparse ? { sparse: declared.sparse } : {}) }
  Object.defineProperty(out, 'verdictOf', { value: verdictOf, enumerable: false })
  // #694 — the lookups the `raw-value` check reads (core/judge.mjs): not data, so not enumerable either
  Object.defineProperty(out, 'scaleSteps', { value: scaleSteps, enumerable: false })
  Object.defineProperty(out, 'declaredColour', { value: declaredColour, enumerable: false })
  Object.defineProperty(out, 'declaredOwn', { value: declaredOwn, enumerable: false }) // #721 review
  // #643 — the lookup the frequent-near-miss rule reads (core/judge.mjs): not data either
  Object.defineProperty(out, 'recordedOf', { value: makeRecordedOf(recorded, recorded === usage ? groups : null), enumerable: false })
  return out
}

/**
 * Issue #643 — a value's counts in the RECORDED usage, grouped on its axis as the tiers group it
 * (`readValue`): `recordedOf(kind, value)` → `{ uses, files }` (0 and 0 when the recorded usage does
 * not hold it), or null when there is no recorded usage at all. `groups` is the tiers' own grouping
 * when the tiers were made from the recorded usage (a diff or hook run); an `--audit` tiers this
 * run's counts, so the recorded ones are grouped here, once, on the first question.
 */
function makeRecordedOf(recorded, groups) {
  if (!recorded) return () => null
  let byKey = groups
  return function recordedOf(kind, value) {
    if (!byKey) {
      byKey = new Map()
      for (const e of recorded.entries?.values() ?? []) {
        const gk = `${e.kind}\u0000${readValue(e.kind, e.value).canonical}`
        let g = byKey.get(gk)
        if (!g) { g = { uses: 0, files: new Set() }; byKey.set(gk, g) }
        g.uses += e.uses
        for (const f of e.files) g.files.add(f)
      }
    }
    const g = byKey.get(`${kind}\u0000${readValue(kind, value).canonical}`)
    return { uses: g?.uses ?? 0, files: g?.files.size ?? 0 }
  }
}

/**
 * Issue #540 (ADR-0006 §3) — what the learned system says about ONE value on its axis, whether or
 * not it is among the counted values: `verdictOf(kind, value, opts?)` →
 *   { tier: 'declared' | 'convention' | 'suspect', declaredBy?, near?: { value, distance, unit, tier },
 *     nearDeclared?: { value, distance, unit }, nearOtherTheme?: { value, distance, unit, themes }, uses, files }
 *   - a counted value has its tier (and `declaredBy`); a value not counted (a diff run whose
 *     recorded counts do not hold it yet) is declared when the system declares it, else suspect;
 *   - a suspect names the nearest declared OR convention value within the near-miss distance
 *     (`near`, its `tier` saying which), the declared one on a tie; none: no `near`;
 *   - #702 — when `near` is a convention and a declared value is also within the distance (the
 *     own theme's first, rule 2, else another theme's, #4), that declared value is `nearDeclared: { value, distance, unit }`
 *     (core/judge.mjs `frequentUse`: the declared value that kept a frequent value out of the tier);
 *   - #588 rule 1 — a convention is a near-miss target only when it is used AT LEAST as often as
 *     the value judged (its uses in the counts the tiers were made from; a tie counts). A
 *     convention used less is not what the value "meant": the value is judged as if that
 *     convention were not there (another target, or none). A declared value is always a target.
 *   - #588 rule 2 — `opts.ownThemes` (a Set of theme files, core/theme-scope.mjs; empty: the file
 *     has no own theme): a declared value that only TS/JS theme objects declare, none of them the
 *     file's own, is no `near` target. When such values are the ONLY targets, the nearest is named
 *     as `nearOtherTheme` instead (the verdict makes that an `unusual-value`, never a "did you mean").
 *     Without `opts.ownThemes` every declared value is a target, as before;
 *   - `uses`, `files`: its counts in the usage the tiers were made from (0 when not counted).
 * `value` is written as a fact's normalised value (core/learn.mjs `normalisedValue`): a length as
 * `<n>px` (or `<n>%`), a colour as its text, a font list as its entries.
 */
function makeVerdictOf(groups, values, declaredBy, nearAll, thresholds) {
  const convPx = Object.fromEntries([...LENGTH_KINDS].map((k) => [k, []]))
  const convColours = []
  for (const g of values) {
    if (g.tier !== 'convention') continue
    if (LENGTH_KINDS.has(g.kind)) { const px = toPx(g.value); if (px != null && px !== 0) convPx[g.kind].push({ px: g.kind === 'spacing' ? Math.abs(px) : px, uses: g.uses }) }
    else if (g.kind === 'color' && isColourText(g.value)) convColours.push({ value: g.value, uses: g.uses })
  }
  for (const k of LENGTH_KINDS) convPx[k].sort((a, b) => a.px - b.px)
  let labs = null
  const convLabs = () => (labs ??= convColours.map((c) => ({ ...c, lab: colourLab(c.value).lab })).filter((d) => d.lab))
  // the nearest convention used at least `uses` times (#588 rule 1)
  function nearConvention(kind, r, value, uses) {
    if (LENGTH_KINDS.has(kind)) {
      if (r.px == null) return null
      let best = null
      for (const s of convPx[kind]) {
        if (s.uses < uses) continue
        const d = round6(Math.abs(s.px - r.px))
        if (d > 0 && d <= thresholds.lengthPx && (!best || d < best.distance)) best = { value: pxText(s.px), distance: d, unit: 'px' }
      }
      return best
    }
    if (kind === 'color' && isColourText(value)) {
      const q = colourLab(value)
      if (!q.lab) return null
      let best = null
      for (const d of convLabs()) {
        if (d.uses < uses) continue
        const e = deltaE2000(q.lab, d.lab)
        if (e > 0 && e <= thresholds.colorDeltaE && (!best || e < best.e || (e === best.e && cmp(d.value, best.value) < 0))) best = { value: d.value, e }
      }
      return best ? { value: best.value, distance: Math.round(best.e * 10) / 10, unit: 'ΔE' } : null
    }
    return null
  }
  const declaredNear = new Map() // group key → nearAll's list, measured once
  return function verdictOf(kind, value, opts = {}) {
    const r = readValue(kind, value)
    const gk = `${kind}\u0000${r.canonical}`
    const g = groups.get(gk)
    const counts = { uses: g?.uses ?? 0, files: g?.files.size ?? 0 }
    if (g && g.tier !== 'suspect') return { tier: g.tier, ...(g.declaredBy ? { declaredBy: g.declaredBy } : {}), ...counts }
    const by = g ? null : declaredBy(kind, r, value)
    if (by) return { tier: 'declared', declaredBy: by, ...counts }
    let all = declaredNear.get(gk)
    if (!all) { all = nearAll(kind, r, value, thresholds); declaredNear.set(gk, all) }
    const own = opts.ownThemes
    const d = all.find((t) => !t.themes || !own || t.themes.some((f) => own.has(f))) ?? null
    const c = nearConvention(kind, r, value, counts.uses)
    const best = d && (!c || d.distance <= c.distance) ? { value: d.value, distance: d.distance, unit: d.unit, tier: 'declared' } : c ? { ...c, tier: 'convention' } : null
    // #702 — a nearer convention is `near`; the declared target in range is still named (#643's hold)
    // #4: or, when only other themes declare one (rule 2), theirs: it kept the value out of the tier as well
    const inRange = d ?? all[0]
    const nearDeclared = inRange && best?.tier === 'convention' ? { nearDeclared: { value: inRange.value, distance: inRange.distance, unit: inRange.unit } } : {}
    if (best) return { tier: 'suspect', near: best, ...nearDeclared, ...counts }
    // every declared target is another theme's (rule 2): the nearest is named, not meant
    const o = all[0]
    if (o) return { tier: 'suspect', nearOtherTheme: { value: o.value, distance: o.distance, unit: o.unit, themes: o.themes }, ...counts }
    return { tier: 'suspect', ...counts }
  }
}

/** The grid of weighted spacing px (`Map<px, weight>`, px > 0): `{ px, how, share? }` or `{ px: null }`. */
export function inferGrid(weights) {
  const list = [...weights].filter(([px, w]) => px > 0 && w > 0)
  const total = list.reduce((a, [, w]) => a + w, 0)
  if (!total) return { px: null }
  if (list.length < 2) return { px: null, few: true } // one value is no grid: any value divides itself
  const top = Math.min(GRID_MAX, Math.floor(Math.max(...list.map(([px]) => px))))
  for (let g = top; g >= 2; g--) {
    const held = list.reduce((a, [px, w]) => a + (Number.isInteger(round6(px / g)) ? w : 0), 0)
    if (held / total >= GRID_SHARE) return { px: g, how: held === total ? 'all' : 'share', share: held / total }
  }
  return { px: null }
}

// #721 — `recordedGrid` (`{ px, from }`): the grid the project records itself (the identity's, else the
// config's `scale`), handed in only for a CLOSED spacing axis (core/system-declared.mjs): there the
// framework's steps are no evidence, and a project with no spacing tokens of its own would otherwise
// have no grid at all. Used when none is pinned or inferred; the grid line says so.
function gridOf(values, declared, pinned, hasUsage, recordedGrid = null) {
  let from = null, weights = new Map(), described = 0
  if (hasUsage) {
    from = 'usage'
    for (const g of values) {
      if (g.kind !== 'spacing' || g.tier === 'suspect') continue
      const px = toPx(g.value)
      if (px == null || px === 0) continue
      const at = Math.abs(px)
      weights.set(at, (weights.get(at) ?? 0) + g.uses)
      described++
    }
  } else {
    from = 'declared'
    for (const d of declared?.spacing ?? []) {
      if (d.origin === 'default' || d.guessed || d.exception || typeof d.px !== 'number' || d.px === 0) continue
      weights.set(Math.abs(d.px), 1)
    }
    described = weights.size
  }
  const uses = [...weights.values()].reduce((a, w) => a + w, 0)
  const inferred = inferGrid(weights)
  const base = { from, values: described, uses }
  if (pinned != null) return { px: pinned, how: 'pinned', ...base, inferred: inferred.px }
  if (inferred.px == null) {
    const reason = !described
      ? (from === 'usage' ? 'no declared or convention spacing value is in use' : 'there are no usage counts, and the project declares no spacing value of its own')
      : inferred.few ? `only one ${from === 'usage' ? 'declared or convention spacing value is in use' : 'spacing value is declared'}, too few to infer a grid from`
        : `no step of 2px or more holds ${Math.round(GRID_SHARE * 100)}% of ${from === 'usage' ? 'the uses' : 'the declared values'}`
    if (recordedGrid && typeof recordedGrid.px === 'number' && recordedGrid.px > 0) return { px: recordedGrid.px, how: 'recorded', ...base, recordedFrom: recordedGrid.from, reason }
    return { px: null, how: null, ...base, reason }
  }
  return { px: inferred.px, how: inferred.how, ...base, share: inferred.share }
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The grid line (without the `ℹ`). */
export function gridLine(grid) {
  const what = grid.from === 'usage'
    ? `${plural(grid.uses, 'use')} of ${plural(grid.values, 'declared or convention spacing value')}`
    : `the ${plural(grid.values, 'spacing value')} the project declares (no usage counts)`
  if (grid.how === 'pinned') return `grid: ${pxText(grid.px)} — pinned by "learn.grid" in the ds-lint config${grid.inferred != null && grid.inferred !== grid.px ? ` (${what} give ${pxText(grid.inferred)})` : ''} (learned engine)`
  if (grid.how === 'recorded') return `grid: ${pxText(grid.px)} — the grid ${grid.recordedFrom === 'identity' ? 'the identity records ("scales.spacing")' : grid.recordedFrom === 'config' ? 'the ds-lint config sets ("scale")' : 'dna uses when nothing sets one (write "learn": { "grid": <px> } to pin yours)'}, because spacing is a closed axis and none is inferred: ${grid.reason} (learned engine)`
  if (grid.px == null) return `grid: none inferred — ${grid.reason}; pin one with "learn": { "grid": <px> } in the ds-lint config (learned engine)`
  if (grid.how === 'all') return `grid: ${pxText(grid.px)} — inferred: every one of the ${what} is a multiple of ${pxText(grid.px)} (learned engine)`
  return `grid: ${pxText(grid.px)} — inferred: ${Math.floor(grid.share * 100)}% of the ${what} are multiples of ${pxText(grid.px)} (learned engine)`
}

/** The tier line (without the `ℹ`). */
export function tiersLine(t) {
  const n = t.values.length
  const c = t.counts
  const conv = t.conventionTier ? `${c.convention.values} convention (at least ${plural(t.limits.N, 'use')} in at least ${plural(t.limits.M, 'file')})` : 'no convention tier'
  return `learned system: ${plural(n, 'value')} in use — ${c.declared.values} declared, ${conv}, ${c.suspect.values} suspect (learned engine)`
}

const AXIS_NAMES = { spacing: 'spacing', fontSize: 'font size', radius: 'radius' }

/** #617 — the line of a sparse declared axis (without the `ℹ`). */
export function sparseAxisLine(kind, steps) {
  return `${AXIS_NAMES[kind] ?? kind}: the project declares only ${plural(steps.length, 'step')} (${steps.map(pxText).join(', ')}) — legal, but too few to say what a near value meant: never a "did you mean" target; usage decides around ${steps.length === 1 ? 'it' : 'them'} (learned engine)`
}

/** One near-miss line (without the `ℹ`). */
export function nearMissLine(g) {
  const props = [...g.props].sort(cmp).join(', ')
  return `not a convention: ${g.kind} ${g.value} (${props}; ${plural(g.uses, 'use')} in ${plural(g.files.size, 'file')}) is within ${g.near.unit === 'ΔE' ? `ΔE ${g.near.distance.toFixed(1)}` : pxText(g.near.distance)} of the declared ${g.near.value} — probably meant ${g.near.value} (learned engine)`
}

/**
 * Every line the learned system reports, in order: `[{ mark: 'ℹ' | '⚠', text }]`.
 *   - the usage file that was not read (`problem`), when one was not;
 *   - no usage counts, or the small-repo line;
 *   - the tier line; one line per sparse declared axis (#617); the near-miss lines (at most
 *     NEAR_MISS_SHOWN, then the rest counted);
 *   - the grid line.
 * `opts`: `{ problem, rewritten, usedOftenOff }` — `rewritten` when this run wrote the file again; `usedOftenOff` when an `--audit` with no recorded usage found a near miss of a declared value.
 */
export function learnedLines(t, usage, opts = {}) {
  const out = []
  if (opts.problem) out.push({ mark: '⚠', text: `${opts.problem} — ${opts.rewritten ? 'this run wrote it again' : 'the next `dna check --audit --record` (or `dna start`) writes it again; until then there is no convention tier: only declared values are legal'} (learned engine)` })
  // #694 — a project whose identity was made before the learned engine was its default has none yet: a warning, with the command that writes it
  if (t.reason === 'no-usage' && !opts.problem) out.push({ mark: '⚠', text: 'no usage counts (.dna/usage.json) — run `dna check --audit --record` once (it writes the file) and commit .dna/usage.json; until then there is no convention tier: only declared values are legal, and a value the project uses often is judged as unusual, and no near miss is held as used often (#643) until the counts are recorded (`dna check --audit --record`) (learned engine)' })
  // #643 — an --audit with no recorded usage and a near miss of a declared value in it: the used-often hold is off
  if (opts.usedOftenOff) out.push({ mark: 'ℹ', text: 'the used-often hold for near misses of a declared value (#643) needs recorded counts: no .dna/usage.json yet — `dna check --audit --record` writes it (learned engine)' })
  if (t.reason === 'small-repo') out.push({ mark: 'ℹ', text: smallRepoLine(usage, t.limits) })
  out.push({ mark: 'ℹ', text: tiersLine(t) })
  for (const [kind, steps] of Object.entries(t.sparse ?? {})) out.push({ mark: 'ℹ', text: sparseAxisLine(kind, steps) })
  for (const g of t.nearMisses.slice(0, NEAR_MISS_SHOWN)) out.push({ mark: 'ℹ', text: nearMissLine(g) })
  if (t.nearMisses.length > NEAR_MISS_SHOWN) out.push({ mark: 'ℹ', text: `… and ${t.nearMisses.length - NEAR_MISS_SHOWN} more not a convention for the same reason (learned engine)` })
  out.push({ mark: 'ℹ', text: gridLine(t.grid) })
  return out
}

/** The tiers as plain JSON (a command's result): counts, the near misses, the grid. */
export function learnedSummary(t, extra = {}) {
  return {
    conventionTier: t.conventionTier,
    ...(t.reason ? { noConventionTier: t.reason } : {}),
    thresholds: t.limits,
    tiers: t.counts,
    ...(t.sparse ? { sparseAxes: t.sparse } : {}),
    ...(t.nearMisses.length ? { nearMisses: t.nearMisses.map((g) => ({ kind: g.kind, value: g.value, uses: g.uses, files: g.files.size, near: g.near })) } : {}),
    grid: t.grid,
    ...extra,
  }
}
