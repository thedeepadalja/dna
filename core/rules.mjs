/**
 * Generic rules. Input: one bound IR declaration + config. No source syntax,
 * no framework, no filenames. "#4A90D9 is not in the palette" is decided here and is
 * true whether it arrived from bg-[#4A90D9], color:#4A90D9, or a styled-component.
 *
 * origin matters for literals: a Tailwind class literal (p-[14px]) is ALWAYS a
 * violation — the scale utilities exist, use them. A CSS declaration literal is how
 * plain CSS expresses values at all, so it validates against the identity instead:
 * spacing on the grid pass by default (opt-in scale-membership per #131), font sizes
 * and radius (#135) in a membership pass, off-identity fails either way.
 *
 * Issue #536 (M3) — the declaration is bound (core/bind.mjs, by core/judge.mjs): which token a
 * literal matches and whether the token a reference names is a primitive are read off its
 * `BOUND` (core/fact.mjs), never looked up here; so are a class's variants. The rules still read
 * `raw` and `origin` where they print them.
 */
import { escapeInvisible } from './identity.mjs'
import { colourHint, lengthHint, allowCommand, allowScope } from './near-match.mjs'
import { BOUND } from './fact.mjs'

/** #291 — `md:-m-[0px]` → `md:m-0`: the arbitrary zero as the plain utility, the variants kept
 *  byte for byte (#481: split by the one variant stripper, so `data-[x]:-m-[0px]` → `data-[x]:m-0`).
 *  #536 — the reader split them; the bound fact carries them (`variants`, '' for none). */
function plainZero(raw, variants) {
  // #487 — an important modifier stays: `!m-[0px]` → `!m-0`, `m-[0px]!` → `m-0!`
  const rest = String(raw).slice(variants.length).replace(/\[[^\]]*\](!?)$/, '0$1')
  return variants + rest.replace(/^(!?)-/, '$1')
}

/**
 * Issue #322 — a finding that NAMES an identity token (`use your "gutter" spacing step`). The
 * name is identity text: printed for reading, an invisible character in it is escaped
 * (`\u200b`). `value` keeps the real text — it is data (`--json`, MCP, the log) — and the
 * printed line rides under this Symbol, present only when it differs. Everything else in a
 * finding is source text (the class, the value as written) and is printed as written.
 * `render(n)` builds the message with `n` applied to each identity name.
 */
export const SHOWN_VALUE = Symbol('shownValue')
/**
 * Issue #494 — what a lint finding is about, for `dna check --json` and `dna_check` (`kind`):
 * the IR item's kind for a declaration finding (color, spacing, fontSize, radius, fontFamily,
 * ref), else `token` (ghost-tokens), `class` (a utility-class rule) or `ignore-comment`
 * (ds-lint-ignore-syntax). A Symbol like `SHOWN_VALUE`, so the log and the ledger are unchanged.
 */
export const FINDING_KIND = Symbol('findingKind')
export function namedFinding(rule, render) {
  const value = render((x) => x), shown = render((x) => (x == null ? x : escapeInvisible(x)))
  return shown === value ? { rule, value } : { rule, value, [SHOWN_VALUE]: shown }
}

/**
 * Issue #367 — a finding that already fires for a value near a token gets a hint naming it
 * (`nearest token: border-info, ΔE 0.9`, `nearest spacing step: 12px`; core/near-match.mjs).
 * The finding is otherwise as it was: the same rule, the same severity, the same `value`
 * (data — the log, the decisions ledger and `--json` read it, and a hint that moves with the
 * palette must not change what an ignore decision records). The hint rides beside it as
 * `nearMatch`, and the printed line (`SHOWN_VALUE`) ends with it in brackets. No hint → the
 * finding object returned unchanged.
 */
function withNear(finding, hint, allow = null) {
  const plain = hint((x) => x)
  // #666 — the line ends with the other way forward too: `or dna allow <axis> <value> --why …`,
  // the exception recorded; the value is quoted for a shell. No safe command → the line is as it was.
  const cmd = allow ? allowCommand(allow[0], allow[1]) : null
  if (!plain && !cmd) return finding
  const shown = plain ? hint((x) => (x == null ? x : escapeInvisible(x))) : ''
  const note = `${shown}${shown && cmd ? '; ' : ''}${cmd ? `or ${cmd}${allowScope(allow[0], allow[1]) ? ` — ${allowScope(allow[0], allow[1])}` : ''}` : ''}`
  return { ...finding, ...(plain ? { nearMatch: plain } : {}), [SHOWN_VALUE]: `${finding[SHOWN_VALUE] ?? finding.value} (${note})` }
}

/** #408 — how many holders a "use one of your …" message lists before counting the rest; the one
 *  limit and the one wording for colour (#314), type, radius and spacing. */
const HOLDER_CAP = 5
export const holderList = (n, holders) => `${holders.slice(0, HOLDER_CAP).map((h) => `"${n(h)}"`).join(', ')}${holders.length > HOLDER_CAP ? ` … and ${holders.length - HOLDER_CAP} more` : ''}`

// nearest declared scale step to a given px value — used only for prefer-scale-step's
// message (naming what to swap to), never for the pass/fail decision itself.
function nearestScaleStep(px, scaleSet) {
  let best = null, bestDiff = Infinity
  for (const s of scaleSet) {
    const diff = Math.abs(s - px)
    if (diff < bestDiff) { bestDiff = diff; best = s }
  }
  return best
}

// Issue #282 — the spacing conformance tests, in one place: `checkDecl` below decides
// findings with them, and the unreviewed-values backlog (core/backlog.mjs) asks the same
// functions whether a recorded value is one this project's own rule accepts.
//   alwaysLegal — an `exceptions` value or an adopted one (see the #281 comment below)
//   onGrid      — alwaysLegal, or a multiple of the grid (`isGridMultiple`)
//   onScale     — the CLASS-LITERAL membership test (Tailwind arbitrary/plain-numeric
//                 classes always error outright when off the declared scale in scale mode;
//                 unlike CSS declarations they never get the on-grid-but-unlisted
//                 downgrade, since a class literal bypassing the real scale utility is the
//                 thing being discouraged in the first place, not just an unlisted-but-
//                 legitimate value); `onGrid` itself outside scale mode
export const isGridMultiple = (px, model) => px % model.scale === 0
export function spacingConformance(model, cfg) {
  const alwaysLegal = (px) => px != null && (cfg.offGridSpacingExceptions?.has(Math.abs(px)) || model.spacingAdopted?.has(Math.abs(px)) || false)
  const onGrid = (px) => px != null && (alwaysLegal(px) || isGridMultiple(px, model))
  const onScale = cfg.offGridSpacingScale
    ? (px) => px != null && (alwaysLegal(px) || cfg.offGridSpacingScale.has(Math.abs(px)))
    : onGrid
  return { alwaysLegal, onGrid, onScale }
}

// ── Issue #540 — the checks both engines make in the same words, in one place ────────────────
// The ROLE checks (prefer-semantic, typography-role) and the FORM checks (a value the system
// holds as a token, written as an arbitrary class or a raw literal: prefer-token-class,
// prefer-token). The old engine's `checkDecl` calls them where it always did; the learned engine's
// verdict (core/judge.mjs) calls them for a value it finds legal. Same words, same order.

/** prefer-semantic (opt-in, default off) — using a PRIMITIVE directly in component code bypasses
 *  the role layer and makes re-theming impossible. Only activates when the identity carries
 *  inferred tiers; suggests the semantic token by resolved-value match (#540: bind's
 *  `semanticSuggestion`, by `colorKey` as #316). Flat projects: primitives is empty → this never
 *  fires, never speaks. `d.computed` (issue #218) — a value dna deliberately did not resolve, e.g.
 *  relative colour syntax. It still names the token it consumes (that is what keeps ghost-tokens
 *  honest), but the remediation this rule prints is a SWAP: "`bg-[oklch(from var(--b) …)]` → use
 *  `--semantic`" would discard the relative computation entirely, which is a worse suggestion than
 *  saying nothing. A value whose meaning is unknown gets no advice. */
export function preferSemantic(d) {
  const L = d[BOUND]
  if (d.computed || !(d.kind === 'ref' || (d.kind === 'color' && d.isToken)) || !L.primitive) return []
  const suggest = L.semanticSuggestion
  return [namedFinding('prefer-semantic', (n) => `${d.raw}${suggest ? ` → use ${n(suggest)}` : ''}`)]
}

/** typography-role — a type *token* used outside the primitive files. Enforces role (use
 *  <SectionTitle>), not just value. Path allowlist (small) instead of per-usage. */
export function typographyRole(d, cfg) {
  return d.kind === 'fontSize' && d.isToken && !cfg.typographyAllow.some((p) => d.file === p || d.file.startsWith(p + '/'))
    ? [{ rule: 'typography-role', value: d.raw }]
    : []
}

const mag = (px) => Math.abs(px)
// Issue #250 — name the step when the identity gives it a human-chosen name (`dna allow spacing
// <px> --as <name>`), as the type and radius messages do. #408 — every name the step has: one
// keeps the wording byte for byte, several are listed.
const spacingTokenClass = (d, L) => {
  const names = L.spacingNames
  return namedFinding('prefer-token-class', (n) => `${d.raw} → use ${names.length > 1 ? `one of your ${mag(d.px)}px spacing steps (${holderList(n, names)})` : names.length ? `your "${n(names[0])}" spacing step (${mag(d.px)}px)` : `your ${mag(d.px)}px spacing step`} instead of the arbitrary class`)
}
const spacingZeroClass = (d, L) => ({ rule: 'prefer-token-class', value: `${d.raw} → use the plain zero utility (${plainZero(d.raw, L.variants ?? '')}) instead of the arbitrary class` })
const typeTokenClass = (d, L) => {
  const names = L.typeNames // #408 — every type token at the size
  return namedFinding('prefer-token-class', (n) => `${d.raw} → use ${names.length > 1 ? `one of your type tokens (${holderList(n, names)})` : names.length ? `the "${n(names[0])}" type token` : `your ${d.px}px type-scale step`} instead of the arbitrary class`)
}
// #298 — an arbitrary ZERO radius class (`rounded-[0px]`) is `m-[0px]`'s case
const radiusZeroClass = (d) => ({ rule: 'prefer-token-class', value: `${d.raw} → use the plain zero utility (${String(d.raw).replace(/\[[^\]]*\](!?)$/, 'none$1')}) instead of the arbitrary class` })
const radiusTokenClass = (d, L) => {
  const names = L.radiusNames // #408 — every radius token at the size
  return namedFinding('prefer-token-class', (n) => `${d.raw} → use ${names.length > 1 ? `one of your radius tokens (${holderList(n, names)})` : names.length ? `the "${n(names[0])}" radius token` : `your ${d.px}px radius step`} instead of the arbitrary class`)
}
// a colour literal that IS a palette value: `prefer-token` for a CSS declaration (opt-in), else
// `prefer-token-class`. #314 — name EVERY palette token holding the value, in `dna resolve`'s
// order. One holder keeps the original wording byte for byte. The list is capped; the rest is counted.
const paletteForm = (d, L) => {
  if (d.origin === 'decl') return { rule: 'prefer-token', value: d.raw }
  const holders = L.paletteHolders
  const single = holders[0] ?? L.paletteName
  return namedFinding('prefer-token-class', (n) => {
    const which = holders.length > 1
      ? `one of your palette tokens (${holderList(n, holders)})`
      : single ? `your "${n(single)}" palette token` : 'the matching palette token'
    return `${d.raw} → use ${which} instead of the arbitrary class`
  })
}

/**
 * Issue #540 — the FORM checks for a value the learned engine found legal (ADR-0006 §3 (4)): an
 * arbitrary class whose value a token of the system holds, or a raw colour literal that is a
 * palette value. Style nudges, never drift: a legal value with no token holding it says nothing.
 * The same findings, in the same words, the old engine raises for these (`checkDecl`).
 */
export function formChecks(d) {
  const L = d[BOUND]
  if (d.kind === 'spacing' && d.isLiteral && d.origin !== 'decl') {
    if (L.spacingHeld) return [spacingTokenClass(d, L)]
    if (d.px === 0) return [spacingZeroClass(d, L)]
  }
  if (d.kind === 'fontSize' && d.isLiteral && d.origin !== 'decl' && L.typeHeld) return [typeTokenClass(d, L)]
  if (d.kind === 'radius' && d.isLiteral && d.origin !== 'decl' && !L.radiusIdiom) {
    if (d.px === 0) return [radiusZeroClass(d)]
    if (L.radiusScaleHas) return [radiusTokenClass(d, L)]
  }
  if (d.kind === 'color' && d.isLiteral && d.hex && !d.argumentOf && L.paletteValue != null) return [paletteForm(d, L)]
  return []
}

export function checkDecl(d, model, cfg) {
  const out = []
  const L = d[BOUND] // #536 — what bind resolved about the value (core/bind.mjs `Bound`)
  // Issue #281 — two kinds of spacing value are legal whatever the grid or the scale says,
  // in every position (a CSS declaration, each value of a multi-value one, a scale class):
  //   - the rule's `exceptions` (default 0, 1 and 2: hairlines and the half-step), a rule
  //     option like `mode` — `"exceptions": []` restores strict divisibility;
  //   - a value the project adopted itself with `dna allow spacing <px>`
  //     (`model.spacingAdopted`). That command is the step every off-grid finding names,
  //     so it has to be what makes the value legal — in grid mode too, where the
  //     `scales.spacingScale` array it also writes is not otherwise read.
  // Both are matched on the MAGNITUDE: `margin: -1px` is the same hairline as `1px`, and
  // `dna allow spacing 10` (the command takes no negative) settles `-10px` as well.
  const mag = (px) => Math.abs(px)
  const { alwaysLegal, onGrid, onScale } = spacingConformance(model, cfg)
  // The explicit way to keep an off-grid value, named on the finding: dna only detects,
  // and whether 13px is a mistake or a decision is the project's call, not the tool's.
  // An on-grid value can only be a finding in scale mode (a scale class off the scale).
  const keepHint = (px) => ` → ${onGrid(px) ? 'not a reviewed scale step' : `not a multiple of ${model.scale}`}; to keep it: dna allow spacing ${Math.abs(px)} --why "…"`
  // off-grid-spacing: default mode ("grid", or unset) checks divisibility only — a
  // value like 44px passes at grid=4 even if it was never in the declared scale.
  // Opt-in `mode: "scale"` instead requires exact membership in a declared scale array
  // (rule-config override, else identity's `scales.spacingScale` — see lint.mjs's
  // precedence comment). `mode: "scale"` is active only when both the mode AND a
  // resolved scale array are present (`scaleModeActive`) — a half-configured opt-in
  // (mode set, no array resolved from any source) falls back to pure grid behaviour, so
  // it never silently goes permissive OR silently starts flagging everything.
  const scaleModeActive = cfg.offGridSpacingMode === 'scale' && !!cfg.offGridSpacingScale
  // issue #131 — `prefer-scale-step`: in scale mode, a value that IS on-grid (passes the
  // ordinary divisibility check) but is NOT a member of the reviewed/promoted scale
  // array downgrades from the hard `off-grid-spacing` error to a `prefer-scale-step`
  // warning naming the nearest listed step — distinct from a genuinely OFF-grid value,
  // which still hits `off-grid-spacing` unchanged (checked first, below). Outside scale
  // mode this never fires: `spacingDeclViolation` reduces to the exact same
  // `!onGrid(px)` check that shipped before this issue, so default behaviour (`mode`
  // absent or `"grid"`) is byte-identical.
  // #367 — the near-match hint (`withNear`): the steps the rule that fired would accept
  // #459 — and the value of the grid that rule uses that is nearest, when that is not the step named:
  // a step of the scale in scale mode (labelled "on-scale"), else a multiple of the grid ("on-grid");
  // only a value the rule accepts, never zero (no step, #281). `nearest(at)` is EVERY accepted
  // candidate at the least distance (rounded as the steps' are), ascending.
  const gridNearest = (scale, accept) => ({
    label: scale ? 'on-scale' : 'on-grid',
    nearest: (at) => {
      let cands
      if (scale) cands = [...scale].filter((c) => c > 0)
      else if (model.scale > 0) { const lo = Math.max(1, Math.floor(at / model.scale)), r = (k) => Number((k * model.scale).toFixed(6)); cands = [r(lo), r(lo + 1)] }
      else return []
      const d = (c) => Number(Math.abs(c - at).toFixed(6))
      const ok = cands.filter((c) => accept(c))
      const min = Math.min(...ok.map(d))
      return ok.filter((c) => d(c) === min).sort((x, y) => x - y)
    },
  })
  const near = (axis, px, accept, scale = null) => (n) => lengthHint(model, cfg, axis, px, accept, n, axis === 'spacing' ? gridNearest(scale, accept) : null)
  // the steps a CSS declaration may hold — what `spacingDeclViolation` itself lets through
  // (in scale mode, an on-grid step outside the scale is a prefer-scale-step, so not named)
  const declAccepts = (s) => onGrid(s) && (!scaleModeActive || cfg.offGridSpacingScale.has(mag(s)) || alwaysLegal(s))
  const spacingDeclViolation = (px, rawLabel) => {
    if (px == null) return null
    if (!onGrid(px)) return withNear({ rule: 'off-grid-spacing', value: `${rawLabel}${keepHint(px)}` }, near('spacing', px, declAccepts, scaleModeActive ? cfg.offGridSpacingScale : null))
    if (scaleModeActive && !cfg.offGridSpacingScale.has(mag(px)) && !alwaysLegal(px)) {
      const nearest = nearestScaleStep(mag(px), cfg.offGridSpacingScale)
      return { rule: 'prefer-scale-step', value: `${rawLabel} → on-grid but not a reviewed scale step${nearest != null ? ` (nearest: ${nearest}px)` : ''}` }
    }
    return null
  }
  out.push(...preferSemantic(d)) // prefer-semantic (opt-in): a primitive used directly
  if (d.kind === 'ref') return out // refs carry no value to check beyond tier
  // font-family-allowlist (issue #284) — MEMBERSHIP in the identity's `fonts` block, on
  // the PRIMARY family only (core/fonts.mjs): the first name of the stack that is not a
  // generic. Fallbacks are never judged. A family reached through `var(--x)` is written in
  // that property's declaration, which is its own item (`fontPropItem`, added by the
  // caller) — so the reference is never a finding, and an unresolvable one says nothing.
  // Inert without the block (`model.fontFamilies` is null, and no such item is emitted).
  if (d.kind === 'fontFamily') {
    const p = L.primaryFamily // #536 — read by bind, through the system's font properties
    if (model.fontFamilies && p?.family != null && p.via == null && !L.familyDeclared)
      out.push({ rule: 'font-family-allowlist', value: `${d.raw} → "${p.family}" is not one of your font families; to keep it: dna allow font ${JSON.stringify(p.family)} --why "…"` })
    return out
  }
  // spacing — class literals are always flagged (Tailwind gives you the scale utilities;
  // an arbitrary p-[Npx] bypasses them on purpose). CSS decls validate against the grid.
  // EXCEPTION (#123, extended by #127, #129): a class-literal whose px IS an
  // identity-declared spacing step — `model.spacingScale` (the explicit, promoted
  // array, not mere grid divisibility), `model.declaredScale` (#124's CSS
  // custom-property length source), OR `model.spacingObserved` (#129: the review-only
  // usage candidates `dna start` writes but doesn't itself enforce) — is downgraded
  // from `arbitrary-values` to `prefer-token-class`, naming the real step. The identity
  // already carries this exact value from ANY of the three sources — promoted or merely
  // observed once — so the class form just needs to be swapped for the token, not
  // banned outright; this is the same "matched on first observation, no promotion
  // required" treatment color already gets via its unified palette (#111/#115). A value
  // present in none of the three still errors — see the general "no artifact without
  // behaviour" guard this issue exists to satisfy: the downgrade only fires for values
  // the identity genuinely carries somewhere, so removing a value from every source
  // makes the class an error again.
  if (d.kind === 'spacing') {
    if (d.isLiteral) {
      // d.origin === 'decl' here is always a real CSS declaration (core/css-values.mjs marks
      // every CSS-decl spacing match isLiteral: true) — this is the ONLY branch
      // prefer-scale-step (#131) applies to. Tailwind CLASS usage (both this file's
      // arbitrary-literal branch below and the built-in-numeric-scale branch in the
      // `else` below) keeps its unchanged, always-hard behaviour: an arbitrary class
      // bypassing the real scale utility, or a numeric class landing off the declared
      // scale in `mode: "scale"`, stays a full error/arbitrary-values — a class literal
      // is a form choice the author made on purpose, not the same "value happens to
      // land off an unreviewed list" situation prose CSS declarations are in.
      if (d.origin === 'decl') { const v = spacingDeclViolation(d.px, d.raw); if (v) out.push(v) }
      // #281: a step is its MAGNITUDE on every identity source — `-m-[10px]` is usage of
      // the 10 step, whether the identity holds 10 as observed, adopted or declared — and
      // the message names that step (`spacing-10`, or the adopted entry's own name).
      else if (L.spacingHeld) {
        // Issue #250 — name the step when the identity gives it a human-chosen name
        // (`dna allow spacing <px> --as <name>`), as the type and radius messages do.
        // #408 — every name the step has: one keeps the wording byte for byte, several are listed.
        out.push(spacingTokenClass(d, L))
      // #281: an arbitrary ZERO (`m-[0px]`) is never an unknown value — zero is no step,
      // so the identity records none — and the plain utility says the same thing.
      // #291: the utility named keeps the class's variants and drops a minus sign, which
      // says nothing on a zero (`md:-m-[0px]` → `md:m-0`).
      } else if (d.px === 0) out.push(spacingZeroClass(d, L))
      else out.push(withNear({ rule: 'arbitrary-values', value: d.raw }, near('spacing', d.px, onScale, cfg.offGridSpacingScale ?? null), ['spacing', d.px]))
    // #537 — a scale class whose step the system declares by name (`L.declared`: the learned
    // engine's model, e.g. a framework's default steps) is legal off the grid, unless the project
    // opted into a reviewed scale (`mode: "scale"`), which is narrower than any declared default
    } else if (d.px != null && !onScale(d.px) && !(L.declared && !cfg.offGridSpacingScale)) out.push(withNear({ rule: 'off-grid-spacing', value: `${d.raw} (${d.px}px)${keepHint(d.px)}` }, near('spacing', d.px, onScale, cfg.offGridSpacingScale ?? null)))  // #666: keepHint already ends this line with the dna allow command
  }
  // fontSize — class literals always flagged; CSS decls validate against the type scale
  // (identity-fed). No scale known → any literal is flagged (conservative).
  // EXCEPTION (#123, extended by #129): a class-literal matching an identity type-scale
  // step (model.fontPx) OR a merely-observed-once usage candidate (model.fontSizeObserved,
  // #129 — same parity rationale as spacing above) downgrades to `prefer-token-class`,
  // naming the token if the identity gave it a name (observed-only values have none —
  // falls back to naming the raw px step).
  if (d.isLiteral && d.kind === 'fontSize') {
    if (d.origin === 'decl') {
      if (!L.typeScaleHas) out.push(withNear({ rule: 'arbitrary-values', value: d.raw }, near('type', d.px, null), ['type', d.px]))
    } else if (L.typeHeld) {
      out.push(typeTokenClass(d, L))
    } else out.push(withNear({ rule: 'arbitrary-values', value: d.raw }, near('type', d.px, null), ['type', d.px]))
  }
  // radius (issue #135) — MEMBERSHIP-based, like palette/scales.type, NOT the
  // grid-divisibility check (`onGrid`) spacing's default mode still uses above. Two
  // gates, either passes:
  //   1. idiom — the value's canonical label ("999px", "50%") is in model.radiusIdioms.
  //      ALWAYS legal, regardless of scale membership or origin (class or decl) — a
  //      pill/circle shape is categorically different from "a scale step," per the
  //      issue. model.radiusIdioms is never empty (identity's own list, or
  //      DEFAULT_RADIUS_IDIOMS — see model.mjs), so this gate is live even with no
  //      identity at all.
  //   2. scale membership — model.radiusScale (identity's reviewed `scales.radius`,
  //      null when never extracted/reviewed). A CSS-decl literal on the scale is legal
  //      outright; a class literal on the scale downgrades to `prefer-token-class`
  //      (same "you already own this value, just use the real token/class" treatment
  //      color/spacing/type already get) rather than being legal outright, since an
  //      arbitrary class bypassing a real scale utility is still worth flagging.
  // Neither gate passing → `arbitrary-values`, for both origins (no separate off-grid
  // rule for radius — there is no grid concept left once this is membership-based).
  if (d.isLiteral && d.kind === 'radius') {
    // canonical label — percent radii (`border-radius: 50%`, `rounded-[50%]`) carry no
    // `px` (toPx has no % support, by design — see the `radiusPct` field, core/css-values.mjs and core/dialect-tailwind.mjs);
    // matched here instead, on the same idiom label shape `dna start` writes.
    if (!L.radiusIdiom) {
      if (d.origin === 'decl') {
        // #291 — `border-radius: 0` is no step and is legal, as a zero spacing is.
        if (d.px !== 0 && !L.radiusScaleHas) out.push(withNear({ rule: 'arbitrary-values', value: d.raw }, () => '', ['radius', d.px]))
      // #298 — an arbitrary ZERO radius class (`rounded-[0px]`) is `m-[0px]`'s case: zero
      // is no step, never an unknown value, and the plain utility says the same thing.
      } else if (d.px === 0) {
        out.push(radiusZeroClass(d))
      } else if (L.radiusScaleHas) {
        out.push(radiusTokenClass(d, L))
      } else out.push(withNear({ rule: 'arbitrary-values', value: d.raw }, () => '', ['radius', d.px]))
    }
  }
  // color-family-allowlist — any non-token color: a palette family or a raw hex/rgb/hsl.
  // EXCEPT a literal that IS an identity palette value: that's the codebase's own colour
  // in the form it appeared at extraction ("these are your colors" must not become "you
  // may not use your colors"). A CSS-decl literal matching the palette is the existing,
  // opt-in-severity `prefer-token` nudge (var(--x) over the literal — a style upgrade,
  // never a first-run error). A Tailwind class-literal matching the palette is (#123) the
  // separate, warn-by-default `prefer-token-class` downgrade from a full error — same
  // underlying idea (you already own this value) but a different remediation (swap the
  // arbitrary class for the real utility/token class, not just add a CSS var), and a
  // different default severity, hence the distinct rule name instead of reusing
  // `prefer-token` outright (which defaults to `off` and would silently hide this).
  //
  // Issue #263 — one finding per literal. `rgba(#abc, .5)` reaches here as two items: the
  // call, and the hex inside it (`argumentOf` — still an item, because `dna start` observes
  // that hex and the two tools read the same set). Both used to be judged, so an
  // off-palette `rgba(#abc, .5)` was two errors on one line and took two `dna allow`s to
  // clear. The argument is now judged WITH its call: the call is the literal the author
  // wrote, the one `dna allow color` adopts and the one `dna start` names; when its hex
  // argument is not a palette colour either, the call's finding says so. An argument
  // never produces a finding of its own — so a call that IS a palette value is legal
  // whatever it holds, and one `dna allow` settles one literal.
  if (d.kind === 'color' && d.argumentOf) return out
  if (d.kind === 'color') {
    // #537 — a family colour the system declares by name (`L.declared`, the learned engine's model:
    // a framework default palette the project keeps, or its own) is the project's colour, not foreign
    if (d.family && !cfg.allowedFamilies.has(d.family)) { if (!L.declared) out.push(withNear({ rule: 'color-family-allowlist', value: d.raw }, () => '', ['family', d.family])) } // #666: the family is allowed with `dna allow family`
    else if (d.isLiteral && d.hex) {
      // #275 — `paletteValueOf`: the palette value this literal IS, its separators folded
      // (`rgba(#abc,.5)` is the adopted `rgba(#abc, .5)`)
      const held = L.paletteValue
      if (held != null) out.push(paletteForm(d, L))
      else {
        const offPalette = L.offPaletteArgs
        // #367 — with the palette tokens within ΔE2000 of it as a hint; the severity is the rule's
        out.push(withNear({ rule: 'color-family-allowlist', value: `${d.raw}${offPalette.length ? ` (argument ${offPalette.join(', ')} is not in the palette either)` : ''}` }, (n) => colourHint(model, cfg, d.hex, n), ['color', d.hex]))
      }
    }
  }
  out.push(...typographyRole(d, cfg)) // typography-role: a type token outside the primitive files
  // builtin-type-size (#164) is the old engine's alone, and names a framework's default:
  // core/builtin-type-size.mjs, which core/judge.mjs runs after these (ADR-0006 §3 removes it from
  // the learned engine, #540)
  return out
}
