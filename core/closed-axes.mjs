/**
 * Issue #721 — closed axes: where a framework's own defaults are not the project's values.
 *
 * The learned engine (core/judge.mjs) reads the defaults a system source declares for the project
 * (#537: a framework's default palette, type sizes and spacing steps) as declared values: on an
 * OPEN axis a default class is legal. A project that runs a CLOSED design system — only its own
 * tokens are legal — says so per axis, and on a closed axis:
 *   1. a framework default is not a declared value (core/system-declared.mjs leaves it out, so it
 *      is neither legal by declaration nor a "did you mean" target);
 *   2. a value the framework names (a default class: a palette family, a built-in size, a default
 *      spacing step) is never legal by usage alone — only the project declaring or adopting it
 *      (`dna allow`, a colour family the config's allowedFamilies or the identity lists) makes it
 *      legal; any other value is judged as before (its own tokens, its conventions, the grid).
 *      #754 — a built-in size is declared by its NAME: a type token of the project's own at the
 *      same px does not make the class legal, it is what the finding says to use (an adopted px does);
 *   3. every verdict finding on the axis is raised to at least the axis's level, and a near miss
 *      at error is not held back as "not a confident block" (#658): off the closed system is drift.
 *
 * Where the closed axes come from, strongest first:
 *   - `learn.closed` in ds-lint.config.json (core/learn.mjs `readLearnConfig`), when written, is
 *     the whole answer;
 *   - else the old engine's value rules the config TURNS ON (`oldRulesTurnedOn`): each closes
 *     the axes it judged (`OLD_RULE_AXES`, the same table the ignore aliases of #558 read) at its
 *     own severity, the higher one winning on an axis judged by two. So a config written for the
 *     old engine keeps its strictness on the learned engine without an edit.
 * A rule the config turns on that the learned engine then does not honour (its axis left open, or
 * below its severity, by `learn.closed`) is named, and makes the headline `⚠`, never `✓`
 * (`notHonoured`). `ghost-tokens`, which judges no axis, runs as on the old engine when turned on.
 *
 * "Turns on" is a severity the config itself states ("warn" or "error", in an object's `severity`
 * or as the short string form) — except the one entry dna's starter config writes as a place to
 * fill in (`color-family-allowlist` at its built-in severity with no `allowedFamilies`,
 * core/start.mjs `starterConfigFor`), which decides nothing.
 *
 * Framework-free: what counts as a framework default is a declared value's `source`
 * (`FRAMEWORK_DEFAULT_SOURCES`), never a framework name in a rule.
 */
import { readLearnConfig, CLOSABLE_AXES } from './learn.mjs'
import { TAILWIND_DEFAULT } from './source-tailwind-defaults.mjs'

export { CLOSABLE_AXES }

/**
 * Issue #558 (ADR-0006 §4) — the axes (`d.kind`) each old value rule judged. Derived from the old
 * engine's own code (core/rules.mjs `checkDecl`, core/builtin-type-size.mjs), never guessed:
 *
 *   old rule                  axes (d.kind)                    where the old rule raised it
 *   off-grid-spacing          spacing                          spacing lengths off the grid
 *   prefer-scale-step         spacing                          spacing lengths on the grid, off the reviewed scale
 *   arbitrary-values          spacing, fontSize, radius        an arbitrary literal on those three axes (never colour or font family)
 *   color-family-allowlist    color                            a framework colour family / a literal off the palette
 *   font-family-allowlist     fontFamily                       a font list's primary family off `fonts`
 *   builtin-type-size         fontSize                         a built-in type-size class
 *
 * Read by the ignore aliases (core/judge.mjs `ignoreNames`) and, #721, by the closed axes above.
 */
export const OLD_RULE_AXES = {
  'off-grid-spacing': ['spacing'],
  'prefer-scale-step': ['spacing'],
  'arbitrary-values': ['spacing', 'fontSize', 'radius'],
  'color-family-allowlist': ['color'],
  'font-family-allowlist': ['fontFamily'],
  'builtin-type-size': ['fontSize'],
}
/** The old engine's rule that judges no axis and that the learned engine runs only when it is turned on. */
export const GHOST_TOKENS = 'ghost-tokens'

/** The `source` of every declared value that is a framework's default (core/model.mjs `declaredValues`). */
export const FRAMEWORK_DEFAULT_SOURCES = new Set([TAILWIND_DEFAULT])
/** Whether a declared record (`{ source, … }`) is a framework's default. */
export const isFrameworkDefault = (rec) => !!rec && FRAMEWORK_DEFAULT_SOURCES.has(rec.source)

/** The level a closed-axis finding carries (core/judge.mjs sets it, core/lint.mjs reads it). */
export const CLOSED_LEVEL = Symbol.for('dna.closedLevel')

const RANK = { off: 0, warn: 1, error: 2 }
/** The higher of two levels (`undefined` / `null` read as off). */
export const maxLevel = (a, b) => ((RANK[b] ?? 0) > (RANK[a] ?? 0) ? b : a)

/** The severity a config rule entry STATES ('warn' | 'error' | 'off'), or null: it states none. */
function statedSeverity(entry) {
  if (typeof entry === 'string') return Object.hasOwn(RANK, entry) ? entry : null
  if (entry && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.severity === 'string' && Object.hasOwn(RANK, entry.severity)) return entry.severity
  return null
}

/** The built-in severity of each old-engine rule (core/lint.mjs `DEFAULT_CONFIG.rules`; a test
 *  keeps the two equal): a stated severity other than this one is a choice (#540's `chose`). */
export const BUILT_IN_SEVERITY = Object.freeze({
  'color-family-allowlist': 'error',
  'arbitrary-values': 'error',
  'off-grid-spacing': 'error',
  'prefer-scale-step': 'warn',
  'font-family-allowlist': 'warn',
  'builtin-type-size': 'warn',
  [GHOST_TOKENS]: 'warn',
})

/**
 * #721 review — the rule tables dna's own `dna start` wrote into a new project's config, whole,
 * up to 0.2.17 (`structuredClone(DEFAULT_CONFIG.rules)`; #198 trimmed the starter in 0.2.18).
 * Read from the released code: 0.2.0–0.2.12 wrote the first six entries, 0.2.13 added
 * prefer-token-class, 0.2.14–0.2.17 prefer-scale-step (0.1.1, the first release, already wrote the six). A config whose `rules` holds every entry of
 * one of them, each as written, is that copy: an entry at its built-in severity there is dna's
 * output, not the project's choice (`isBuiltInTableCopy`). Other keys may sit beside it.
 */
const TABLE_0217 = Object.freeze({
  'color-family-allowlist': { severity: 'error', allowedFamilies: [] },
  'arbitrary-values': { severity: 'error' },
  'ghost-tokens': { severity: 'warn', severityReason: 'audit-only, non-gating', allow: {} },
  'off-grid-spacing': { severity: 'error' },
  'prefer-token': { severity: 'off', severityReason: 'opt-in style nudge — a literal that IS a palette value is legal; preferring var(--x) is an upgrade, not a violation' },
  'prefer-semantic': { severity: 'off', severityReason: 'opt-in, tiered systems only — direct primitive use bypasses the role layer; inert when no tiers are inferred' },
  'prefer-token-class': { severity: 'warn', severityReason: 'the identity already accepts this value — swap the arbitrary class for the real token/scale class; downgraded from arbitrary-values/color-family-allowlist, not silenced' },
  'prefer-scale-step': { severity: 'warn', severityReason: 'on-grid but not a reviewed scale step — only speaks when off-grid-spacing\'s mode: "scale" is opted into; off-grid-spacing itself still errors on genuinely off-grid values' },
})
const pick = (keys) => Object.freeze(Object.fromEntries(keys.map((k) => [k, TABLE_0217[k]])))
const FIRST_SIX = ['color-family-allowlist', 'arbitrary-values', 'ghost-tokens', 'off-grid-spacing', 'prefer-token', 'prefer-semantic']
export const BUILT_IN_TABLES = Object.freeze([
  { versions: '0.1.1–0.2.12', rules: pick(FIRST_SIX) },
  { versions: '0.2.13', rules: pick([...FIRST_SIX, 'prefer-token-class']) },
  { versions: '0.2.14–0.2.17', rules: TABLE_0217 },
])
function same(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a), kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
}
/** Whether a config's `rules` is a copy of a table dna's starter wrote (`BUILT_IN_TABLES`). */
export function isBuiltInTableCopy(rules) {
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) return false
  return BUILT_IN_TABLES.some((t) => Object.entries(t.rules).every(([k, v]) => Object.hasOwn(rules, k) && same(rules[k], v)))
}

/** The starter config's placeholder entry (core/start.mjs `starterConfigFor`): `color-family-allowlist`
 *  at its built-in severity, no family listed, nothing else set. */
const PLACEHOLDER_KEYS = new Set(['severity', 'severityReason', 'allowedFamilies'])
export function isStarterPlaceholder(rule, entry) {
  if (rule !== 'color-family-allowlist' || !entry || typeof entry !== 'object' || Array.isArray(entry)) return false
  if (entry.severity !== 'error') return false
  if (Object.keys(entry).some((k) => !PLACEHOLDER_KEYS.has(k))) return false
  return entry.allowedFamilies === undefined || (Array.isArray(entry.allowedFamilies) && entry.allowedFamilies.length === 0)
}

/** The old-engine rules a config's `rules` (as the config file wrote them) turns on:
 *  `[{ rule, severity }]` ('warn' | 'error'), in the config's order. A rule is turned on when the
 *  config states a severity for it that is not its built-in one (#540's `chose`), or states its
 *  built-in one in a config that is not a copy of a table dna's starter wrote (`isBuiltInTableCopy`)
 *  — and never by the starter's placeholder entry. Only rules the learned engine does not run
 *  itself (`OLD_RULE_AXES`, and `ghost-tokens`). */
export function oldRulesTurnedOn(rules) {
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) return []
  const copy = isBuiltInTableCopy(rules)
  const out = []
  for (const [rule, entry] of Object.entries(rules)) {
    if (!Object.hasOwn(OLD_RULE_AXES, rule) && rule !== GHOST_TOKENS) continue
    const severity = statedSeverity(entry)
    if (severity !== 'warn' && severity !== 'error') continue
    if (isStarterPlaceholder(rule, entry)) continue
    if (copy && severity === BUILT_IN_SEVERITY[rule]) continue
    out.push({ rule, severity })
  }
  return out
}

/**
 * #721 review — what an old rule turned on does on the learned engine: never more than the rule did.
 *   closed   the rules that judged a value the FRAMEWORK names (a palette family, a built-in size, a
 *            font family): their axis is closed — the framework's defaults are not declared there
 *            (`axes`), as `learn.closed` closes one;
 *   literal  arbitrary-values: on its axes, an arbitrary literal (a class's `[…]` value; on type
 *            size and radius a stylesheet's literal too) is not made legal by a framework default,
 *            and its finding is at least the rule's severity; nothing else on the axis changes;
 *   offGrid  off-grid-spacing: a spacing value off the grid is not made legal by a framework
 *            default, and its finding is at least the rule's severity; an on-grid value is untouched;
 *   offScale prefer-scale-step: likewise for a stylesheet's spacing value off the reviewed scale
 *            (`off-grid-spacing`'s `mode: "scale"`), the only place the rule ever spoke.
 */
export const OLD_RULE_SCOPE = Object.freeze({
  'color-family-allowlist': 'closed',
  'builtin-type-size': 'closed',
  'font-family-allowlist': 'closed',
  'arbitrary-values': 'literal',
  'off-grid-spacing': 'offGrid',
  'prefer-scale-step': 'offScale',
})

const cache = new WeakMap()
/**
 * The closed axes of a config (learned engine): `{ axes, literal, offGrid, offScale, written,
 * honoured, opened, notHonoured, ghostTokens, problem }`.
 *   axes         Map axis → { level, from }: each closed axis, its level ('error' | 'warn') and
 *                where it comes from ('learn.closed', or the rules that closed it);
 *   literal      Map axis → level: arbitrary-values' scope (`OLD_RULE_SCOPE`);
 *   offGrid      the level of off-grid-spacing's scope, or null; offScale: prefer-scale-step's;
 *   written      `learn.closed` is written (and readable): it is then the whole answer, and no
 *                old rule closes anything;
 *   honoured     `[{ rule, severity, axes }]` — the turned-on old rules carried out;
 *   opened       `[{ rule, severity, open }]` — ones on an axis `learn.closed` names as open (false):
 *                the project's own decision, said on an ℹ line;
 *   notHonoured  `[{ rule, severity, open }]` — ones `learn.closed` leaves open without naming the
 *                axis (or closes below the rule's severity): named, and the headline is `⚠`;
 *   ghostTokens  the level `ghost-tokens` runs at, or null (not turned on);
 *   problem      a `learn.closed` value that could not be read (the headline is `⚠`), or null.
 * The turned-on rules are read from the config file as written (core/lint.mjs `loadConfig` keeps
 * them, `rulesMerge.oldRulesOn`); a config built without `loadConfig` is read from its `rules`.
 */
export function readClosedAxes(cfg) {
  if (cfg && typeof cfg === 'object' && cache.has(cfg)) return cache.get(cfg)
  const on = cfg?.rulesMerge?.oldRulesOn ?? oldRulesTurnedOn(cfg?.rules)
  const learn = readLearnConfig(cfg)
  const written = learn.closed
  const axes = new Map(), literal = new Map()
  let offGrid = null, offScale = null
  if (written) for (const [axis, level] of written) axes.set(axis, { level, from: ['learn.closed'] })
  else {
    for (const { rule, severity } of on) {
      const scope = OLD_RULE_SCOPE[rule]
      for (const axis of OLD_RULE_AXES[rule] ?? []) {
        if (scope === 'closed') {
          const now = axes.get(axis)
          if (!now) axes.set(axis, { level: severity, from: [rule] })
          else { now.level = maxLevel(now.level, severity); now.from.push(rule) }
        } else if (scope === 'literal') literal.set(axis, maxLevel(literal.get(axis), severity))
      }
      if (scope === 'offGrid') offGrid = maxLevel(offGrid, severity)
      if (scope === 'offScale') offScale = maxLevel(offScale, severity)
    }
  }
  const honoured = [], opened = [], notHonoured = []
  let ghostTokens = null
  for (const { rule, severity } of on) {
    if (rule === GHOST_TOKENS) { ghostTokens = severity; honoured.push({ rule, severity, axes: [] }); continue }
    const ruleAxes = OLD_RULE_AXES[rule]
    const open = written ? ruleAxes.filter((a) => (RANK[axes.get(a)?.level] ?? 0) < RANK[severity]) : []
    if (!open.length) honoured.push({ rule, severity, axes: ruleAxes, scope: OLD_RULE_SCOPE[rule] })
    else if (open.every((a) => learn.closedOpened?.has(a))) opened.push({ rule, severity, open })
    else notHonoured.push({ rule, severity, open })
  }
  const out = { axes, literal, offGrid, offScale, written: !!written, honoured, opened, notHonoured, ghostTokens, problem: learn.closedProblem ?? null }
  if (cfg && typeof cfg === 'object') cache.set(cfg, out)
  return out
}

/** The level axis `kind` is closed at for `cfg` ('error' | 'warn'), or null: open. */
export function closedLevel(cfg, kind) {
  return readClosedAxes(cfg).axes.get(kind)?.level ?? null
}

/** The grid the project records itself (`{ px, from }`): the identity's (`scales.spacing`), else the
 *  config file's `scale` (`from: 'config'`), else dna's built-in one (`from: 'default'`); or null. */
export function recordedGrid(cfg) {
  if (typeof cfg?.identity?.spacing === 'number' && cfg.identity.spacing > 0) return { px: cfg.identity.spacing, from: 'identity' }
  if (typeof cfg?.scale === 'number' && cfg.scale > 0) return { px: cfg.scale, from: cfg?.rulesMerge?.scaleWritten ? 'config' : 'default' }
  return null
}
export const recordedGridPx = (cfg) => recordedGrid(cfg)?.px ?? null

/** Whether the colour axis is open for `cfg`, and no `learn.closed` decides it (core/allow.mjs:
 *  `dna allow family` then closes it, and says so). */
export function colourOpenByDefault(cfg) {
  const c = readClosedAxes(cfg)
  return !c.written && !c.axes.has('color')
}

const AXIS_WORDS = { color: 'colour', fontSize: 'type size', spacing: 'spacing', radius: 'radius', fontFamily: 'font family' }
const list = (xs) => xs.join(', ')

/** The `ℹ` lines naming what is closed (empty when nothing is). */
export function closedAxesLines(cfg) {
  const c = readClosedAxes(cfg)
  const out = []
  if (c.axes.size) {
    const each = [...c.axes].map(([a, v]) => `${AXIS_WORDS[a] ?? a} (${v.level})`)
    const closers = c.honoured.filter((h) => h.scope === 'closed')
    const why = c.written
      ? 'from "learn.closed"'
      : `from the old-engine rule${closers.length === 1 ? '' : 's'} the config turns on (${list(closers.map((h) => `${h.rule}: ${h.severity}`))}) — write "learn": { "closed": … } to choose the axes yourself`
    out.push(`closed system: ${list(each)} — a framework's default values are not declared there, and a value off the project's own tokens, adoptions and conventions is a finding at that level at least; ${why} (learned engine)`)
  }
  const scoped = c.honoured.filter((h) => h.scope === 'literal' || h.scope === 'offGrid' || h.scope === 'offScale')
  if (scoped.length) {
    const what = { literal: (h) => `an arbitrary literal on ${list(h.axes.map((a) => AXIS_WORDS[a]))}`, offGrid: () => 'a spacing value off the grid', offScale: () => 'a stylesheet spacing value off the reviewed scale' }
    out.push(`old-engine rules the config turns on: ${list(scoped.map((h) => `${h.rule} (${h.severity}): ${what[h.scope](h)} is not made legal by a framework default, and is a finding at ${h.severity} at least`))} — nothing else on the axis changes (learned engine)`)
  }
  for (const o of c.opened) out.push(`${o.rule} is turned on (${o.severity}), and "learn.closed" opens ${o.open.length === 1 ? 'its axis' : 'its axes'} ${list(o.open.map((a) => `"${a}"`))}: it does not run there (learned engine)`)
  return out
}
/** The first of them (doctor's rules line, which names it in one sentence), or null. */
export const closedAxesLine = (cfg) => closedAxesLines(cfg)[0] ?? null

/** The sentence for an old-engine rule the config turns on that the learned engine does not run. */
export function notHonouredDetail(n) {
  return `the config turns it on (${n.severity}), and "learn.closed" leaves ${n.open.length === 1 ? 'its axis' : 'its axes'} ${list(n.open.map((a) => `"${a}"`))} open or below ${n.severity} — the learned engine judges values instead of running it; close ${n.open.length === 1 ? 'that axis' : 'those axes'} in "learn.closed" (at ${n.severity}), or set the rule to "off" to say it is not wanted`
}

/** The `reason` of a `rulesNotRun` entry (core/lint.mjs) for a turned-on old rule the learned engine does not honour. */
export const ENGINE_NOT_RUN = 'not-honoured-by-engine'
/** Its `⚠` line in `dna check`. */
export const engineNotRunLine = (n) => (n.reason === CLOSED_NOT_READ ? `"learn.closed" was not read — ${n.detail}` : `${n.rule} did not run (learned engine) — ${n.detail}`)
/** #721 review — the `reason` of the `rulesNotRun` entry for a `learn.closed` value dna cannot read. */
export const CLOSED_NOT_READ = 'learn-closed-not-read'
