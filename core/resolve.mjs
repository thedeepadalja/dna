/**
 * resolve — the proactive counterpart to `dna check` (issue #147).
 *
 * `dna check` is REACTIVE: an agent writes a raw literal pulled from a design frame
 * (`bg-[#2E7D32]`, `p-[16px]`), then the checker flags it (or downgrades it to
 * `prefer-token-class`) and it gets fixed to the real token after a round-trip.
 * `runResolve` answers the same question BEFORE the literal is written: "given this raw
 * value, what is your identity's token for it?" — so an authoring agent can write in the
 * token vocabulary first pass.
 *
 * This is pure EXPOSURE, not new computation. The value→token reverse-lookup maps this
 * reads were already built by `buildModel` (core/model.mjs) for `prefer-token-class`
 * (issues #123/#135): `paletteNameByValue` (colour→name), `fontNameByPx` (px→type name),
 * `radiusNameByPx` (px→radius name), and `spacingScale` (px membership). #408: a size held
 * by several tokens names every one (`tokenHolders`, from the `…NamesByPx` lists beside the
 * one-name maps, which other readers keep using). We reuse those
 * exact maps via the same `loadConfig`/`buildModel` path `dna check` uses — no second
 * value normalizer is hand-rolled here, so `#2E7D32`, `#2e7d32`, and the equivalent
 * `rgb(...)` all resolve identically.
 *
 * Issue #756 — a length is also looked up in the custom properties of the token sources, which are
 * named by their real names beside the identity's tokens, and a label dna generated for a size it
 * only saw used (`radius-8`) is never given as a token (core/resolve-length.mjs).
 *
 * Detector only — like everything else in dna, this answers a query and writes nothing.
 * It never reads Figma, never touches the network, never edits or generates code.
 *
 * Tri-state, never a fabricated green tick:
 *   - `resolved`     — the value IS a token; every matching axis is reported (a value
 *                      that is both a spacing step AND a radius step reports BOTH, never
 *                      silently picking one).
 *   - `not-a-token`  — a well-formed colour/length that is simply not in the identity.
 *   - `no-identity`  — no identity present (same honest state loadConfig/dna check use).
 *   - `invalid`      — the input isn't a recognizable colour or length at all.
 *
 * Issue #284 — and a font family name, against the identity's `fonts` block when it has
 * one: `dna resolve "Alpha Sans"` names the entry holding it, or says it is not a token.
 */
import { loadConfig, ConfigNotFoundError, ConfigInvalidError, NO_IDENTITY_MSG } from './lint.mjs'
import { projectWideIdentity, scopedEntries } from './allow-scope.mjs' // #692
import { buildModel, toPx, canonicalizeColor, colourHolders, tokenHolders, themeConfigSkips, themeConfigLine, CONFIG_LOAD_ERROR, CONFIG_NOT_READ, THEME_SECTION_NOT_READ } from './model.mjs'
import { isColorForm, isColorFnWithVarRef, isRelativeColorSyntax, isWellFormedRelativeColor, stripCssComments, relativeColorOriginToken, RELATIVE_COLOR_REASON } from './color-forms.mjs'
import { fontStack, fontKey } from './fonts.mjs'
import { escapeInvisible } from './identity.mjs'
import { readNearMatch, nearColours, nearSteps, declaredRoles, nearLines, closestTokens, closestLines, allowCommand, allowScope } from './near-match.mjs'
import { lengthAnswer, withoutGeneratedLabels, checkFlags } from './resolve-length.mjs' // #756

// A value shaped like a colour — the ONE shared definition (#175: hex, rgb/rgba,
// hsl/hsla, hwb, oklch, oklab, lch, lab, color; see core/color-forms.mjs). Anything
// matching it is routed down the colour axis; anything else that parses as a length
// (toPx) goes down the length axes; the remainder is genuinely unrecognizable input —
// which now includes `color-mix(...)`/`oklch(from …)`, reported as unrecognizable rather
// than resolved against a value dna would have had to invent.

/**
 * Canonicalize a colour so hex and the equivalent rgb()/rgba() compare equal, on TOP of
 * the model's own `normColor` (which handles hex casing + short-hex expansion but leaves
 * an rgb() string as-is). rgb/rgba is reduced to a lowercase 6-digit hex; every other
 * colour form (hex, hsl, keyword) is delegated straight to `normColor` — so both the
 * query and the identity's stored palette values pass through the SAME normalization and
 * `#2E7D32` / `#2e7d32` / `rgb(46, 125, 50)` all land on `#2e7d32`. This is a thin
 * query-time equivalence layer, not a replacement for the model's normalization: it does
 * not touch `normColor` or any rule, so `dna check` behaviour is unchanged.
 * Returns null for an rgb() whose channels are out of range / unparseable.
 */
export { canonicalizeColor }

/** color | length | invalid — which lookup path a raw value takes. */
function classifyInput(value) {
  const s = String(value).trim()
  // `isColorFnWithVarRef` keeps `dna resolve`'s exit-code contract (#147, restated in
  // bin/dna.mjs) intact for the one shape that is well-formed CSS but unresolvable here:
  // a colour function wrapping a `var()`. It routes down the colour axis so the answer
  // is the honest "not a token" at exit 0 — dna cannot see through the reference — and
  // NOT "invalid", which would be a claim about the input rather than about the
  // identity. It is not a colour anywhere else: nothing extracts or compares it.
  if (isColorForm(s) || isColorFnWithVarRef(s)) return 'color'
  if (toPx(s) != null) return 'length'
  return 'invalid'
}

/**
 * Look a raw value up across the identity's axes and report every axis it matches.
 *
 * @param {Object} opts
 * @param {string} [opts.root]  project root (default process.cwd())
 * @param {string} opts.value   the raw value to resolve (hex/rgb/rgba colour, or Npx/Nrem length)
 * @param {string} [opts.configPath]  ds-lint config path, mirroring `dna check --config`
 * @returns {Promise<{status:'resolved'|'not-a-token'|'no-identity'|'invalid'|'error', value:string, normalized?:string, matches:Array<{axis:string|null, token:string|null, value?:string, context?:string, otherValues?:Array<{value:string, context:string}>}>, message?:string, seenInUsage?:string[], checkFlags?:'yes'|'no'|'depends'}>}
 */
export async function runResolve({ root = process.cwd(), value, configPath } = {}) {
  // #225 — an explicit `--config` path that doesn't exist fails loudly and by name, the
  // same as `dna check`/`dna doctor` (`ConfigNotFoundError`, core/lint.mjs), instead of
  // throwing uncaught out of this function.
  let cfg
  let scoped = [] // #756: what is legal in some files only, for `checkFlags`
  try {
    cfg = loadConfig(root, configPath)
    scoped = scopedEntries(cfg?.identity)
    // #692 — a value allowed in some files only (`in`) is no token of the project: not an answer here
    if (cfg?.identity) cfg.identity = projectWideIdentity(cfg.identity)
  } catch (e) {
    if (e instanceof ConfigNotFoundError) {
      const message = e.message // #399: the default path's directory has its own wording
      return { status: 'error', value: value == null ? '' : String(value), matches: [], message }
    }
    if (e instanceof ConfigInvalidError) { // #356
      return { status: 'error', value: value == null ? '' : String(value), matches: [], message: `${e.message} — nothing was resolved` }
    }
    throw e
  }
  if (!cfg) {
    // Same honest state dna check uses — absence of an identity is NOT a clean/no-match
    // result, it's "there is nothing to resolve against yet."
    return { status: 'no-identity', value: value == null ? '' : String(value), matches: [], message: NO_IDENTITY_MSG }
  }

  const raw = value == null ? '' : String(value).trim()
  if (!raw) {
    return { status: 'invalid', value: raw, matches: [], message: 'no value given — usage: dna resolve <value>' }
  }

  // Issue #218 — relative colour syntax, answered before the ordinary lookup. It is
  // well-formed CSS, so `invalid`/exit 1 would be a false claim about the input (the same
  // reasoning #147 applied to `hsl(var(--x))`). But the stock `not-a-token` message ends
  // "`dna check` would flag this literal", and that is not true here either: the checker
  // routes this value into its `relative-color-syntax` bucket and flags nothing. Same
  // status and exit code, an accurate sentence, and the reason named so a caller reading
  // the object sees the same word the checker uses.
  // #275 — asked with CSS comments removed (`rgb(/*a*/from #123 r g b)`); the raw text is
  // what the answer shows
  if (isRelativeColorSyntax(stripCssComments(raw))) {
    // Issue #275 — only a WELL-FORMED one. A `fn(from …)` prefix alone used to be enough, so
    // `rgb(from nonsense garbage)` was answered as a computed colour at exit 0 while `dna
    // allow color` refused the same text. Malformed input is a usage error here, as any
    // other malformed colour is: `invalid`, exit 1, with the shape it should have had.
    if (!isWellFormedRelativeColor(raw)) {
      return { status: 'invalid', value: raw, reason: RELATIVE_COLOR_REASON, matches: [], message: `'${raw}' is malformed relative colour syntax — expected <fn>(from <origin> <channel> <channel> <channel> [/ <alpha>]) or color(from <origin> <space> <channel> <channel> <channel> [/ <alpha>]): the origin a hex, a CSS named colour, currentcolor, transparent or a function call (var(), a colour function); each channel one of the function's own channel keywords (r g b for rgb(), h s l for hsl(), h w b for hwb(), l a b for lab()/oklab(), l c h for lch()/oklch(); r g b in a color() RGB space — srgb, srgb-linear, display-p3, display-p3-linear, a98-rgb, prophoto-rgb, rec2020, rec2100-pq, rec2100-hlg, rec2100-linear — and x y z in xyz, xyz-d50, xyz-d65), alpha, a number, none, or one function call such as calc() or var(), plus a percentage in any channel but the hue and an angle in the hue channel only (the first of hsl()/hwb(), the third of lch()/oklch()); no commas. CSS comments are ignored.` }
    }
    const origin = relativeColorOriginToken(stripCssComments(raw))
    return {
      status: 'not-a-token',
      value: raw,
      reason: RELATIVE_COLOR_REASON,
      ...(origin ? { consumesToken: origin } : {}),
      matches: [],
      message: `'${raw}' is relative colour syntax — a colour computed from ${origin ? `--${origin}` : 'another colour'}, not a value dna can resolve${origin ? `; it is NOT a reference to --${origin}'s own colour, though it does count as a use of it` : ''}. \`dna check\` reports it under ${RELATIVE_COLOR_REASON} rather than flagging it.`,
    }
  }

  const kind = classifyInput(raw)
  if (kind === 'invalid') {
    // Issue #284 — a font family name, asked only of a value that is neither a colour nor
    // a length (those resolve exactly as before) and only when the identity has a `fonts`
    // block: without one there are no families to answer from, and the value is the
    // unrecognizable input it always was. One name, quoted or not; matched as
    // `font-family-allowlist` matches it (`fontKey`).
    const items = cfg.identity?.fonts ? fontStack(raw)?.items ?? [] : []
    if (items.length === 1 && items[0].type === 'generic') return { status: 'not-a-token', value: raw, matches: [], message: `'${raw}' is a generic font family (or a CSS-wide keyword) — always legal, and never an identity entry.` }
    if (items.length === 1 && items[0].type === 'family') {
      const key = fontKey(items[0].name)
      // #408 — every entry holding the family, sorted by name (code unit), not the first one
      const found = Object.entries(cfg.identity.fonts).filter(([, e]) => fontKey(e.value) === key).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, e]) => ({ axis: 'font', token: name, value: String(e.value) }))
      const r = finalizeMatches(raw, items[0].name, found)
      return r.status === 'not-a-token' ? { ...r, ...withAllow([['font', items[0].name]]) } : r
    }
    return { status: 'invalid', value: raw, matches: [], message: `'${raw}' is not a recognizable colour or length value.` }
  }

  const model = await buildModel(cfg, root)
  // Issue #261 — a theme config that was not read. The lookup below is then answered from
  // what the identity records alone, and a value only the theme declares (a spacing step
  // of a project whose identity holds no spacing scale) comes back "not a token". That
  // was said nowhere: this step built the model without the config-error callback.
  // Carried on every answer the model produced, as `configLoad`, and printed under it.
  const configLoad = themeConfigSkips(model)
  const finalize = (value, normalized, found) => {
    const result = finalizeMatches(value, normalized, found)
    return configLoad.length ? { ...result, configLoad } : result
  }
  const matches = []

  if (kind === 'color') {
    const canon = canonicalizeColor(raw)
    if (canon == null) {
      return { status: 'invalid', value: raw, matches: [], message: `'${raw}' is not a recognizable colour or length value.`, ...(configLoad.length ? { configLoad } : {}) }
    }
    // Reuse the model's own palette reverse-lookup map; canonicalize each stored value the
    // same way as the query so hex↔rgb equivalence holds regardless of which form the
    // identity happened to store the colour in.
    // #314 — EVERY name holding the colour (`paletteNamesByValue`), not the first one; sorted by
    // name (code unit) so the answer never depends on the identity file's entry order, and
    // `prefer-token-class` lists the same holders in the same order (`colourHolders`).
    for (const h of colourHolders(model, raw)) matches.push({ axis: 'color', token: h.token, value: h.value })
    // #367 — not a token: the palette tokens within ΔE2000 of it (core/near-match.mjs)
    return withNear(finalize(raw, canon, matches), cfg, model, () => {
      const color = nearColours(model, raw, readNearMatch(cfg).colorDeltaE, { varRef: isColorFnWithVarRef(raw) })
      if (color.compared) for (const m of color.matches) m.roles = declaredRoles(cfg.identity, m.token)
      return { color }
    }, { raw, allow: [['color', raw]] })
  }

  // length: a single px value can legitimately be a member of MULTIPLE scales (a type
  // size AND a radius step AND a spacing step) — report every axis it hits, never one.
  const px = toPx(raw)
  // #756 — looked up without the labels dna generated; the model itself is not changed
  const named = withoutGeneratedLabels(model, cfg.identity)
  // #408 — EVERY token holding the size on an axis (`tokenHolders`), sorted by name, as the colour
  // answer names every holder (#314); a size held by one token is answered as it always was.
  for (const token of tokenHolders(named, 'type', px)) matches.push({ axis: 'type', token })
  for (const token of tokenHolders(named, 'radius', px)) matches.push({ axis: 'radius', token })
  // spacingScale is membership-only (a Set<px> with no per-step names) — report the axis
  // and the px, with a null token, rather than inventing a name the identity never gave.
  // Issue #250 — unless the identity DID give one: an adopted spacing step named with
  // `dna allow spacing <px> --as <name>` resolves to that name (`model.spacingNameByPx`,
  // which deliberately leaves out the generated `step-<px>` label).
  // #291 — by MAGNITUDE, as the spacing rule reads a step (#281): `-13px` answers as 13
  // does. Type and radius have no negative, and are looked up as written.
  const mag = Math.abs(px)
  // #408 — every name that step has (two adopted steps, two DTCG spacing tokens at one size), sorted;
  // none named → the one unnamed answer, as before.
  if (model.spacingScale && model.spacingScale.has(mag)) {
    const named = tokenHolders(model, 'spacing', mag)
    if (named.length) for (const token of named) matches.push({ axis: 'spacing', token })
    else matches.push({ axis: 'spacing', token: null })
  }
  // #756 — then every custom property holding it. One the identity already names above
  // (`font-size-body` is `--font-size-body`) is that token, not a second one.
  const answered = new Set(matches.map((m) => m.token))
  const { variables, seen, labelled } = lengthAnswer(model, cfg, px, matches.length > 0)
  for (const v of variables) if (!answered.has(v.token.slice(2))) matches.push(v)
  // ...and a size the identity holds only under a label dna generated: on that axis, with no name (the
  // form an unnamed spacing step has), so the status is the one it always was
  const onlySeen = !matches.length && seen.length > 0
  if (onlySeen) for (const axis of labelled) matches.push({ axis, token: null })

  // #367 — not a token: the spacing and type steps within `nearMatch.lengthPx` of it
  const t = readNearMatch(cfg).lengthPx
  const answer = finalize(raw, `${px}px`, matches)
  if (onlySeen || answer.status === 'not-a-token') {
    answer.checkFlags = checkFlags(model, cfg, px, { scoped, seen })
    if (onlySeen) {
      answer.seenInUsage = seen
      answer.message = `'${raw}' was seen in usage (${seen.join(', ')}), and your identity has no token name for it.${answer.checkFlags === 'yes' ? WOULD_FLAG : ''}`
    }
  }
  return withNear(answer, cfg, named, () => ({ spacing: nearSteps(named, 'spacing', px, t), type: nearSteps(named, 'type', px, t) }), { raw, px, allow: [['spacing', px], ['type', px], ['radius', px]] })
}

/** #756 — said of a length only where the checker, asked, reports it everywhere it judges one. */
const WOULD_FLAG = ' `dna check` would flag this literal.'

/** Issue #367 — a not-a-token answer (#756: or a size only seen in usage) carries `near` (what it is close to) and, when the
 *  `nearMatch` config key has a value that is not used, `nearMatchProblems`. Any other
 *  answer is returned as it was. */
function withNear(result, cfg, model, near, path) {
  if (result.status !== 'not-a-token' && !result.seenInUsage) return result
  const problems = readNearMatch(cfg).problems
  const n = near()
  // #666 — a value that is not a token has two ways forward: the closest tokens (named even
  // outside the near threshold, marked as such), and the command that records it as deliberate
  const closest = closestTokens(model, n, path.raw, path.px)
  if (closest.color) for (const m of closest.color.matches) m.roles = declaredRoles(cfg.identity, m.token)
  return { ...result, near: n, ...(Object.keys(closest).length ? { closest } : {}), ...withAllow(path.allow), ...(problems.length ? { nearMatchProblems: problems } : {}) }
}

/** #666 — `allow`: `[{ axis, command }]`, the `dna allow` lines that record the value as a
 *  deliberate exception (the value quoted for a shell); absent when no safe command exists. */
export function withAllow(pairs) {
  const allow = pairs.map(([axis, v]) => ({ axis, command: allowCommand(axis, v), scope: allowScope(axis, v) })).filter((a) => a.command).map(({ scope, ...a }) => (scope ? { ...a, scope } : a))
  return allow.length ? { allow } : {}
}

function finalizeMatches(value, normalized, matches) {
  if (matches.length) return { status: 'resolved', value, normalized, matches }
  // A well-formed value that is simply not part of the identity — honest, not a crash and
  // not a green tick. `dna check` would have flagged the raw literal; this says so up front.
  return { status: 'not-a-token', value, normalized, matches: [] }
}

/** Issue #261 — what an unread theme config means for a lookup, by `themeConfigSkips`
 *  reason. */
const RESOLVE_THEME_CONFIG_CONSEQUENCE = {
  [CONFIG_LOAD_ERROR]: 'theme config: nothing it declares was read, so a value only the theme declares does not resolve here — this answer covers what .dna/identity.yaml records',
  [CONFIG_NOT_READ]: 'theme config: a value only this file declares does not resolve here',
  [THEME_SECTION_NOT_READ]: 'theme config: a value only this section declares does not resolve here',
}

/** Human-readable CLI rendering of a runResolve result. Issue #261 — an answer given with
 *  a theme config unread says so, one `⚠` line per config, under the answer itself. */
export function formatResolve(result) {
  const answer = formatAnswer(result)
  if (!result.configLoad?.length) return answer
  return [answer, ...result.configLoad.map((s) => `  ${themeConfigLine(s, RESOLVE_THEME_CONFIG_CONSEQUENCE[s.reason])}`)].join('\n')
}

/** #666 — whether the answer names any token above its allow command (a near one or a closest one). */
const listedAbove = (r) => !!(r.near?.color?.matches?.length || r.near?.spacing?.steps?.length || r.near?.type?.steps?.length || r.closest)

/** #756 — one custom property that holds the length: its axis when its name says one, where it is
 *  declared when that is not `:root`, and its other values (at most 3 printed; all are in the data). */
const OTHER_VALUES_SHOWN = 3
function variableLine(m) {
  const notes = [
    ...(m.axis === null ? ['a declared length, its name does not say what it is for'] : []),
    ...(m.context === ':root' || m.context === '(top level)' ? [] : [`declared in ${m.context}`]),
    ...(m.otherValues ?? []).slice(0, OTHER_VALUES_SHOWN).map((o) => `${o.value} in ${o.context}`),
    ...((m.otherValues?.length ?? 0) > OTHER_VALUES_SHOWN ? [`and ${m.otherValues.length - OTHER_VALUES_SHOWN} more values`] : []),
  ]
  return `    ${(m.axis ?? '—').padEnd(8)} ${escapeInvisible(m.token)}${notes.length ? ` (${escapeInvisible(notes.join('; '))})` : ''}`
}

function formatAnswer(result) {
  // #756 — a size only seen in usage has no token to print a ✓ for, whatever its status
  switch (result.seenInUsage ? 'not-a-token' : result.status) {
    case 'no-identity':
      return result.message
    case 'error':
    case 'invalid':
      return `✗ ${result.message}`
    case 'not-a-token':
      // Issue #218 — a `not-a-token` that carries its own message says something the
      // generic sentence would get wrong; print that instead of overriding it.
      // #367 — and, under it, what the value is close to (`near`), and a `nearMatch` value not used
      return [
        `— ${result.message ?? `'${result.value}' is not in your identity — not a token.${(result.checkFlags ?? 'yes') === 'yes' ? WOULD_FLAG : ''}`}`,
        ...(result.near ? nearLines(result.near, escapeInvisible).map((l) => `  ${l}`) : []),
        ...(result.closest ? closestLines(result.closest, escapeInvisible).map((l) => `  ${l}`) : []),
        ...(result.allow ? [`  ${listedAbove(result) ? 'prefer a token above; if this value is deliberate, record it and say so in the commit:' : 'nothing close in the identity — if this value is deliberate, record it:'}`, ...result.allow.map((a) => `    ${a.command}${a.scope ? ` — ${a.scope}` : ''}`)] : []),
        ...(result.nearMatchProblems ?? []).map((p) => `  ⚠ ${p}`),
      ].join('\n')
    case 'resolved': {
      const lines = [`✓ '${result.value}' resolves to:`]
      for (const m of result.matches) {
        // (#322 — the token is identity text, printed for reading: invisible characters escaped;
        // the value the user typed is printed as typed)
        if (m.context !== undefined) lines.push(variableLine(m))
        else if (m.token != null) lines.push(`    ${m.axis.padEnd(8)} ${escapeInvisible(m.token)}`)
        else lines.push(`    ${m.axis.padEnd(8)} (on the ${m.axis} scale — ${result.normalized})`)
      }
      // #314 — several names on ONE axis (colour held by card, popover, …) are not "axes";
      // the axis count is of distinct axes, and with a single axis the hint is about the names.
      const axes = new Set(result.matches.map((m) => m.axis)).size
      // #408 — a match with no token is a spacing step nobody named (on the scale, no name): it is
      // counted as a step on the scale, not as a token. All named → the wording is what it was.
      const unnamed = result.matches.filter((m) => m.token == null).length
      const tokens = result.matches.length - unnamed
      if (result.matches.length > 1) {
        lines.push(result.matches.some((m) => m.axis === null)
          ? `  (${tokens} token${tokens === 1 ? '' : 's'}${unnamed ? ' and the spacing scale' : ''} hold this value — use the one for the property you're setting)`
          : axes === result.matches.length
          ? `  (matches ${result.matches.length} axes — use the one for the property you're setting)`
          : unnamed
            ? `  (${tokens} tokens and the spacing scale, across ${axes} axes, hold this value — use the one for the property you're setting)`
            : axes === 1
              ? `  (${result.matches.length} tokens hold this value — use the one that fits the role you're setting)`
              : `  (${result.matches.length} tokens across ${axes} axes hold this value — use the one for the property you're setting)`)
      }
      return lines.join('\n')
    }
    default:
      return String(result.status)
  }
}
