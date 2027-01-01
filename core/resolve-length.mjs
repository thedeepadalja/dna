/**
 * Issue #756 — what `dna resolve` / `dna_resolve` answer about a LENGTH from the project's CSS
 * custom properties, and what they may say about `dna check`. Read by core/resolve.mjs only: no
 * finding, no hook output and nothing `dna start` records depends on this module, and the model's
 * reverse-lookup maps (`prefer-token-class` reads them too) are read here, never changed.
 */
import { coversUse, isGlobalDefinition } from './fix-scope.mjs'
import { chooseDefinition, readTokenScopes } from './token-scopes.mjs'
import { wholeVarRefName } from './custom-props.mjs'
import { stripCssComments } from './color-forms.mjs'
import { routeLengthByName } from './token-axes.mjs'
import { toPx, entryPx } from './style-syntax.mjs'
import { tokenHolders } from './token-lookup.mjs'
import { observedOnly } from './system-declared.mjs'
import { POSTCSS_READER } from './readers.mjs'
import { readerOpts } from './resolvers.mjs'
import { bindRead } from './bind.mjs'
import { judge } from './judge.mjs'
import { CLOSED_LEVEL, maxLevel } from './closed-axes.mjs'
import { prepareRuleConfig, resolveSpacingRule } from './lint.mjs'

const codeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const AXIS_ORDER = ['type', 'radius', 'spacing', null]

// ── the custom properties that hold a length ─────────────────────────────────────────────────
const written = (def) => (def.interpolated ? null : stripCssComments(String(def.value), { remove: true }).trim())
// a definition inside `@theme` is the Tailwind theme's (`lengthAnswer`)
const inTheme = (def) => (def.segments ?? []).some((s) => /^@theme(?:\s|$)/.test(s))
const contextOf = (def) => def.segments?.filter((s) => !/^@layer(?:\s|$)/.test(s)).join(' › ') || '(top level)'

/**
 * Every custom property of the token sources that holds `px`:
 * `[{ axis, token: '--name', value, context, theme?, otherValues? }]`, those of `@theme` first, then by
 * axis, then by name (code unit).
 *   axis         `routeLengthByName`'s, or null: the name does not say what the length is for
 *   value        the length as the stylesheet writes it, at the end of a `var()` chain
 *   context      where that definition sits (`:root`, `.card`)
 *   theme        true when that definition is in a Tailwind 4 `@theme` block
 *   otherValues  `[{ value, context }]`: definitions of the same property with another value
 * A property defined more than once holds each value it is given, as `dna check` declares each: the
 * definition named is the one `dna start` reads (`chooseDefinition`: `tokenScopes`, never the dark
 * theme) when it holds `px`, else the first that does. Of several `@theme` definitions only the last
 * counts, as in Tailwind (`--spacing-20: initial` takes the step away). Left out, never guessed: a
 * value dna does not read as px (`calc()`, `em`, a preprocessor expression, a `var()` that leads to
 * one or out of the token sources), and a bare number (`--z-modal: 10` is no length), but for a `0`
 * whose name places it on an axis.
 *
 * A `var()` is computed where the property is declared, so an alias holds what its target is THERE
 * (`targetOf`): the target's definition in the alias's own context, else its base one (`:root`, `html`
 * or `@theme`; a plain `:root` wins over `@theme`, which Tailwind puts in a layer). It is never named
 * for a value the target gets somewhere else. An alias declared outside the base (`.card`, a media
 * block) has no value dna is sure of when the target's base value may be overridden where it applies.
 */
function lengthVariables(model, cfg, px) {
  const { prefer } = readTokenScopes(cfg)
  const defsOf = model.propDefinitions ?? new Map()
  const chosen = (name) => chooseDefinition(defsOf.get(name), prefer, model.darkVariant ?? null).def
  // the definition of `ref` that `def` reads; `alias` is where the chain started
  const targetOf = (ref, def, alias) => {
    const targets = defsOf.get(ref) ?? []
    const elsewhere = targets.filter((d) => !isGlobalDefinition(d))
    const here = elsewhere.findLast((d) => coversUse(d, def.segments, def.file))
    if (here) return here
    if (elsewhere.length && !isGlobalDefinition(alias)) return null
    const base = targets.filter(isGlobalDefinition)
    return base.findLast((d) => !inTheme(d)) ?? base.at(-1) ?? null
  }
  const endOf = (def, seen, alias = def) => {
    const v = written(def)
    const ref = v == null ? null : wholeVarRefName(v)
    if (ref == null) return v
    const target = seen.has(ref) ? null : targetOf(ref, def, alias)
    return target && endOf(target, new Set(seen).add(ref), alias)
  }
  const lengthOf = (name, v) => (v == null || (/^[-.\d]+$/.test(v) && !(Number(v) === 0 && routeLengthByName(name))) ? null : toPx(v))
  const out = []
  for (const [name, all] of defsOf) {
    const lastTheme = all.findLast(inTheme)
    const defs = all.filter((d) => !inTheme(d) || d === lastTheme)
    const axis = routeLengthByName(name)
    // a spacing step answers for its negative too, as every spacing step does (#291)
    const holds = (d) => { const at = lengthOf(name, endOf(d, new Set([name]))); return at != null && (at === px || (axis === 'spacing' && at === Math.abs(px))) }
    const read = chosen(name)
    const def = defs.includes(read) && holds(read) ? read : defs.find(holds)
    if (!def) continue
    const value = endOf(def, new Set([name]))
    const at = lengthOf(name, value)
    const others = new Map()
    for (const d of defs) {
      if (d === def) continue
      const end = endOf(d, new Set([name]))
      if (lengthOf(name, end) === at) continue
      const o = { value: end ?? String(d.value).trim(), context: contextOf(d) }
      others.set(`${o.value}\0${o.context}`, o)
    }
    out.push({ axis, token: `--${name}`, value, context: contextOf(def), ...(inTheme(def) ? { theme: true } : {}), ...(others.size ? { otherValues: [...others.values()] } : {}) })
  }
  return out.sort((a, b) => Number(!!b.theme) - Number(!!a.theme) || AXIS_ORDER.indexOf(a.axis) - AXIS_ORDER.indexOf(b.axis) || codeUnit(a.token, b.token))
}

// ── the labels dna made up ───────────────────────────────────────────────────────────────────
/** Whether the type or radius entry `name` is a label `dna start` generated for a size it only saw
 *  used. Decided by what the identity RECORDS (`observedOnly`: from the code, with a `seen …` note),
 *  so an adopted, declared or hand-written entry is a token whatever it is called, `radius-8`
 *  included. The label is asked too, only to KEEP a token: an entry a person renamed and left the
 *  note on is theirs. A name the theme or a token file declares at this px is declared. */
function generatedLabel(model, identity, axis, name, px) {
  if (!observedOnly(identity, `scales.${axis}.${name}`)) return false
  if (axis === 'type' && model.declaredFontTokens?.get(name) === px) return false
  const label = `${axis === 'type' ? 'step' : 'radius'}-${px}`
  return name === label || (name.startsWith(`${label}-`) && /^\d+$/.test(name.slice(label.length + 1)))
}

/** The model as `dna resolve` looks a length up in it: the same object, but for its own copies of
 *  the type and radius names without the generated labels. */
export function withoutGeneratedLabels(model, identity) {
  const named = (axis, many) => new Map([...(many ?? [])].map(([px, names]) => [px, names.filter((n) => !generatedLabel(model, identity, axis, n, px))]).filter(([, names]) => names.length))
  const first = (many) => new Map([...many].map(([px, names]) => [px, names[0]]))
  const type = named('type', model.fontNamesByPx), radius = named('radius', model.radiusNamesByPx)
  return { ...model, fontNamesByPx: type, fontNameByPx: first(type), radiusNamesByPx: radius, radiusNameByPx: first(radius) }
}

/**
 * What `dna resolve` says about `px` beside the identity's named tokens: `{ variables, seen, labelled }`.
 *   variables  the custom properties to name (`lengthVariables`). One defined in `@theme` is named
 *              only when the identity's tokens and scales do not hold `px` (`answered` false): a
 *              value the theme already answers under its key gets that answer and nothing beside it.
 *   seen       the axes on which the identity records `px` only as seen in usage, a subset of
 *              `['type', 'radius', 'spacing']`; what to say only when nothing names the value.
 *   labelled   the axes of `seen` where the identity holds the value under a generated label.
 */
export function lengthAnswer(model, cfg, px, answered) {
  const identity = cfg.identity
  const generated = new Set(['type', 'radius'].filter((axis) => tokenHolders(model, axis, px).some((n) => generatedLabel(model, identity, axis, n, px))))
  const variables = lengthVariables(model, cfg, px).filter((v) => !v.theme || !answered).map(({ theme, ...v }) => v)
  const seen = [
    ...(generated.has('type') || model.fontSizeObserved?.has(px) ? ['type'] : []),
    ...(generated.has('radius') ? ['radius'] : []),
    ...(model.spacingObserved?.has(Math.abs(px)) ? ['spacing'] : []),
  ]
  return { variables, seen, labelled: seen.filter((axis) => generated.has(axis)) }
}

// ── what `dna check` does with the literal ───────────────────────────────────────────────────
/**
 * `'yes'` when `dna check` reports the length `px` wherever it judges one, `'no'` when it reports
 * it nowhere, `'depends'` when that turns on the property, the form or the file. Not a second copy
 * of the rules: the literal is written into a stylesheet that exists only in memory (as spacing, a
 * type size and a radius; as a declaration and as an arbitrary class), read by the checker's
 * stylesheet reader and judged by its own `judge`, with this project's engine, rule levels and
 * closed axes and the recorded usage counts a `dna check` of a change reads. `scoped` are the
 * entries legal in some files only (#692), `seen` is `lengthAnswer`'s.
 */
export function checkFlags(model, cfg, px, { scoped = [], seen = [] } = {}) {
  if (scoped.some((s) => s.axis !== 'color' && s.axis !== 'font' && entryPx(s.entry.value) === Math.abs(px))) return 'depends'
  // the learned engine with no recorded counts: an audit counts the uses of a seen value itself
  if (seen.length && model.usage === null) return 'depends'
  const c = prepareRuleConfig({ ...cfg })
  resolveSpacingRule(c, model)
  const n = Math.abs(px)
  const css = px < 0
    ? `.probe { margin: -${n}px; @apply -m-[${n}px]; }`
    : `.probe { padding: ${n}px; font-size: ${n}px; border-radius: ${n}px; @apply p-[${n}px] text-[${n}px] rounded-[${n}px]; }`
  const facts = bindRead(POSTCSS_READER.read('probe.css', css, readerOpts(model)), model)
  const on = (f) => maxLevel(c.rules[f.rule]?.severity ?? 'off', f[CLOSED_LEVEL]) !== 'off'
  const flagged = [...facts].filter((d) => ['spacing', 'fontSize', 'radius'].includes(d.kind)).map((d) => judge(d, model, c).some(on))
  if (!flagged.length) return 'depends'
  return flagged.every(Boolean) ? 'yes' : flagged.some(Boolean) ? 'depends' : 'no'
}
