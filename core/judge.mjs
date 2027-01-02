/**
 * Issue #519 (M2-2, ADR-0006 §3) — judge: the rules run over one bound fact (core/bind.mjs), the
 * one place a fact becomes findings. Every caller that judges a fact comes here: `dna check`'s
 * scan, the site reader and the ignore account (core/lint.mjs), and through them `dna check
 * --fix`, `--json`, MCP `dna_check`, the backlog and `dna doctor`.
 *
 * The rules' input is the bound fact, the system (the token model) and the config — never the
 * source text, never a reader. It imports no reader (test/bind-judge.test.mjs).
 * Issue #536 — a fact not bound in `system` (never bound, a spread copy, or bound in another
 * system) is bound here first (core/bind.mjs `boundIn`), so the rules always read a bound fact.
 *
 * Two engines (core/engine.mjs, #544):
 *   old      the rules of core/rules.mjs, then `builtin-type-size` (core/builtin-type-size.mjs),
 *            their logic, thresholds, messages and order unchanged.
 *   learned  Issue #540 (ADR-0006 §3) — ONE verdict function for every axis (`verdict`): a value
 *            is judged against the project's learned system (core/learn-tiers.mjs: the declared
 *            values, the conventions, the inferred grid), never against a rule's own constants:
 *              1. declared, adopted or convention (or on the inferred spacing grid) → legal;
 *              2. within the near-miss distance of a declared or convention value → finding
 *                 `off-system-near-miss`: "did you mean X" — #588: a convention only when it is
 *                 used at least as often as the value; a value only TS/JS theme objects declare
 *                 only when one of them is the file's own theme (core/theme-scope.mjs); a near
 *                 miss of another theme's value alone is (3), with that value named;
 *              3. anything else (a suspect) → `unusual-value`, a warning (an error only through
 *                 the config: `"unusual-value": { "severity": "error" }`).
 *            A legal value still gets the FORM checks (core/rules.mjs `formChecks`: an arbitrary
 *            class or a raw literal where a token holds the value) — style nudges, never drift —
 *            and the ROLE checks run as on the old engine (prefer-semantic, typography-role).
 *            The old value rules (arbitrary-values, off-grid-spacing, prefer-scale-step,
 *            color-family-allowlist, font-family-allowlist, builtin-type-size) do not run on it.
 *            Issue #721 — one the config turns on closes the axes it judged instead
 *            (core/closed-axes.mjs): there a framework default is not declared, a value the
 *            framework names is legal by declaration or adoption only, and a finding is raised
 *            to the axis's level (`learn.closed` says the same per axis). #754 — a built-in size
 *            is not declared because a type token holds its px: the token is what to use.
 */
import { checkDecl, preferSemantic, typographyRole, formChecks, namedFinding, holderList, SHOWN_VALUE } from './rules.mjs'
import { builtinTypeSize } from './builtin-type-size.mjs'
import { currentEngine } from './engine.mjs'
import { boundIn } from './bind.mjs'
import { BOUND, FACT } from './fact.mjs'
import { BLOCK_POLICY, FREQUENT_USE, nearMissPolicy, readBlockPolicy } from './block-policy.mjs'
import { FREQUENT_NEAR_MISS } from './learn-tiers.mjs'
import { learnedSystem, observedOnly } from './system-declared.mjs'
import { themeScope } from './theme-scope.mjs'
import { OLD_RULE_AXES, CLOSED_LEVEL, readClosedAxes, recordedGridPx, isFrameworkDefault, maxLevel } from './closed-axes.mjs' // #721

/** The two rules the learned verdict raises (core/lint.mjs puts them in the learned rule table). */
export const NEAR_MISS = 'off-system-near-miss'
export const UNUSUAL = 'unusual-value'
/** #720 — on a near-miss or unusual-value finding: the `dna allow …` command its line offers ("to keep it: …"),
 *  so a line whose value is already allowed in an uncommitted identity (core/declared-in-change.mjs) can drop it. */
export const KEEP_COMMAND = Symbol('keepCommand')
/** Issue #694 — the learned engine's third rule, a warning: a value the learned system makes legal by
 *  usage alone (a convention) that bypasses the tokens the project declares for it (`rawValue`). */
export const RAW_VALUE = 'raw-value'

// Issue #558 (ADR-0006 §4) — the old value rules an ignore comment may still name on the learned
// engine: each is an ALIAS of the verdict's two rules on the axes (`d.kind`) the old rule judged.
// The table (`OLD_RULE_AXES`) lives in core/closed-axes.mjs since #721, which closes the same axes
// for an old rule the config turns on. A name on another axis names nothing there. Old engine:
// never consulted (it raises neither rule).
export { OLD_RULE_AXES }
/** The rule names an ignore may use to cover a finding of `rule` on a fact of axis `kind`: the rule, and for a
 *  verdict rule the old rules of that axis. A string when there is no alias. */
export function ignoreNames(rule, kind) {
  if (rule !== NEAR_MISS && rule !== UNUSUAL) return rule
  const names = Object.keys(OLD_RULE_AXES).filter((r) => OLD_RULE_AXES[r].includes(kind))
  return names.length ? [rule, ...names] : rule
}

/** One bound fact → its findings (`[{ rule, value, nearMatch?, [SHOWN_VALUE]? }]`), in the rules' order. */
export function judge(fact, system, cfg) {
  const bound = boundIn(fact, system)
  if (currentEngine(cfg) === 'learned') return judgeLearned(bound, system, cfg, learnedFor(system, cfg), fact?.[FACT] ?? bound?.[FACT])
  return [...checkDecl(bound, system, cfg), ...builtinTypeSize(bound, cfg)]
}

// ── the learned system a verdict reads ─────────────────────────────────────────────────────────
const learnedBySystem = new WeakMap()

/**
 * Issue #540 — the learned system (core/learn-tiers.mjs `learnedTiers`) the verdicts on `system`
 * read. `dna check` sets it (core/lint.mjs): an `--audit` from this run's counts, a diff or hook
 * run from the RECORDED counts (`.dna/usage.json`, `model.usage`) — so a value a commit adds
 * often enough is not made a convention by that same commit. Any other caller (`dna doctor`, the
 * backlog, `dna start`'s ignore reader, a library caller) gets the system of the model's recorded
 * counts, computed once per model.
 */
export function useLearnedSystem(system, tiers) { learnedBySystem.set(system, tiers) }
export function learnedFor(system, cfg) {
  let t = learnedBySystem.get(system)
  if (!t) { t = learnedSystem(system, cfg, system.usage ?? null); learnedBySystem.set(system, t) }
  return t
}

// ── the learned engine ─────────────────────────────────────────────────────────────────────────
function judgeLearned(d, system, cfg, tiers, readerFact) {
  const out = [...preferSemantic(d)]
  if (d.kind === 'ref') return out
  // Issue #263 — a colour argument is judged with its call, never alone
  if (!(d.kind === 'color' && d.argumentOf)) {
    const v = verdict(d, system, cfg, tiers)
    // #721 — on a closed axis (or in an old rule's scope) the finding carries its level (`CLOSED_LEVEL`,
    // set by `verdict`; core/lint.mjs raises it to that); a near miss there at error is never held
    // back as "not a confident block" (off the closed system is drift)
    if (v.finding) out.push(v.finding.rule === NEAR_MISS && v.finding[CLOSED_LEVEL] !== 'error' ? withBlockPolicy(v.finding, d, readerFact, cfg) : v.finding)
    // #697 — `raw-value` is off by default: off, it is not asked, and the value gets the form checks
    // as before #694 (a rule that is off never hides another rule's finding)
    else if (v.legal) { const raw = rawValueOn(cfg) ? rawValue(d, tiers, cfg) : null; out.push(...(raw ? [raw] : formChecks(d))) }
  }
  out.push(...typographyRole(d, cfg))
  return out
}

// Issue #658 (core/block-policy.mjs) — a near miss dna is not confident blocks no one: marked here,
// the one place, and held at warn where core/lint.mjs sets its level. #643 — nor does a confident
// one the recorded usage shows often (`FREQUENT_USE`, set by `verdictFinding`)
function withBlockPolicy(finding, d, readerFact, cfg) {
  const why = nearMissPolicy(d, readerFact, readBlockPolicy(cfg?.rules).block, finding[FREQUENT_USE])
  return why ? { ...finding, [BLOCK_POLICY]: why } : finding
}

/** #697 — whether the config runs `raw-value` (off by default; `"rules": { "raw-value": "warn" }` opts in). */
function rawValueOn(cfg) {
  const s = cfg?.rules?.[RAW_VALUE]?.severity
  return s === 'warn' || s === 'error'
}

/**
 * Issue #643 (ADR-0006 §2) — a near miss with a DECLARED value within the near-miss distance that the
 * recorded usage (`.dna/usage.json`, core/learn-tiers.mjs `recordedOf`: never this run's own counts,
 * so a change cannot make its own value frequent) shows at least `FREQUENT_NEAR_MISS.uses` times in
 * at least `.files` files: `{ uses, files, near }` (`near`: that declared value), else null. #702 —
 * the declared value need not be the closest target: when a convention is nearer (`v.near`), the
 * declared one in range is `v.nearDeclared`, and it may be another theme's (#4). A near miss with only a convention in range is not one:
 * a value that frequent would be a convention itself unless a declared value kept it out.
 */
function frequentUse(kind, value, v, tiers) {
  const declared = v.near?.tier === 'declared' ? v.near : v.nearDeclared
  if (!declared || typeof tiers?.recordedOf !== 'function') return null
  const c = tiers.recordedOf(kind, value)
  return c && c.uses >= FREQUENT_NEAR_MISS.uses && c.files >= FREQUENT_NEAR_MISS.files ? { uses: c.uses, files: c.files, near: declared.value } : null
}

const round6 = (n) => Number(n.toFixed(6))
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const WHY = '--why "…"'

/**
 * Issue #540 — THE verdict: one bound fact against the learned system (`tiers`) → `{ legal: true }`,
 * `{ finding }`, or `{}` (no value to judge: a token reference, a token class, a value not read).
 * The value is read on its axis as the tiers group it (core/learn-tiers.mjs `verdictOf`): a
 * length as px (spacing by its magnitude), a colour literal by its value, a framework colour by
 * the name its class gives it, a font list by its primary family.
 *
 * What a finding says that moves with the system (the value it is near, the counts) rides beside
 * `value` (data: the log, the ledger, an ignore's record — #367's rule), on the printed line
 * (`SHOWN_VALUE`) and, for a near miss, as `nearMatch`; `value` names the value and the command
 * that keeps it.
 */
export function verdict(d, system, cfg, tiers) {
  // #721 — the level the fact's finding carries (core/closed-axes.mjs), when one applies
  const ctx = { level: null }
  const v = verdictOf(d, system, cfg, tiers, ctx)
  return v.finding && ctx.level ? { ...v, finding: { ...v.finding, [CLOSED_LEVEL]: maxLevel(v.finding[CLOSED_LEVEL], ctx.level) } } : v
}
function verdictOf(d, system, cfg, tiers, ctx) {
  const L = d[BOUND]
  const legal = { legal: true }
  let kind, value, label, keep, grid = null, byName = null
  // #721 — on a CLOSED axis (core/closed-axes.mjs) a framework default is not declared (`own`), and
  // a value the framework names (`frameworkNamed`) is legal by the project's declaration or adoption
  // only, never by usage alone (a convention). In an old rule's narrower SCOPE (arbitrary-values: an
  // arbitrary literal; off-grid-spacing: a spacing value off the grid; prefer-scale-step: a
  // stylesheet's spacing off the reviewed scale) only the first holds. Either way the finding is at
  // least that level (`ctx.level`)
  const C = readClosedAxes(cfg)
  const full = C.axes.get(d.kind)?.level ?? null
  const closed = full != null
  const literal = d.isLiteral && (d.kind !== 'spacing' || d.origin !== 'decl') ? C.literal.get(d.kind) ?? null : null
  ctx.level = maxLevel(full, literal)
  const own = (rec) => !!rec && !(ctx.level && isFrameworkDefault(rec))
  let frameworkNamed = closed && isFrameworkDefault(L?.declared)
  switch (d.kind) {
    case 'spacing': {
      if (d.px == null) return {}
      const at = Math.abs(d.px)
      // off-grid-spacing judged against the grid the project records (the identity's, else `scale`),
      // as the old engine did; a value off it is not kept by a framework step nor by an inferred grid
      let offGridHere = false
      if (C.offGrid || C.offScale) {
        const g = recordedGridPx(cfg) ?? tiers.grid?.px
        if (C.offGrid && g > 0 && !Number.isInteger(round6(at / g))) { ctx.level = maxLevel(ctx.level, C.offGrid); offGridHere = true }
        if (C.offScale && d.origin === 'decl' && cfg.offGridSpacingMode === 'scale' && cfg.offGridSpacingScale && !cfg.offGridSpacingScale.has(at)) ctx.level = maxLevel(ctx.level, C.offScale)
      }
      // a step the system declares by the class's name (`p-3`), zero, and the rule's exceptions
      // (`off-grid-spacing.exceptions`, default 0, 1, 2) are legal whatever the tiers say
      if (own(L.declared) || at === 0 || cfg.offGridSpacingExceptions?.has(at)) return legal
      kind = 'spacing'; value = `${at}px`
      label = d.isLiteral ? d.raw : `${d.raw} (${d.px}px)`
      keep = `dna allow spacing ${at} ${WHY}`
      const scaleMode = cfg.offGridSpacingMode === 'scale' && !!cfg.offGridSpacingScale
      if (scaleMode && cfg.offGridSpacingScale.has(at)) return legal
      // ADR-0006 §3 — off-grid-spacing is a case of the verdict against the INFERRED grid: a
      // multiple of the grid is on the system (outside a reviewed scale, which is narrower)
      // #721 review — not an arbitrary literal in arbitrary-values' scope: that rule never let the
      // grid keep one (only a value the project holds: declared, adopted, or here a convention)
      if (!scaleMode && tiers.grid?.px > 0 && !literal && !offGridHere) {
        grid = tiers.grid.px
        if (Number.isInteger(round6(at / grid))) return legal
      }
      break
    }
    case 'fontSize': {
      if (d.px == null || d.isToken) return {}
      if (own(L.declared)) return legal
      kind = 'fontSize'; value = `${d.px}px`
      if (closed && d.isBuiltin) {
        // #721 — a built-in size on a closed axis: the framework's, not the project's — except in
        // the files that ARE the type primitives (typography-role's allowFiles, as the old engine's
        // builtin-type-size read them)
        frameworkNamed = true
        if (inTypePrimitives(d.file, cfg)) return legal
        // #754 — nor is it the project's because one of its own type tokens holds the same px: the
        // finding names that token. Only where the px is the framework's default for the name: a
        // guessed one (no default read, or the project declares the name with a value dna does not
        // read) accuses nothing, and is judged below as before
        if (isFrameworkDefault(L.declared) && !L.declared.valueUnread && tiers.declaredOwn?.(kind, value) && !typeSizeAllowed(cfg, d.px)) return builtinSizeFinding(d, typeTokensAt(system, cfg, d.px))
      }
      label = d.isLiteral ? d.raw : `${d.raw} (${d.px}px)`
      keep = `dna allow type ${d.px} ${WHY}`
      // Review of #540 — a built-in size class the system does not declare by name (`text-sm` with
      // a preset whose theme is not read, or the scale replaced): its px is the framework's
      // DEFAULT, a guess, and the counts hold the class by its NAME (the reader's fact is the
      // reference it is). Legal when that name is a convention; judged by the guessed px
      // otherwise, but never a near miss by it — a guess may legalise a value, never accuse it
      if (d.isBuiltin && d.builtinName != null) {
        byName = tiers.verdictOf('ref', d.builtinName)
        if (byName.tier !== 'suspect' && !(frameworkNamed && byName.tier === 'convention')) return legal
      }
      break
    }
    case 'radius': {
      if (L.radiusIdiom || d.px === 0) return legal
      if (d.px == null && d.radiusPct == null) return {}
      kind = 'radius'; value = d.px != null ? `${d.px}px` : `${d.radiusPct}%`
      label = d.raw
      keep = d.px != null ? `dna allow radius ${d.px} --as <name> ${WHY}` : null
      break
    }
    case 'color': {
      if (d.isToken) return {}
      if (d.family) {
        // a framework colour: legal when the system declares it by name (#537) or the project
        // allows its family (`dna allow family`, `allowedFamilies`)
        if (own(L.declared) || cfg.allowedFamilies?.has(d.family)) return legal
        if (closed) frameworkNamed = true // #721: a stock family's class is the framework's colour
        kind = 'color'; value = L.name ?? d.family
        // #721 review — on a closed palette, allow the family (allowedFamilies is that palette's
        // list); on an open one, the colour alone: allowing a family would close the palette
        keep = closed ? `dna allow family ${d.family} ${WHY}` : `dna allow color <value> --as ${L.name ?? d.family} ${WHY}`
      } else if (d.isLiteral && d.hex) {
        kind = 'color'; value = d.hex
        keep = `dna allow color ${d.hex} --as <name> ${WHY}`
      } else return {}
      label = d.raw
      break
    }
    case 'fontFamily': {
      // judged where the old rule judged (the identity has a `fonts` block): the PRIMARY family
      // only, never one reached through `var(--x)` (that declaration is its own item)
      const p = L.primaryFamily
      if (!system.fontFamilies || p?.family == null || p.via != null) return {}
      if (L.familyDeclared) return legal
      kind = 'fontFamily'; value = /[,"']/.test(p.family) ? JSON.stringify(p.family) : p.family
      label = `${d.raw} → "${p.family}"`
      keep = `dna allow font ${JSON.stringify(p.family)} ${WHY}`
      break
    }
    default: return {}
  }
  let v = tiers.verdictOf(kind, value, ownThemesOf(d, system))
  if (byName && v.tier === 'suspect') v = { tier: 'suspect', uses: byName.uses, files: byName.files } // counted by its name, near nothing
  // a framework colour's NAME is not the CSS keyword it may spell (`bg-white` where the project's
  // palette is replaced makes no colour): only the system declaring it, or a convention, keeps it
  if (d.family && v.tier === 'declared' && v.declaredBy === 'keyword') return verdictFinding(label, keep, { tier: 'suspect', uses: v.uses, files: v.files }, tiers, grid)
  // #721 — on a closed axis a value the framework names is not made legal by usage: a convention of
  // it is a suspect (counted by its name, near nothing — the framework's value is no near-miss target)
  if (frameworkNamed && v.tier === 'convention') return verdictFinding(label, keep, { tier: 'suspect', uses: v.uses, files: v.files, closedFrameworkValue: true }, tiers, grid)
  // #721 review — where a framework default makes nothing legal (`ctx.level`), a value only a
  // framework default declares is not legal BY that declaration: its usage is tiered as if it were
  // not declared — used often enough (`conventionMinUses` in `conventionMinFiles` files, with a
  // convention tier) it is the project's convention, legal; otherwise judged as not declared, near
  // nothing. (Its own declaration is exact, so it is no near miss of a neighbouring step.)
  if (ctx.level && v.tier === 'declared' && v.declaredBy === 'default' && !tiers.declaredOwn?.(kind, value)) {
    if (!frameworkNamed && tiers.conventionTier && v.uses >= tiers.limits.N && v.files >= tiers.limits.M) return legal
    return verdictFinding(label, keep, { tier: 'suspect', uses: v.uses, files: v.files, closedFrameworkValue: true }, tiers, grid)
  }
  if (v.tier !== 'suspect') return legal
  return verdictFinding(label, keep, frameworkNamed && !v.near ? { ...v, closedFrameworkValue: true } : v, tiers, grid, frequentUse(kind, value, v, tiers))
}

/**
 * Issue #694 — `raw-value` (warn; off by default since #697, `rawValueOn`): drift the old engine caught that the learned verdict makes legal,
 * because the project uses the value often enough for a convention. Two shapes, both legal only as
 * a CONVENTION (never a declared, adopted or zero value, never one legal by the grid alone):
 *   1. a raw length (spacing, type size, radius) written in a CSS Module's declaration
 *      (`*.module.css`, `.scss`, `.sass`, `.less`, `.pcss`), on an axis whose token scale the
 *      project declares (at least 3 distinct non-zero declared steps, core/learn-tiers.mjs `scaleSteps`):
 *      `gap: 0.2rem` where the app's spacing comes from its tokens;
 *   2. a translucent colour literal anywhere whose opaque colour is a colour the system declares
 *      (core/learn-tiers.mjs `declaredColour`, core/token-lookup.mjs `translucentParts`; never alpha 0, never a
 *      grey/white/black base): `rgba(255, 55, 199, 0.1)` where `#ff37c7`
 *      is a brand token — the brand colour written raw instead of through its token.
 * Never an error by default (the config may raise it); `dna allow` makes the value declared, and
 * then it is not raised. Null when neither applies.
 */
const CSS_MODULE_RE = /\.module\.(?:css|scss|sass|less|pcss)$/i
const AXIS_WORD = { spacing: 'spacing', fontSize: 'type', radius: 'radius' }
function rawValue(d, tiers, cfg) {
  const L = d[BOUND]
  if (!d.isLiteral || L?.declared || typeof tiers?.scaleSteps !== 'function') return null
  if (d.kind === 'spacing' || d.kind === 'fontSize' || d.kind === 'radius') {
    if (d.origin !== 'decl' || d.px == null || d.px === 0 || typeof d.file !== 'string' || !CSS_MODULE_RE.test(d.file)) return null
    if (d.kind === 'radius' && L?.radiusIdiom) return null
    const steps = tiers.scaleSteps(d.kind)
    if (steps < 3) return null
    const at = d.kind === 'spacing' ? Math.abs(d.px) : d.px
    if (d.kind === 'spacing' && cfg?.offGridSpacingExceptions?.has(at)) return null // the rule's exceptions are legal whatever the tiers say
    if (tiers.verdictOf(d.kind, `${at}px`).tier !== 'convention') return null
    const label = d.raw
    const keep = d.kind === 'radius' ? `dna allow radius ${at} --as <name> ${WHY}` : `dna allow ${AXIS_WORD[d.kind]} ${at} ${WHY}`
    const value = `${label} → raw value in a CSS Module: legal only as a convention of this project, not one of the ${steps} ${AXIS_WORD[d.kind]} steps it declares; use the token, or to keep it: ${keep}`
    return { rule: RAW_VALUE, value }
  }
  if (d.kind === 'color' && d.hex && !d.family && !d.argumentOf) {
    const decl = tiers.declaredColour(d.hex) // core/learn-tiers.mjs: the declared colour a translucent one is written from
    if (!decl) return null
    if (tiers.verdictOf('color', d.hex).tier !== 'convention') return null
    const value = `${d.raw} → raw value: the declared colour ${decl.value} written as a literal with an alpha, legal only as a convention; derive it from the colour's token, or to keep it: dna allow color ${d.hex} --as <name> ${WHY}`
    return { rule: RAW_VALUE, value }
  }
  return null
}

// #721 — the files typography-role's allowFiles names (the type primitives), as core/builtin-type-size.mjs reads them
function inTypePrimitives(file, cfg) {
  const allow = cfg?.typographyAllow
  return typeof file === 'string' && Array.isArray(allow) && allow.some((p) => file === p || file.startsWith(p + '/'))
}

// #754 — whether `dna allow type <px>` keeps the size (for this file: `cfg` is the file's, #692): an
// adoption is a recorded decision about the size, and the command an unusual size's finding offers
const typeSizeAllowed = (cfg, px) => Object.entries(cfg?.identity?.type ?? {}).some(([n, at]) => at === px && cfg.identity.typeEntries?.[n]?.from === 'dna allow')

// #754 — the project's type tokens of `px`, by name in code-unit order (as core/token-lookup.mjs
// `tokenHolders`): the names a type class resolves to (core/bind.mjs), the ones a theme declares and
// the identity does not record yet included; never a name dna made up for a size it only saw used
const typeTokensAt = (system, cfg, px) => [...(system.fontTokens ?? [])].filter(([n, at]) => at === px && !(system.declaredFontTokens?.get(n) !== px && observedOnly(cfg?.identity, `scales.type.${n}`))).map(([n]) => n).sort()

// #754 — a built-in size class on a closed type axis, at a px the project's own type scale holds. No
// `dna allow` command: the project declares the size already, and what is off the system is the class
function builtinSizeFinding(d, names) {
  const value = `${d.raw} (${d.px}px) → unusual value`
  // the token names are identity text: escaped on the printed line (#322), the one place this finding shows them
  const f = namedFinding(UNUSUAL, (n) => `${value}; use ${names.length > 1 ? `one of your type tokens (${holderList(n, names)})` : names.length ? `the "${n(names[0])}" type token` : 'a type token from your scale'} instead (a framework default, which the config does not take as the project's own here (a closed axis, or an old-engine rule it turns on): your type scale holds ${d.px}px, and only a size name the project declares is legal)`)
  return { finding: { rule: UNUSUAL, value, [SHOWN_VALUE]: f[SHOWN_VALUE] ?? f.value } }
}

// #588 — the file's own theme (core/theme-scope.mjs), when the system read any TS/JS theme object;
// otherwise no scope (every declared value is a target, as before)
const scopeBySystem = new WeakMap()
function ownThemesOf(d, system) {
  const themes = system.tsThemes?.themes
  if (!themes?.length || typeof d.file !== 'string') return undefined
  let scope = scopeBySystem.get(system)
  if (!scope) { scope = themeScope(themes.map((t) => t.file)); scopeBySystem.set(system, scope) }
  return { ownThemes: scope(d.file) }
}

function verdictFinding(label, keep, v, tiers, grid, frequent = null) {
  const keepText = keep ? `; to keep it: ${keep}` : ''
  if (v.near) {
    const hint = `did you mean ${v.near.value}? ${v.near.unit === 'ΔE' ? `ΔE ${v.near.distance.toFixed(1)}` : `${v.near.distance}px`} from the ${v.near.tier} value ${v.near.value}`
    const finding = { rule: NEAR_MISS, value: `${label} → off-system near-miss${keepText}`, ...(keep ? { [KEEP_COMMAND]: keep } : {}) }
    // #643 — how often the recorded usage shows it (core/block-policy.mjs decides what that changes)
    return { finding: { ...finding, nearMatch: hint, [SHOWN_VALUE]: `${finding.value} (${hint})`, ...(frequent ? { [FREQUENT_USE]: frequent } : {}) } }
  }
  const counted = v.uses ? `${plural(v.uses, 'use')} in ${plural(v.files, 'file')}` : 'not in the counts'
  // #588 rule 2 — near only another theme's value: named, never meant (per-theme scope is M5, #363)
  const o = v.nearOtherTheme
  // used often enough for a convention, yet kept out of the tier by that value (the tiers are the
  // whole project's, core/learn-tiers.mjs): said so, never "a convention needs N uses"
  const keptOut = o && v.uses >= tiers.limits.N && v.files >= tiers.limits.M
  const why = v.closedFrameworkValue
    ? `a framework default, which the config does not take as the project's own here (a closed axis, or an old-engine rule it turns on): legal only when the project declares or adopts it, never by use alone; ${counted}`
    : !tiers.conventionTier
    ? `not declared, and there is no convention tier (${tiers.reason === 'small-repo' ? 'a small repo' : 'no usage counts'}): only declared values are legal`
    : keptOut
      ? `neither declared nor a convention: ${counted}, enough for a convention, but kept out of the convention tier by the declared value near it`
      : `neither declared nor a convention: ${counted}; a convention needs ${plural(tiers.limits.N, 'use')} in ${plural(tiers.limits.M, 'file')}`
  const off = grid ? `; off the ${grid}px grid` : ''
  const other = o ? `; ${o.unit === 'ΔE' ? `ΔE ${o.distance.toFixed(1)}` : `${o.distance}px`} from ${o.value}, declared only by ${o.themes.length === 1 ? 'the theme' : 'the themes'} ${o.themes.join(', ')}, not this file's own theme — a warning until themes are scoped` : ''
  const finding = { rule: UNUSUAL, value: `${label} → unusual value${keepText}`, ...(keep ? { [KEEP_COMMAND]: keep } : {}) }
  return { finding: { ...finding, [SHOWN_VALUE]: `${finding.value} (${why}${off}${other})` } }
}
