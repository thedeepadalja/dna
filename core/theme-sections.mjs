/**
 * Issue #277 — a theme section written as a function.
 *
 * Tailwind allows any theme key, base or `extend`, to be a function:
 * `spacing: ({ theme }) => ({ gutter: theme('width.4') })`. Tailwind's `resolveConfig`
 * calls it with a `theme()` lookup into the rest of the resolved theme, plus three helpers
 * (`colors` — Tailwind's own palette —, `negative` and `breakpoints`). dna read such a
 * section as `Object.values(fn)` — nothing — and said nothing.
 *
 * dna reads five theme keys (`READ_SECTIONS`; #663 added `borderRadius`). When one of them, or its `extend`, is a
 * function, this module evaluates it the way Tailwind 3 does, but ONLY where the answer is
 * the one Tailwind gives. Everything else is named, never guessed:
 *
 *   - **No defaults, presets or plugins.** dna does not load Tailwind's default theme (it
 *     is not a dependency) and does not run presets or plugins. So a section function is
 *     not evaluated at all when the config lists `presets`, or a plugin that carries a
 *     config of its own (either can add to the theme the function sees); and a `theme()`
 *     lookup of a key the config does not declare at its base (`theme.width`, not only
 *     `theme.extend.width`) is not answered, because Tailwind answers it from its default
 *     theme. With `presets: []` (which drops Tailwind's defaults) and no `future` flags,
 *     such a lookup is answered as Tailwind answers it: from the config alone.
 *   - **The helpers.** `theme` is provided. `colors`, `negative` and `breakpoints` are
 *     present, so destructuring them is harmless, but USING one stops the evaluation.
 *   - **A colour with an opacity modifier** (`theme('colors.red.500 / 50%')`) that is not
 *     itself a key: Tailwind computes a colour there; dna does not. (#324 — under a key
 *     that is not a colour, the same miss is worded as what Tailwind does with it.)
 *   - **Async functions** (and async generator functions) are never called: one returns
 *     a Promise at once and runs its body later. Tailwind would take that Promise as the
 *     value — not an object of named values. #324 — the detail names the async function
 *     and the path the section took to it (`AsyncFn`).
 *   - **Failures.** A function that throws, looks itself up (an endless recursion in
 *     Tailwind too), returns something that is not an object of named values, or has not
 *     returned after `SECTION_TIMEOUT_MS` (it is stopped: `node:vm`'s timeout terminates
 *     synchronous code). The stop covers the function's own synchronous run only; what it
 *     SCHEDULES (a Promise continuation, a timer) is ended with the worker thread dna runs
 *     this module in (#324, core/theme-isolate.mjs), never run on dna's own thread.
 *
 * A section with any part not read contributes NOTHING — its plain part included — the
 * rule `buildModel` already applies to a whole config (a partial theme must not look like
 * a complete one): `dna start --force` then carries that axis forward instead of removing
 * what the unread part may declare. Each such section is one `{ section, detail }` record,
 * reported by every command through `themeConfigSkips` (core/model.mjs) as
 * `theme-section-not-read`.
 *
 * A config whose theme keys are all plain values is not touched by any of this: the
 * theme is `mergeThemeExtend(theme)`, exactly as before, and no project code is called.
 *
 * What evaluating adds to what dna already executes: the config module is already
 * imported, which runs its top level and everything it imports. Evaluating calls the
 * section functions that module exports — project code dna did not call before — with
 * dna's own `theme()` lookup, and, through that lookup, any other function-valued key the
 * section looks up (as Tailwind does); then (#324, item 2) each other function-valued
 * theme key once, to name one Tailwind's build would fail on (`failing`). No plugin, no
 * preset. One verdict per config object per process (`cache`), so a long-lived `dna mcp`
 * re-evaluates only an edited config, which it re-imports as a new object. Within one
 * evaluation each function-valued key is called once and its value reused (a lookup gets
 * a deep copy of it); Tailwind calls it again per lookup. A function whose result depends
 * on how often it is called (a counter) is therefore read from its first call, which can
 * differ from what Tailwind builds.
 *
 * Ported from tailwindcss 3.4's util sources (MIT): `toPath`, `cloneDeep`, `isPlainObject`,
 * `mergeWith` and `mergeExtensionCustomizer` as written there, and `resolvePath` (from
 * `resolveConfig`) over the config alone.
 */
import vm from 'node:vm'

export const THEME_SECTION_NOT_READ = 'theme-section-not-read'
/** Issue #324 (item 2) — a theme key dna does not read whose function fails when called as
 *  Tailwind calls it. Not a skip: nothing dna reads is missing. */
export const THEME_KEY_FAILS = 'theme-key-fails'
/** The theme keys dna reads (core/source-tailwind-config.mjs, for `buildModel`). */
export const READ_SECTIONS = ['colors', 'fontSize', 'spacing', 'fontFamily', 'borderRadius'] // #663: + borderRadius
export const SECTION_TIMEOUT_MS = 2000

// ── tailwindcss 3.4, src/util ────────────────────────────────────────────────
function isPlainObject(value) {
  if (Object.prototype.toString.call(value) !== '[object Object]') return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === null || Object.getPrototypeOf(prototype) === null
}
function cloneDeep(value) {
  if (Array.isArray(value)) return value.map((child) => cloneDeep(child))
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cloneDeep(v)]))
  return value
}
export function toPath(path) {
  if (Array.isArray(path)) return path
  const openBrackets = path.split('[').length - 1
  const closedBrackets = path.split(']').length - 1
  if (openBrackets !== closedBrackets) throw new Error(`Path is invalid. Has unbalanced brackets: ${path}`)
  return path.split(/\.(?![^\[]*\])|[\[\]]/g).filter(Boolean)
}
const ALPHA_PATTERN = /^(.*?)\s*\/\s*([^/]+)$/
function mergeWith(target, ...sources) {
  const customizer = sources.pop()
  for (const source of sources) {
    for (const k in source) {
      const merged = customizer(target[k], source[k])
      if (merged === undefined) {
        if (isPlainObject(target[k]) && isPlainObject(source[k])) target[k] = mergeWith({}, target[k], source[k], customizer)
        else target[k] = source[k]
      } else target[k] = merged
    }
  }
  return target
}
function mergeExtensionCustomizer(merged, value) {
  if (Array.isArray(merged) && isPlainObject(merged[0])) return merged.concat(value)
  if (Array.isArray(value) && isPlainObject(value[0]) && isPlainObject(merged)) return [merged, ...value]
  if (Array.isArray(value)) return value
  return undefined
}

// ── why a section cannot be evaluated exactly ────────────────────────────────
/** Thrown (and recorded) where Tailwind's answer depends on something dna does not have. */
class NotExact extends Error {}
/** Issue #324 (item 1) — an async function met while evaluating a section, and the path the
 *  section took to reach it. `walk` is one `{ name, who }` per step from the section itself
 *  down to the async function: the section's own key first, then each key it looked up
 *  (`theme.height`), then the async function (`theme.width`, `theme.extend.width`, or a
 *  value looked up inside a key, `theme('sizes.big')`). The detail is written from the walk
 *  of the section it is reported for (`asyncWhy`), never from the walk of whichever section
 *  met the function first: `spacing: theme('width.4')` with `width` async used to be told
 *  "it is an async function" — `spacing`, which is not. */
class AsyncFn extends NotExact {
  constructor(walk) { super(asyncWhy(walk)); this.walk = walk }
}
const ASYNC_TAIL = 'which dna does not call: Tailwind would take the Promise it returns as the value, which is not an object of named values'
function asyncWhy(walk) {
  const last = walk[walk.length - 1]
  if (walk.length === 1) return `${last.who} is an async function, ${ASYNC_TAIL}`
  if (walk.length === 2 && last.lookup) return `the value it looks up at ${last.name} is an async function, ${ASYNC_TAIL}`
  return `it looks up ${walk.slice(1).map((s) => s.name).join(', which looks up ')}, which is an async function, ${ASYNC_TAIL}`
}
/** A section that looks itself up: Tailwind recurses until the stack overflows. */
class Cycle extends Error {}
/** A section that had not returned after `SECTION_TIMEOUT_MS`. */
class Stopped extends Error {}
/** Review of #277 (F1) — an async function (or async generator function) returns at once,
 *  so the timeout below never fires, and its body then runs on dna's own thread, where
 *  nothing can stop it: `async () => { await null; for (;;) {} }` hung every command and
 *  wedged `dna mcp`. Such a function is never called. Tailwind would take the Promise it
 *  returns as the value, which is not an object of named values, so nothing is lost. */
const ASYNC_KINDS = new Set(['[object AsyncFunction]', '[object AsyncGeneratorFunction]'])
const isAsyncFn = (fn) => ASYNC_KINDS.has(Object.prototype.toString.call(fn))

const show = (key) => (typeof key === 'string' ? `theme('${key}')` : `theme(${JSON.stringify(key)})`)

/** Issue #324 (item 3) — the theme keys whose values Tailwind treats as colours (its own
 *  palette, `colors`, and every key a colour utility reads). A missed lookup with a `/` in
 *  it is worded as a colour with an opacity modifier only when it starts with one of these. */
const COLOUR_KEYS = new Set(['colors', 'accentColor', 'backgroundColor', 'borderColor', 'boxShadowColor', 'caretColor', 'divideColor', 'fill', 'gradientColorStops', 'outlineColor', 'placeholderColor', 'ringColor', 'ringOffsetColor', 'stroke', 'textColor', 'textDecorationColor'])

/** What in the config, outside the theme, can add to the theme Tailwind evaluates a
 *  function against — `null` when nothing does. */
function outsideTheme(config) {
  const presets = config.presets
  if (presets !== undefined && !(Array.isArray(presets) && presets.length === 0)) return 'this config lists `presets`: Tailwind evaluates the function against their themes too, and dna does not load presets'
  const plugins = config.plugins
  if (plugins == null) return null
  if (!Array.isArray(plugins)) return '`plugins` is not a list'
  for (let i = 0; i < plugins.length; i++) {
    const p = plugins[i]
    if (typeof p === 'function' && p.__isOptionsFunction) return `plugins[${i}] is a plugin with options, whose config can add to the theme Tailwind evaluates the function against, and dna does not run plugins`
    const c = p?.config
    if (c !== undefined && !(isPlainObject(c) && c.theme === undefined && c.plugins === undefined)) return `plugins[${i}] carries a config of its own, which can add to the theme Tailwind evaluates the function against, and dna does not run plugins`
  }
  return null
}

let context = null
let script = null
/** `fn()`, stopped after `SECTION_TIMEOUT_MS`. `node:vm`'s timeout terminates whatever
 *  synchronous code is running, the host realm's included, and throws an error whose `code`
 *  is `ERR_SCRIPT_EXECUTION_TIMEOUT`. Exported for core/theme-isolate-worker.mjs, which
 *  reads what a section returned (its getters are project code too) under the same stop. */
export function withinSectionTimeout(fn) {
  context ??= vm.createContext({})
  script ??= new vm.Script('__dnaSection()')
  context.__dnaSection = fn
  try { return script.runInContext(context, { timeout: SECTION_TIMEOUT_MS }) }
  finally { context.__dnaSection = undefined }
}
const withTimeout = withinSectionTimeout
export const isSectionTimeout = (e) => e?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT'

const kindOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'an array' : typeof v === 'object' ? 'an object that is not a plain one' : typeof v === 'string' ? 'a string' : typeof v === 'undefined' ? 'nothing' : `a ${typeof v}`)
const firstLine = (e) => String(e?.message ?? e).split('\n').map((l) => l.trim()).find(Boolean) || String(e)

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const isFn = (v) => typeof v === 'function'
const sides = (key) => [`theme.${key}`, `theme.extend.${key}`]

/** What evaluating `config`'s theme would call — `null` when its theme is not a plain object.
 *  `readKeys`: the read sections written as a function (base or `extend`); `otherKeys`
 *  (#324, item 2): every other theme key written as a function, which Tailwind calls when it
 *  builds; `blocked`: why nothing may be called (presets, a plugin with a config), or null.
 *  `calls` is true exactly when `resolveThemeSections` would call project code. */
export function themeFunctionPlan(config) {
  const theme = config?.theme
  if (!isPlainObject(theme)) return null
  const ext = isPlainObject(theme.extend) ? theme.extend : {}
  const readKeys = READ_SECTIONS.filter((k) => isFn(theme[k]) || isFn(ext[k]))
  const otherKeys = [...new Set([...Object.keys(theme).filter((k) => k !== 'extend' && isFn(theme[k])), ...Object.keys(ext).filter((k) => isFn(ext[k]))])].filter((k) => !READ_SECTIONS.includes(k))
  if (!readKeys.length && !otherKeys.length) return { readKeys, otherKeys, blocked: null, calls: false }
  const blocked = outsideTheme(config)
  return { readKeys, otherKeys, blocked, calls: !blocked }
}

/** The detail of one section record: `theme.spacing is a function — <why>; nothing it
 *  declares is read` (`kind: 'unread'`), or of one non-read key (`kind: 'failing'`, #324
 *  item 2). One wording, used here and by core/theme-isolate.mjs. */
export function sectionDetail(config, k, why, kind = 'unread') {
  const theme = config.theme
  const ext = isPlainObject(theme.extend) ? theme.extend : {}
  const fns = sides(k).filter((_, i) => isFn(i ? ext[k] : theme[k]))
  const lead = `${fns.join(' and ')} ${fns.length > 1 ? 'are functions' : 'is a function'} — ${why}`
  if (kind === 'failing') return `${lead}, as Tailwind calls every theme function when it builds. dna does not read theme.${k}, so nothing dna reads changes`
  const what = has(ext, k) && has(theme, k) ? `${sides(k).join(' or ')} declares` : 'it declares'
  return `${lead}; nothing ${what} is read`
}

const cache = new WeakMap()

/** `theme` (the config's `theme`, `extend` merged in per key — `mergeThemeExtend`) with each
 *  function-valued read section evaluated or removed, and `unread`: one
 *  `{ section: 'theme.<key>', detail }` per read section that was removed. `merge` is
 *  `mergeThemeExtend`, passed in so this module and core/source-tailwind-config.mjs share the
 *  one merge for a plain theme. Never throws for a section; a getter on the config itself that throws is
 *  the caller's (a config that does not load).
 *
 *  Issue #324 (item 2) — and `failing`: one `{ section: 'theme.<key>', detail }` per theme
 *  key dna does NOT read whose function throws (or looks itself up, or never returns) when
 *  it is called as Tailwind calls it. Tailwind calls every theme function when it builds, so
 *  the project's own build fails on such a key; dna used to say nothing, because it never
 *  called it. What dna reads is unchanged by this: the key's value is never used.
 *
 *  This runs project code in the calling thread. dna itself calls it only inside a worker
 *  (core/theme-isolate.mjs), where code a section schedules for later cannot hang dna. */
export function resolveThemeSections(config, merge) {
  const plan = themeFunctionPlan(config)
  const theme = config?.theme
  if (!plan || (!plan.readKeys.length && !plan.otherKeys.length)) return { theme: merge(theme), unread: [], failing: [] }
  if (cache.has(config)) return cache.get(config)
  const ext = isPlainObject(theme.extend) ? theme.extend : {}
  const { readKeys: fnKeys, otherKeys, blocked } = plan

  const out = merge(theme)
  const unread = []
  const failing = []
  // `theme.spacing is a function — <why>; nothing it declares is read`
  const describe = (k, why) => sectionDetail(config, k, why)

  if (blocked) {
    // nothing is called, so nothing is known about the keys dna does not read either
    for (const k of fnKeys) { unread.push({ section: `theme.${k}`, detail: describe(k, blocked) }); delete out[k] }
    const result = { theme: out, unread, failing }
    cache.set(config, result)
    return result
  }

  // A lookup of a key the config does not declare at its base is answered from Tailwind's
  // default theme — unless `presets: []` removed it (and no `future` flag adds a theme).
  const noDefaults = Array.isArray(config.presets) && config.presets.length === 0 && config.future === undefined
  const memo = new Map()      // key -> { value } | { error, depth }: the config's own value of a theme key
  const stack = []            // the keys being evaluated, outermost (the section) first
  let problems = []           // why the section being evaluated is not read
  const record = (e) => { problems.push(e); return e }
  const notExact = (why) => { throw record(new NotExact(why)) }
  // #324 (item 1) — the walk so far: the keys on the stack, each as looked up
  const walkOf = (keys) => keys.map((key) => ({ name: `theme.${key}`, who: 'it' }))
  // Every call of project code goes through here. `step` names what is being called, as
  // the last step of the walk an async function's detail is written from.
  const call = (fn, step) => {
    if (isAsyncFn(fn)) {
      const walk = step.lookup ? [...walkOf(stack), step] : [...walkOf(stack.slice(0, -1)), step]
      throw record(new AsyncFn(walk))
    }
    return fn(resolvePath, utils)
  }

  // The config's own value of theme key `k`: its base and `extend` parts, each evaluated
  // when it is a function, merged the way Tailwind merges them (`mergeExtensions`).
  function own(k) {
    if (memo.has(k)) {
      const m = memo.get(k)
      if (!m.error) return m.value
      // #324 (item 1) — an async function met under `k` before: the walk from THIS caller
      if (m.error instanceof AsyncFn) throw record(new AsyncFn([...walkOf(stack), ...m.error.walk.slice(m.depth)]))
      throw record(m.error)
    }
    if (stack.includes(k)) throw record(new Cycle(`it looks up theme.${k} while theme.${k} is being evaluated: an endless recursion, which Tailwind cannot resolve either`))
    stack.push(k)
    try {
      const base = theme[k]
      const parts = has(ext, k) ? [base, ext[k]] : null
      let value
      // the detail already names the function side(s): "it" unless both sides are functions
      const who = (i) => (parts && isFn(base) && isFn(ext[k]) ? sides(k)[i] : 'it')
      // the step an async function on side `i` is, in a walk (#324 item 1)
      const step = (i) => ({ name: parts ? sides(k)[i] : `theme.${k}`, who: who(i) })
      if (!parts) value = isFn(base) ? call(base, step(0)) : base
      else if (!parts.some(isFn)) value = mergeWith({}, ...parts, mergeExtensionCustomizer)
      else value = mergeWith({}, ...parts.map((p, i) => (isFn(p) ? call(p, step(i)) : p)), mergeExtensionCustomizer)
      // `fromFn`: Tailwind calls a function-valued key again on every lookup, so each caller
      // gets a value of its own (review F2) — see `resolvePath`.
      memo.set(k, { value, fromFn: isFn(base) || (parts?.some(isFn) ?? false) })
      return value
    } catch (e) {
      memo.set(k, { error: e, depth: stack.length - 1 })
      throw e
    } finally { stack.pop() }
  }

  // Tailwind's `resolvePath` (resolveConfig.js `resolveFunctionKeys`), over the config alone.
  function resolvePath(key, defaultValue) {
    const path = toPath(key)
    if (path.length === 0) return defaultValue
    const [k] = path
    if (k !== 'extend' && !has(theme, k) && !noDefaults) notExact(`it looks up ${show(key)}, and this config does not declare theme.${k} at its base: Tailwind answers that from its default theme, which dna does not load`)
    let val = k === 'extend' ? undefined : own(k)
    // Review F2 — dna computes a function-valued KEY once (`own`); Tailwind runs the function
    // again for every lookup, so what a lookup returns is never the value another caller (or
    // the theme dna reads) holds. A value under such a key is therefore handed out as a deep
    // copy, arrays included: a section that mutates what it looked up
    // (`theme('fontSize.sm')[0] = '99px'`) changes its own copy, as under Tailwind. A function
    // value met deeper in the path is called on every lookup, as Tailwind calls it, and its
    // result is returned as Tailwind returns it (a plain object copied, anything else as is).
    const fresh = k !== 'extend' && memo.get(k)?.fromFn === true
    let index = 1
    while (val !== undefined && val !== null && index < path.length) {
      val = val[path[index++]]
      if (isFn(val)) val = call(val, { name: `theme('${path.slice(0, index).join('.')}')`, lookup: true })
    }
    if (val !== undefined) return fresh || isPlainObject(val) ? cloneDeep(val) : val
    if (!Array.isArray(key)) {
      const alpha = ALPHA_PATTERN.exec(key)
      // #324 (item 3) — Tailwind reads a `/` in ANY missed lookup the same way: it looks up
      // the part before it, and applies the part after it as an opacity modifier when that
      // value parses as a colour (returning it unchanged when it does not). Under a colour
      // key that is a colour with an opacity modifier; elsewhere it is said as what it is.
      if (alpha && COLOUR_KEYS.has(k)) notExact(`it looks up ${show(key)}, a colour with an opacity modifier, which Tailwind computes and dna does not`)
      if (alpha) notExact(`it looks up ${show(key)}, which this config does not declare: Tailwind then looks up ${show(alpha[1])} instead, and applies \`${alpha[2]}\` to it only when that value parses as a colour, which dna does not check`)
    }
    return defaultValue
  }
  const helper = (name) => () => notExact(`it calls Tailwind's \`${name}\` helper, which dna does not provide`)
  const palette = new Proxy({}, Object.fromEntries(['get', 'has', 'ownKeys', 'getOwnPropertyDescriptor'].map((trap) => [trap, () => notExact("it reads Tailwind's `colors` palette, which dna does not load")])))
  const utils = { colors: palette, negative: helper('negative'), breakpoints: helper('breakpoints') }
  Object.assign(resolvePath, { theme: resolvePath, ...utils })

  // One key evaluated under the stop: its value, and what went wrong (`problems`).
  const evaluateKey = (k) => {
    problems = []
    let value
    try { value = withTimeout(() => own(k)) } catch (e) {
      if (isSectionTimeout(e)) {
        // a terminated run skips `finally`: every section it was inside is failed, and cleared
        const stopped = new Stopped(`it did not return within ${SECTION_TIMEOUT_MS / 1000} s and was stopped`)
        for (const p of stack) memo.set(p, { error: stopped, depth: 0 })
        stack.length = 0
        problems.push(stopped)
      } else if (!problems.includes(e)) problems.push(e)
    }
    return { value, first: problems[0] }
  }

  for (const k of fnKeys) {
    const { value, first } = evaluateKey(k)
    let why = null
    if (first instanceof NotExact || first instanceof Cycle || first instanceof Stopped) why = first.message
    else if (first) why = `it threw (${firstLine(first)})`
    else if (value !== undefined && !isPlainObject(value)) why = `it returned ${kindOf(value)}, not an object of named values`
    if (why) { unread.push({ section: `theme.${k}`, detail: describe(k, why) }); delete out[k] }
    else if (value === undefined) delete out[k]
    else out[k] = value
  }

  // #324 (item 2) — after every read section, so nothing read depends on these calls. Only
  // what Tailwind's build itself would fail on is named: a refusal of dna's own (a lookup
  // of Tailwind's defaults, an async function) is about dna, not the build, and says nothing.
  for (const k of otherKeys) {
    const { first } = evaluateKey(k)
    let why = null
    if (first instanceof Stopped) why = `${first.message}: Tailwind's own build would not finish on it`
    else if (first instanceof Cycle) why = `${first.message}: Tailwind's own build fails on it`
    else if (first && !(first instanceof NotExact)) why = `it threw (${firstLine(first)}): Tailwind's own build fails on it`
    if (why) failing.push({ section: `theme.${k}`, detail: sectionDetail(config, k, why, 'failing') })
  }
  const result = { theme: out, unread, failing }
  cache.set(config, result)
  return result
}
