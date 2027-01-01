/**
 * The unreviewed-values backlog (#282), and the ONE criterion for "needs review" (#359).
 * `dna start` records every value it sees in usage; this module decides which of them a
 * human still has to decide on. Two places used to answer that with two criteria — the
 * `# … REVIEW` notes `dna start` wrote, and the list `dna doctor` read back — so an on-grid
 * spacing step seen once carried REVIEW and was never listed, an off-grid step seen 3× was
 * listed with no REVIEW, and colours, Tailwind colour families and fonts carried REVIEW and
 * never reached doctor at all. Now both ask the functions below:
 *
 *   `reviewCandidates(rows, model, cfg)`   which observed values dna has grounds to question
 *   `makeDecisionReader(...)`              whether one usage is decided by a reasoned ignore
 *   `ignoreDecision(tally)`                whether EVERY usage of a value is
 *
 * `dna start` feeds them the entries it is about to write (and the usages it counted while
 * it counted them) and writes REVIEW exactly where they say; `dna doctor`, the MCP
 * `dna_doctor` tool and `dna check`'s closing count feed them the identity on disk
 * (`identityRows`) and the usages this run finds (`unreviewedValues`).
 *
 * A value needs review when the identity holds it only as an OBSERVATION — `from: code`, not
 * declared, not adopted — dna has GROUNDS to question it, and no DECISION covers it. An entry
 * of `scales.spacingObserved` or `scales.fontSizeObserved` is an observation whatever its
 * `from` (#444): those blocks are always `from: code`; a decision there is `dna allow`.
 *
 * Grounds, per axis (the axis's rule must not be `off`: a project that switched the rule off
 * has decided the axis):
 *
 *   spacing   an entry of `scales.spacingObserved` that the project's own `off-grid-spacing`
 *             rule would not accept: `spacingConformance` (core/rules.mjs), the functions the
 *             rule decides findings with — off the grid after the rule's `exceptions` and the
 *             adopted values, or off the scale in scale mode. An on-grid step is not questioned,
 *             however often it was seen.
 *   radius    an observed entry of `scales.radius` that is not a multiple of the spacing base
 *             (`isGridMultiple`), is not a recorded radius idiom, and whose value no adopted
 *             radius entry holds (rule: `arbitrary-values`). A radius idiom is never questioned.
 *   type      an observed entry of `scales.type` or `scales.fontSizeObserved` that `dna start`
 *             saw ONCE (the count on its note, read through `generatedAnnotation`, the reader
 *             `dna start --force` uses — a hand note beside it changes nothing), whose value no
 *             adopted type entry holds (rule: `arbitrary-values`).
 *   palette   every observed colour (`seen N× in usage, declared nowhere`) whose colour no
 *             adopted entry holds (rule: `color-family-allowlist`).
 *   families  every observed Tailwind colour family — one in `families.allowed` that the
 *             config's `allowedFamilies` does not list (rule: `color-family-allowlist`).
 *   fonts     every observed font family (`seen N× in usage`) that no adopted entry holds
 *             (rule: `font-family-allowlist`).
 *
 * Decisions (ADR-0005). Each takes a value out of both places:
 *
 *   `dna allow`               the adopted entry is not an observation, and covers the value
 *   declared                  a custom property / theme / DTCG token declares it (`dna start
 *                             --force` then records it as declared, never as observed)
 *   `allowedFamilies`         a family the config lists
 *   a reasoned ignore         a `ds-lint-ignore` (line, next-line or block) WITH a reason on
 *                             EVERY usage of the value, for a rule that flags that usage — or
 *                             that would flag it if the identity did not hold the observation:
 *                             once `dna start` has recorded `#0c2b16`, `bg-[#0c2b16]` is no
 *                             longer a `color-family-allowlist` finding, so the ignore written
 *                             for it is read against a model and config without the entry.
 *                             Asked through the checker's own site reader (`makeSiteReader`,
 *                             core/lint.mjs), never a second reading of comments. A value with
 *                             one usage the ignores do not cover stays, and so does one with
 *                             no usage at all (a stale entry). An ignore with NO reason is not
 *                             a decision: it still suppresses the finding in `dna check`, but
 *                             the value stays in review.
 *
 * A hand-written comment beside an entry is not a decision: the reason is recorded by
 * `dna allow --why`, or on the ignore.
 *
 * The usage test needs every usage, so doctor's backlog is an accumulator:
 * `unreviewedValues(...)` takes the identity-only candidates, `add(file, src, items)` is fed
 * each scanned file's resolved items, `result()` is the backlog. `dna check` feeds it from the
 * coverage pass it already makes over every scanned file in every mode; `dna doctor` from
 * `walkDecisions` (core/decisions.mjs), the same files through the same resolvers. With no candidates `add`
 * does nothing. `dna start` keeps its own tally, at the very places it counts the usages its
 * `seen N×` notes report, so "every usage" is the set the note counted — each one the checker
 * reads as an item, as doctor's scan does. A declaration the note's count also includes (a
 * custom property routed to the value, `--spacing-xs: var(--scale13)`) is no usage: no
 * ignore belongs on it, and doctor never sees it.
 *
 * Read-only: nothing here writes, and dna never edits or deletes these entries. The ways out
 * are the human's — the `keep` command each item carries, a reasoned ignore, or removing the
 * usage and re-running `dna start --force`.
 */
import { currentEngine } from './engine.mjs' // #540
import { UNUSUAL } from './judge.mjs' // #540
import { generatedAnnotation, HUMAN_NOTE_SEP, entryPx } from './identity.mjs'
import { spacingConformance, isGridMultiple } from './rules.mjs'
import { colorKey } from './model.mjs'
import { isHexColor } from './color-forms.mjs'
import { fontKey, primaryFamily } from './fonts.mjs'

export const BACKLOG_AXES = ['spacing', 'radius', 'type', 'palette', 'families', 'fonts']

// The rule whose `off` takes an axis out (see the module comment).
export const AXIS_RULE = { spacing: 'off-grid-spacing', radius: 'arbitrary-values', type: 'arbitrary-values', palette: 'color-family-allowlist', families: 'color-family-allowlist', fonts: 'font-family-allowlist' }

// The count `dna start` wrote on an entry, in every wording it has written it (core/identity.mjs
// `GENERATED_ANNOTATIONS`): `seen once`, `seen 3×`, either `(prior scan)`, followed by nothing,
// a ` — …` tail (REVIEW, or the reason of the ignore that decided it), or ` in usage …`.
const SEEN = /^seen (?:once|(\d+)×)(?: \(prior scan\))?(?=$| — | in usage)/
const DTCG_NOTE = /^declared as DTCG token \S+ in \S/

/** The facts `dna start`'s own note on an entry records: the usage count (`null` when the
 *  note has none), whether it is a usage observation (`seen N× in usage`, palette / families /
 *  fonts), and whether it says the value is declared. Hand text beside it is never read. */
export function noteFacts(identity, rule) {
  const notes = generatedAnnotation(identity.annotations?.[rule], { rule }).split(HUMAN_NOTE_SEP)
  const m = notes.map((s) => SEEN.exec(s)).find(Boolean)
  return {
    count: m ? (m[1] == null ? 1 : Number(m[1])) : null,
    inUsage: notes.some((s) => / in usage(?:$| |,)/.test(s) && SEEN.test(s)),
    // #328 — an entry a W3C design token declares (its note says so) is declared, not observed
    declared: notes.some((s) => s === 'declared' || DTCG_NOTE.test(s)),
    dtcg: notes.some((s) => DTCG_NOTE.test(s)),
  }
}

// The identity's entries under one block, in file order, with what the backlog reads from
// each: the value, whether it is an observation, and `dna start`'s count on the line. (Also
// the identity health notes' reader, core/health.mjs.) The value is read as the identity
// loader reads it (`entryPx`, #291): one with no px — `"50%"` — is no entry here.
// #444 — the observed scales record what the code does: always `from: code` (a hand `from`
// there is turned back by `dna start --force`, which says so), so an entry of theirs is an
// observation whatever its `from` says. `dna start` reads them the same way (`reviewRows`).
export const OBSERVATION_BLOCKS = ['scales.spacingObserved.', 'scales.fontSizeObserved.']
const isObservationRule = (rule) => OBSERVATION_BLOCKS.some((x) => String(rule).startsWith(x))
export function entriesOf(identity, prefix) {
  return Object.entries(identity.entriesByRule || {})
    .filter(([rule]) => rule.startsWith(prefix))
    .map(([rule, e]) => {
      const f = noteFacts(identity, rule)
      return { rule, name: rule.slice(prefix.length), px: entryPx(e.value), observed: !f.dtcg && (isObservationRule(rule) || !e.from || e.from === 'code'), once: f.count === 1, count: f.count }
    })
    .filter((e) => Number.isFinite(e.px))
}

/**
 * The criterion's input read from an identity on disk: per axis, every entry as
 * `{ rule, value, count, observed }` (`px` too on the length axes). `dna start` builds the
 * same shape from the entries it is about to write. `cfg` supplies `allowedFamilies`.
 */
export function identityRows(identity, cfg) {
  const rows = { spacing: [], radius: [], type: [], fontSizeObserved: [], palette: [], families: [], fonts: [] }
  if (!identity) return rows
  rows.spacing = entriesOf(identity, 'scales.spacingObserved.')
  rows.radius = entriesOf(identity, 'scales.radius.')
  rows.type = entriesOf(identity, 'scales.type.')
  rows.fontSizeObserved = entriesOf(identity, 'scales.fontSizeObserved.')
  const codeFrom = (e) => !e?.from || e.from === 'code'
  for (const [rule, e] of Object.entries(identity.entriesByRule || {})) {
    const axis = rule.startsWith('palette.') ? 'palette' : rule.startsWith('fonts.') ? 'fonts' : null
    if (!axis || e?.value == null) continue
    const f = noteFacts(identity, rule)
    rows[axis].push({ rule, value: String(e.value), count: f.count, observed: codeFrom(e) && f.inUsage && !f.declared })
  }
  const configured = new Set(configuredFamilies(cfg))
  for (const name of identity.families || []) {
    const rule = 'families.allowed.' + name
    const f = noteFacts(identity, rule)
    rows.families.push({ rule, value: name, count: f.count, observed: !configured.has(name) && f.inUsage })
  }
  return rows
}

/** The families the ds-lint config lists — what keeps a family (`dna allow family`, #360,
 *  writes it there). */
export const configuredFamilies = (cfg) => cfg?.rules?.['color-family-allowlist']?.allowedFamilies ?? []

/** The way to keep a family: `dna allow family` (#360), which adds it to the config's
 *  `allowedFamilies` and writes the identity line with the reason. */
export function familyKeep(name) {
  return `dna allow family ${name} --why "…"`
}

/**
 * THE criterion's first half: which observed values dna has grounds to question, on the axes
 * whose rule is not `off`. `rows` is `identityRows`' shape; `model` needs `scale`,
 * `spacingAdopted` and `radiusIdioms`, and `cfg` the `off-grid-spacing` options
 * (`resolveSpacingRule`) and the rule table. Ordered spacing → radius → type → palette →
 * families → fonts, ascending within a length axis, in entry order within the others.
 * Each value: `{ axis, value, key, entry, count, why, keep }` — `key` is what identifies the
 * value's usages (`axis:key`, see `usageKey`), `entry` the identity rule it is written under.
 */
export function reviewCandidates(rows, model, cfg) {
  const values = []
  // #540 — on the learned engine the axis rules are the verdict's (`unusual-value` judges every axis)
  const on = (axis) => (cfg.rules?.[currentEngine(cfg) === 'learned' ? UNUSUAL : AXIS_RULE[axis]]?.severity ?? 'off') !== 'off'
  const { onGrid, onScale } = spacingConformance(model, cfg)
  // spacing — by MAGNITUDE, as the rule and `dna start` read it (#281): a legacy
  // `spacing--10` is the 10 step, counted with `spacing-10` when both are on file.
  const spacing = new Map()
  for (const e of rows.spacing) {
    const px = Math.abs(e.px)
    if (!e.observed || px === 0 || onScale(px)) continue // zero is no step (#281)
    const held = spacing.get(px)
    if (held) { if (e.count != null) held.count = (held.count ?? 0) + e.count; continue }
    spacing.set(px, { axis: 'spacing', value: px, key: px, entry: e.rule, count: e.count, why: onGrid(px) ? 'not a step of the spacing scale' : `not a multiple of ${model.scale}`, keep: `dna allow spacing ${px} --why "…"` })
  }
  values.push(...[...spacing.values()].sort((a, b) => a.value - b.value))

  const radiusAdopted = new Set(rows.radius.filter((e) => !e.observed).map((e) => e.px))
  const radiusSeen = new Set()
  for (const e of [...rows.radius].sort((a, b) => a.px - b.px)) {
    if (radiusAdopted.has(e.px) || radiusSeen.has(e.px)) continue // every entry that is not an observation is in radiusAdopted
    if (isGridMultiple(e.px, model) || model.radiusIdioms?.has(`${e.px}px`)) continue
    radiusSeen.add(e.px)
    values.push({ axis: 'radius', value: e.px, key: e.px, entry: e.rule, count: e.count, why: `not a multiple of ${model.scale}`, keep: `dna allow radius ${e.px} --as <name> --why "…"` })
  }

  // type — the scale's own steps first; a `fontSizeObserved` size the scale already holds
  // (as a step of any kind) is that step's usage, not a second value to decide on.
  const typeAdopted = new Set(rows.type.filter((e) => !e.observed).map((e) => e.px))
  const onTypeScale = new Set(rows.type.map((e) => e.px))
  const typeSeen = new Set()
  for (const e of [...rows.type, ...rows.fontSizeObserved.filter((x) => !onTypeScale.has(x.px))].sort((a, b) => a.px - b.px)) {
    if (!e.observed || e.count !== 1 || typeAdopted.has(e.px) || typeSeen.has(e.px)) continue
    typeSeen.add(e.px)
    values.push({ axis: 'type', value: e.px, key: e.px, entry: e.rule, count: e.count, why: 'a size used once', keep: `dna allow type ${e.px} --why "…"` })
  }

  // palette — one value per colour (`colorKey`, as `dna check` compares colours)
  const colourHeld = new Set(rows.palette.filter((e) => !e.observed).map((e) => colorKey(e.value)))
  const colourSeen = new Set()
  for (const e of rows.palette) {
    const key = colorKey(e.value)
    if (!e.observed || colourHeld.has(key) || colourSeen.has(key)) continue
    colourSeen.add(key)
    values.push({ axis: 'palette', value: e.value, key, entry: e.rule, count: e.count, why: 'a colour used in code and declared nowhere', keep: `dna allow color ${JSON.stringify(e.value)} --as <name> --why "…"` })
  }

  for (const e of rows.families) {
    if (!e.observed) continue
    values.push({ axis: 'families', value: e.value, key: e.value, entry: e.rule, count: e.count, why: 'a Tailwind colour family the config does not list', keep: familyKeep(e.value) })
  }

  const fontHeld = new Set(rows.fonts.filter((e) => !e.observed).map((e) => fontKey(e.value)))
  const fontSeen = new Set()
  for (const e of rows.fonts) {
    const key = fontKey(e.value)
    if (!e.observed || fontHeld.has(key) || fontSeen.has(key)) continue
    fontSeen.add(key)
    values.push({ axis: 'fonts', value: e.value, key, entry: e.rule, count: e.count, why: 'a font family used in code and declared nowhere', keep: `dna allow font ${JSON.stringify(e.value)} --why "…"` })
  }
  return values.filter((v) => on(v.axis))
}

/**
 * Which value one usage is a usage of, as `axis:key` — the way `dna start` counts it: spacing
 * by magnitude and never a token, a font size that is neither a token nor a built-in
 * utility's default, a radius by its px, a hex colour literal by `colorKey` (an argument of a
 * colour call included: `dna start` observes it), a Tailwind colour family by name, a font by
 * the `fontKey` of its primary family when the usage does not declare it. `model` supplies
 * `fontProps`, through which a stack reaches its family.
 */
export function usageKey(it, model) {
  if (it.kind === 'color') {
    if (it.family) return `families:${it.family}`
    if (it.hex && isHexColor(it.hex)) return `palette:${colorKey(it.hex)}`
    return null
  }
  if (it.kind === 'fontFamily') {
    if (it.declared) return null
    const p = primaryFamily(it.stack, model?.fontProps)
    return p?.family != null ? `fonts:${fontKey(p.family)}` : null
  }
  if (it.px == null) return null
  if (it.kind === 'spacing' && !it.isToken) return `spacing:${Math.abs(it.px)}`
  if (it.kind === 'fontSize' && !it.isToken && !it.isBuiltin) return `type:${it.px}`
  if (it.kind === 'radius') return `radius:${it.px}`
  return null
}

/**
 * Is ONE usage decided by a reasoned ignore? `siteReader` is `makeSiteReader` (core/lint.mjs,
 * passed in: lint.mjs imports this module); `contexts` the `{ cfg, model }` pairs to ask it
 * with — the project as recorded, and as it would be without the observations (module
 * comment). → `(file, src, it) => { ignored, reason }`: `ignored` when some ignore `dna check`
 * honours covers every finding the item raises; `reason` (the first ignore's) only when each
 * of those ignores also carries one. A hex argument of a colour call raises no finding of its
 * own (#263, the call does): it is asked as the literal it is.
 */
export function makeDecisionReader(siteReader, contexts) {
  const readers = contexts.map(({ cfg, model }) => siteReader(cfg, model))
  return (file, src, it) => {
    const asked = it.argumentOf ? { ...it, argumentOf: undefined } : it
    let ignored = false
    for (const read of readers) {
      const site = read(file, src, asked)
      if (!site.ignored) continue
      ignored = true
      if (site.reasoned) return { ignored, reason: site.ignored.reason }
    }
    return { ignored, reason: null }
  }
}

/** A tally of one value's usages — `{ seen, decided, reasons }`, fed one verdict
 *  (`makeDecisionReader`'s, or `null` for a usage no ignore can reach) per usage. */
export function tallyUsage(tally, key, verdict) {
  const t = tally.get(key) ?? { seen: 0, decided: 0, ignored: 0, reasons: [] }
  t.seen++
  if (verdict?.ignored) t.ignored++ // #692 (E6): covered by an ignore, with a reason or without
  if (verdict?.reason) { t.decided++; if (!t.reasons.includes(verdict.reason)) t.reasons.push(verdict.reason) }
  tally.set(key, t)
  return t
}

/** THE criterion's second half: the reasons that decide a value, when a reasoned ignore covers
 *  every one of its usages (`tallyUsage`); `null` otherwise — no usage, or one not covered. */
export function ignoreDecision(t) {
  return t && t.seen > 0 && t.decided === t.seen ? t.reasons ?? [] : null
}

// The config the checker's rules read, as `runLint` prepares it (core/lint.mjs), for the
// identity as recorded, and with the candidate families taken out.
function ruleConfigs(identity, cfg, candidateFamilies) {
  const base = {
    ...cfg,
    typographyAllow: cfg.typographyAllow ?? cfg.rules?.['typography-role']?.allowFiles ?? [],
    hasTypeScale: cfg.hasTypeScale ?? Object.keys(identity?.type ?? {}).length > 0,
  }
  const identityFamilies = identity?.families ?? []
  const recordedFamilies = cfg.allowedFamilies ?? new Set(identityFamilies.length ? identityFamilies : configuredFamilies(cfg))
  return {
    recorded: { ...base, allowedFamilies: recordedFamilies },
    unrecorded: { ...base, allowedFamilies: new Set([...recordedFamilies].filter((f) => !candidateFamilies.has(f))) },
  }
}

/**
 * The backlog, as an accumulator (see the module comment). `siteReader` is `makeSiteReader`
 * (core/lint.mjs), passed in by the caller: lint.mjs imports this module.
 *
 * `result()` → `{ total, counts: { spacing?, radius?, type?, palette?, families?, fonts? }, ignored, values }`.
 * `values` is complete and in `reviewCandidates`' order:
 *   `count`      the usage count `dna start` recorded on the entry (`null` when none)
 *   `sites`      usages found now; `ignored` of them carry an ignore (`unreasoned` of those
 *                with no reason), `bare` carry none. A site is one declaration or class —
 *                `padding: 7px 8px 7px` is one site for 7, where `dna start` counted the value
 *                twice — so `sites` is reported beside `count`, never as it. `sites: 0` is a
 *                real answer: the entry is stale.
 *   `files`      the files those usages are in
 *   `firstUse`   `{ file, line }` of the first usage no reasoned ignore covers, in the order
 *                the files were fed
 * `ignored` is how many candidates were left out because a reasoned ignore covers every usage.
 * `counts` names only the axes that hold something.
 */
export function unreviewedValues(identity, model, cfg, siteReader) {
  const found = identity ? reviewCandidates(identityRows(identity, cfg), model, cfg) : []
  // `key` stays the accumulator's own, as does how many sites a reasoned ignore decides
  const byKey = new Map(found.map(({ key, ...v }) => [`${v.axis}:${key}`, { ...v, sites: 0, ignored: 0, unreasoned: 0, bare: 0, files: 0, firstUse: null }]))
  const decidedSites = new Map()
  let decide = null
  // #361 — the `{ cfg, model }` pairs the site reader is asked with (the project as recorded,
  // then as without the observations), for `dna doctor`'s ignore account (core/decisions.mjs)
  let contexts = [{ cfg: ruleConfigs(identity, cfg, new Set()).recorded, model }]
  if (byKey.size) {
    const held = (axis) => new Set(found.filter((v) => v.axis === axis).map((v) => v.key))
    const drop = (set, axis) => (set ? new Set([...set].filter((px) => !byKey.has(`${axis}:${px}`))) : set)
    const colours = held('palette'), fonts = held('fonts')
    // The model as it would be had `dna start` not recorded the candidates (module comment).
    const unrecorded = {
      ...model,
      spacingObserved: drop(model.spacingObserved, 'spacing'),
      radiusScale: drop(model.radiusScale, 'radius'),
      fontPx: drop(model.fontPx, 'type'),
      fontSizeObserved: drop(model.fontSizeObserved, 'type'),
      paletteValues: model.paletteValues && new Set([...model.paletteValues].filter((v) => !colours.has(colorKey(v)))),
      paletteValueByKey: model.paletteValueByKey && new Map([...model.paletteValueByKey].filter(([k]) => !colours.has(k))),
      fontFamilies: model.fontFamilies && new Map([...model.fontFamilies].filter(([k]) => !fonts.has(k))),
    }
    const cfgs = ruleConfigs(identity, cfg, held('families'))
    contexts = [{ cfg: cfgs.recorded, model }, { cfg: cfgs.unrecorded, model: unrecorded }]
    decide = makeDecisionReader(siteReader, contexts)
  }
  return {
    candidates: byKey.size, // identity-only count; 0 → nothing to scan for
    contexts,
    add(file, src, items) {
      if (!decide) return
      const inFile = new Set()
      for (const it of items) {
        const v = byKey.get(usageKey(it, model))
        if (!v) continue
        v.sites++
        if (!inFile.has(v)) { inFile.add(v); v.files++ }
        const verdict = decide(file, src, it)
        if (verdict.ignored) { v.ignored++; if (!verdict.reason) v.unreasoned++ } else v.bare++
        if (verdict.reason) { decidedSites.set(v, (decidedSites.get(v) ?? 0) + 1); continue }
        if (!v.firstUse || (v.firstUse.file === file && it.line < v.firstUse.line)) v.firstUse = { file, line: it.line }
      }
    },
    result() {
      const all = [...byKey.values()]
      // `unreasoned` is written only where there is one, so a value without such an ignore
      // has exactly the fields it had before #359
      const values = all.filter((v) => !ignoreDecision({ seen: v.sites, decided: decidedSites.get(v) ?? 0 })).map(({ unreasoned, ...v }) => (unreasoned ? { ...v, unreasoned } : v))
      const counts = {}
      for (const v of values) counts[v.axis] = (counts[v.axis] || 0) + 1
      return { total: values.length, counts, ignored: all.length - values.length, values }
    },
  }
}

/** The text `dna start` writes on a line whose value the review rule questions (core/start.mjs
 *  `REVIEW_NOTES`; the forms are registered in `GENERATED_ANNOTATIONS`, core/identity.mjs). */
export const REVIEW_MARK = / — REVIEW: /

// The namespaces an entry's rule key starts with, so a name keeps its own dots
// (`scales.spacingObserved.spacing-4.8` is `spacing-4.8`); as `splitRule` (core/start.mjs) reads them.
const RULE_PREFIXES = ['scales.fontSizeObserved.', 'scales.spacingObserved.', 'scales.radiusIdioms.', 'scales.radius.', 'scales.type.', 'families.allowed.', 'palette.', 'fonts.']
const ruleName = (rule) => {
  const p = RULE_PREFIXES.find((x) => rule.startsWith(x))
  return p ? rule.slice(p.length) : rule.slice(rule.lastIndexOf('.') + 1)
}

/**
 * #413 — does the identity's own `# … REVIEW` text agree with the rule? An identity written by
 * an older dna carries the REVIEW notes of the rule of its day until `dna start --force`
 * re-derives them. The rule is `backlog.values` (the result of `unreviewedValues`, what
 * `dna doctor` lists): the entries `dna start --force` writes REVIEW on. The notes are read as
 * `dna start` reads them on both sides of its diff (`reviewStateOf`, core/start.mjs):
 * `generatedAnnotation` — a hand-written note beside one changes nothing.
 *
 * → `{ total, extra, missing }`, each `{ rule, name }` — the entries whose REVIEW note the next
 * `dna start --force` adds, removes or replaces with a decision's reason (`REVIEW → decided`):
 *   `extra`    carries REVIEW, and the rule would not give it
 *   `missing`  lacks REVIEW, and the rule would give it. An entry whose recorded count is 0 is
 *              one `dna start --force` drops, not annotates, so it is no entry here. The count
 *              is the note's (it includes declarations routed through custom properties), not
 *              the usages found now.
 * An entry re-attributed away from `from: code` is compared like any other — neither the rule
 * nor `dna start` questions it, and `--force` removes its REVIEW note. In the `spacingObserved`
 * and `fontSizeObserved` blocks (#444) a `from` is no re-attribution: they are always
 * `from: code`, the rule reads their entries as observations whatever `from` says
 * (`entriesOf`), and `--force` turns the `from` back and keeps the note — so they are compared
 * like any other observation too.
 */
export function reviewNoteDisagreements(identity, backlog) {
  const wanted = new Map(backlog.values.map((v) => [v.entry, v]))
  const carried = new Set()
  for (const rule of Object.keys(identity?.annotations ?? {})) {
    if (REVIEW_MARK.test(generatedAnnotation(identity.annotations[rule], { rule, priorValue: identity.entriesByRule?.[rule]?.value }))) carried.add(rule)
  }
  const item = (rule) => ({ rule, name: ruleName(rule) })
  const extra = [...carried].filter((rule) => !wanted.has(rule)).map(item)
  const missing = [...wanted].filter(([rule, v]) => !carried.has(rule) && v.count > 0).map(([rule]) => item(rule))
  return { total: extra.length + missing.length, extra, missing }
}

/** "14 identity values are unreviewed (spacing 9, radius 5)" — the one sentence `dna check`
 *  and `dna doctor` both open with, so the two can never state different numbers. */
export function unreviewedSummary(backlog) {
  const axes = BACKLOG_AXES.filter((a) => backlog.counts[a]).map((a) => `${a} ${backlog.counts[a]}`).join(', ')
  return `${backlog.total} identity value${backlog.total === 1 ? ' is' : 's are'} unreviewed (${axes})`
}
