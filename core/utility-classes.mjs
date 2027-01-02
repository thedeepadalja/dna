/**
 * Issue #368 — two warn rules over the class strings dna already reads (a JSX `className`,
 * the `cn()` / `clsx()` calls inside it, and `@apply`), for a project with a Tailwind setup:
 *
 *   unknown-utility          a class that looks like a utility of a token axis (`text-`,
 *                            `bg-`, `p-`, `rounded-`, …) and is no class the project's Tailwind
 *                            makes, when a real one is within an edit distance of 2:
 *                            `text-heding → did you mean text-heading?`
 *   contradicting-utilities  two utilities of one static string, with the same variants, that
 *                            set the same CSS property (`p-2 p-4`), naming which one applies
 *
 * Founder decision: warn, and only when sure. Every class this cannot be sure about is left
 * alone — unknown is not a typo:
 *   - which classes exist is asked of the PROJECT's own Tailwind, in a child process
 *     (core/utility-classes-child.mjs): never a list dna carries, never a guess. When it
 *     cannot be asked (not installed, a major version other than 3 or 4, no stylesheet that
 *     imports Tailwind 4, the load failed or timed out), one named line says the rule did not
 *     run, why, and how many classes were not checked;
 *   - a theme key or identity token name, an arbitrary value (`p-[13px]`), a class some
 *     stylesheet of the project defines (`@layer components`, a plain `.card`, `@utility`) and
 *     a class with no near real one are never findings;
 *   - a token touching an interpolation (`text-${size}`, `'bg-' + tone`) is not a whole class
 *     and is not read; neither is a string compared with `===` or passed to a function that is
 *     not a class helper.
 *
 * Contradictions use `check:cn`'s conflict model: the project's own cn() helper when the config
 * names one (`cn.module`), else the project's tailwind-merge (`twMerge`). Only tokens of ONE
 * static string are compared, so the branches of a conditional are never compared with each
 * other. Each pair the conflict model names is then decided on Tailwind's own CSS
 * (`pairVerdict`): which class applies — inside `cn()` / `twMerge()` the later one (they drop the
 * earlier), in a plain string or `@apply` the one Tailwind's stylesheet puts later, whichever is
 * written first — and a finding only when EVERY property the other class sets is set by the one
 * that applies (`pl-4 px-2` in a plain string is not one; tailwind-merge's custom-class guess, the hazard
 * `check:cn` guards, never becomes one). When Tailwind cannot be asked, the rule does not run.
 *
 * Both rules are in the rule table only for a project with a Tailwind setup
 * (`hasTailwindSetup`): a project without one runs exactly as before.
 */
import { packageJsonText, readProjectText, resolutionProblem, escapeName } from './safe-read.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fork } from 'node:child_process'
import { createRequire } from 'node:module'
import { TOKEN_CONFIG_RE, STYLESHEET_RE, parseStylesheet } from './model.mjs'
import { parseJsonText } from './json-text.mjs'
import { splitClassToken, splitModifier, isArbitraryBase, cssClassNamesOf } from './class-names.mjs'
import { trackChild } from './child-reaper.mjs'
import { execConfigEnabled, announceConfigExecution } from './exec-config.mjs'
export { classStringsOf, applyClassString } from './class-names.mjs'

export const UNKNOWN_UTILITY = 'unknown-utility'
export const CONTRADICTING_UTILITIES = 'contradicting-utilities'
export const UTILITY_RULES = [UNKNOWN_UTILITY, CONTRADICTING_UTILITIES]

/** The token-axis utility prefixes `unknown-utility` reads (`<prefix>-…`): colour, spacing,
 *  radius and type. A class of any other prefix is never one of its findings. */
export const AXIS_PREFIXES = Object.freeze([
  'bg', 'text', 'border', 'border-x', 'border-y', 'border-t', 'border-r', 'border-b', 'border-l', 'border-s', 'border-e',
  'ring', 'ring-offset', 'outline', 'divide', 'fill', 'stroke', 'shadow', 'decoration', 'accent', 'caret', 'placeholder', 'from', 'via', 'to',
  'p', 'px', 'py', 'pt', 'pr', 'pb', 'pl', 'ps', 'pe', 'm', 'mx', 'my', 'mt', 'mr', 'mb', 'ml', 'ms', 'me',
  'gap', 'gap-x', 'gap-y', 'space-x', 'space-y',
  'rounded', 'rounded-t', 'rounded-r', 'rounded-b', 'rounded-l', 'rounded-s', 'rounded-e', 'rounded-tl', 'rounded-tr', 'rounded-br', 'rounded-bl', 'rounded-ss', 'rounded-se', 'rounded-es', 'rounded-ee',
  'font', 'leading', 'tracking',
].sort((a, b) => b.length - a.length))
const axisPrefixOf = (base) => AXIS_PREFIXES.find((p) => base.startsWith(`${p}-`) && base.length > p.length + 1) ?? null

/** The packages whose presence in a project's `package.json` is a Tailwind setup. */
const TAILWIND_PACKAGE = (name) => name === 'tailwindcss' || name.startsWith('@tailwindcss/')

/**
 * Whether `root` has a Tailwind setup, without running anything: a `tailwind.config.*` at the
 * root, one named on its own in `tokenSources`, or `tailwindcss` / an `@tailwindcss/*`
 * package among the root `package.json`'s dependencies (Tailwind 4 needs no config file).
 * The two rules are in the project's rule table only then (core/lint.mjs `gateRules`).
 */
export function hasTailwindSetup(root, tokenSources) {
  try { if (fs.readdirSync(root).some((f) => TOKEN_CONFIG_RE.test(f))) return true } catch { /* no root listing: no config there */ }
  for (const p of Array.isArray(tokenSources) ? tokenSources : typeof tokenSources === 'string' ? [tokenSources] : []) {
    if (typeof p === 'string' && TOKEN_CONFIG_RE.test(p) && !/[*?[\]{}]/.test(p)) { try { if (fs.statSync(path.resolve(root, p)).isFile()) return true } catch { /* not there */ } }
  }
  try {
    const pkg = parseJsonText(packageJsonText(root))
    for (const k of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      const deps = pkg?.[k]
      if (deps && typeof deps === 'object' && Object.keys(deps).some(TAILWIND_PACKAGE)) return true
    }
  } catch { /* no package.json, or one that is not JSON: no dependency read */ }
  return false
}

// ── the checks ───────────────────────────────────────────────────────────────

/** Every token name the project's model knows (identity and theme): a class whose value is
 *  one of them is the project's own name, never a typo of a Tailwind class. */
function projectTokenNames(model) {
  const names = new Set([...(model.colorTokens ?? []), ...(model.fontTokens?.keys?.() ?? [])])
  for (const k of ['fontNamesByPx', 'radiusNamesByPx', 'spacingNamesByPx']) for (const list of model[k]?.values?.() ?? []) for (const n of list) names.add(n)
  for (const k of ['fontNameByPx', 'radiusNameByPx', 'spacingNameByPx']) for (const n of model[k]?.values?.() ?? []) names.add(n)
  return names
}

/** The project's Tailwind package, found from `root` as Node finds it: `{ dir, version, major }`,
 *  or `{ reason, detail }` when it is not installed or its version is not one dna asks. */
export function locateTailwind(root) {
  let pj
  const unsafe = resolutionProblem(root, ['tailwindcss']) // #613: Node reads these package.json files with a blocking read
  if (unsafe) return { reason: 'tailwind-load-failed', detail: `not looked up: ${escapeName(unsafe)}, not a regular package.json, so dna does not ask Node to resolve tailwindcss` }
  try { pj = createRequire(path.join(root, '__dna__.js')).resolve('tailwindcss/package.json') }
  catch { return { reason: 'tailwind-not-installed', detail: 'no tailwindcss package is installed where Node finds it from the project root; install the project\'s dependencies (npm install) and re-run' } }
  let version
  try { version = String(JSON.parse(fs.readFileSync(pj, 'utf8')).version ?? '') } catch (e) { return { reason: 'tailwind-load-failed', detail: `could not read ${pj}: ${e.message}` } }
  const major = Number(/^(\d+)\./.exec(version)?.[1])
  if (major !== 3 && major !== 4) return { reason: 'tailwind-version-unsupported', detail: `tailwindcss ${version || '(no version)'} is installed; dna asks Tailwind 3 or 4 which classes exist, and this version is neither` }
  return { dir: path.dirname(pj), version, major }
}

/** The conflict model `check:cn` reads: `{ kind: 'cn', path }` when the config names a cn()
 *  module that exists, else `{ kind: 'tailwind-merge', path, version }` from the project, else
 *  `{ reason, detail }`. */
export function locateMerge(root, cfg) {
  const mod = cfg?.cn?.module
  if (typeof mod === 'string' && mod && fs.existsSync(path.join(root, mod))) return { kind: 'cn', path: path.join(root, mod) }
  const unsafe = resolutionProblem(root, ['tailwind-merge']) // #613
  if (unsafe) return { reason: 'conflict-model-unavailable', detail: `tailwind-merge was not looked up: ${escapeName(unsafe)}, not a regular package.json` }
  const req = createRequire(path.join(root, '__dna__.js'))
  try {
    const main = req.resolve('tailwind-merge')
    let version = null
    try { version = JSON.parse(fs.readFileSync(req.resolve('tailwind-merge/package.json'), 'utf8')).version ?? null } catch { /* an exports map without package.json: the version is only not named */ }
    return { kind: 'tailwind-merge', path: main, version }
  } catch {
    return { reason: 'conflict-model-unavailable', detail: 'it uses check:cn\'s conflict model — your cn() helper (the config\'s "cn": { "module": … }) or tailwind-merge — and the config names no cn module and tailwind-merge is not installed where Node finds it from the project root' }
  }
}

export const UTILITY_TIMEOUT_MS = 30_000

/** Issue #502 — asking the project's Tailwind runs its config and plugins in a child process, so
 *  with config execution off it is not asked: the rules that need its answer are named as not run. */
const EXEC_DISABLED = { reason: 'exec-disabled', detail: 'not run (exec disabled): the project\'s Tailwind answers this by loading its config and plugins, which runs their code, and dna was run with --no-exec-config (or execConfig: false)' }
/** Issue #502 — the files Tailwind 4 will load as code for the entry stylesheets `entries` (absolute):
 *  each `@config "<path>"` and `@plugin "<path>"` in them, resolved as the child resolves them
 *  (core/utility-classes-child.mjs `loadModule`): a relative or absolute path from the
 *  stylesheet's directory, a package as Node finds it from there. One that cannot be resolved is
 *  left out: the child names that failure itself. */
export function tailwindModulesIn(entries) {
  const out = []
  for (const entry of entries) {
    let ast
    try { ast = parseStylesheet(entry, readProjectText(entry)) } catch { continue }
    const base = path.dirname(entry)
    ast.walkAtRules((at) => {
      if (at.name !== 'config' && at.name !== 'plugin') return
      const m = /^\s*(["'])([^"']+)\1/.exec(at.params ?? '')
      if (!m) return
      try { out.push(m[2].startsWith('.') || path.isAbsolute(m[2]) ? path.resolve(base, m[2]) : createRequire(path.join(base, '__dna__.js')).resolve(m[2])) } catch { /* the child names it */ }
    })
  }
  return out
}

/** Say that the files a job makes the project's Tailwind load are about to run: a Tailwind 3
 *  config, or a Tailwind 4 stylesheet's `@config` / `@plugin` files (once per file per process;
 *  the model's own load of a config has said so already). Call it only where the job is sent. */
function announceJob(job, root) {
  if (job?.major === 3 && job.configPath) announceConfigExecution(job.configPath, root)
  if (job?.major === 4) for (const f of tailwindModulesIn(job.entries)) announceConfigExecution(f, root)
  return job
}

/** Run the child (core/utility-classes-child.mjs) on `job` in `root`, killed after `timeoutMs`.
 *  → its answer, or `{ type: 'failed', message }`. */
function askChild(root, job, timeoutMs) {
  return new Promise((resolve) => {
    let child
    try {
      child = fork(new URL('./utility-classes-child.mjs', import.meta.url), [], { cwd: root, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
    } catch (e) { resolve({ type: 'failed', message: `could not start the process that asks Tailwind (${e.message})` }); return }
    // #368 review — killed with dna on exit, SIGTERM, SIGINT and SIGHUP (core/child-reaper.mjs, #448's)
    const untrack = trackChild(child)
    child.stdout?.resume(); child.stderr?.resume()
    let settled = false
    const finish = (answer) => { if (settled) return; settled = true; clearTimeout(timer); try { child.kill('SIGKILL') } catch { /* gone */ } untrack(); resolve(answer) }
    const timer = setTimeout(() => finish({ type: 'failed', reason: 'tailwind-timeout', message: `the project's Tailwind did not answer within ${timeoutMs / 1000}s (the process asking it was stopped)` }), timeoutMs)
    child.on('message', (m) => { if (m?.type === 'result' || m?.type === 'failed') finish(m) })
    child.on('error', (e) => finish({ type: 'failed', message: `the process that asks Tailwind failed: ${e.message}` }))
    child.on('exit', (code, signal) => finish({ type: 'failed', message: `the process that asks Tailwind ended before answering (${signal ?? `exit ${code}`})` }))
    child.send(job)
  })
}

/** The stylesheets Tailwind 4 starts from: those whose parsed `@import`s name `tailwindcss` or a
 *  file of it (`tailwindcss/utilities`), among `files` (root-relative). */
export function tailwindEntries(root, files) {
  const out = []
  for (const f of files) {
    if (!STYLESHEET_RE.test(f)) continue
    let ast
    try { ast = parseStylesheet(f, readProjectText(path.join(root, f))) } catch { continue }
    let found = false
    ast.walkAtRules('import', (at) => {
      const m = /^\s*(?:url\(\s*)?(["'])([^"']+)\1/.exec(at.params ?? '')
      if (m && (m[2] === 'tailwindcss' || m[2].startsWith('tailwindcss/'))) found = true
    })
    if (found) out.push(path.join(root, f))
  }
  return out
}

/** The class names the stylesheets `files` (root-relative) define — see `cssClassNamesOf`. A
 *  stylesheet that cannot be read or parsed defines none here; the coverage pass and the token
 *  model name it on their own. */
export function stylesheetClassNames(root, files, into = { names: new Set(), prefixes: new Set() }) {
  for (const f of files) {
    if (!STYLESHEET_RE.test(f)) continue
    try { cssClassNamesOf(parseStylesheet(f, readProjectText(path.join(root, f))), into) } catch { /* not read here */ }
  }
  return into
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * The two checks over `strings` (`[{ file, line, tokens, merge }]`, the class strings in the
 * run's scope), for the rules that are on (`on: { unknown, contradicting }`).
 *   `defined` — `{ names, prefixes }`: the class names the project's stylesheets define;
 *   `stylesheets` — root-relative stylesheets to look for Tailwind 4's entry in.
 * → `{ findings: [{ rule, file, line, value, suggestions? , pair? }], notRun: [{ rule, reason,
 *   detail, unchecked }], how }`. Starts the child only when some class needs Tailwind's
 *   answer; a run with none starts nothing and returns nothing.
 */
export async function runUtilityChecks({ root, cfg, model, strings, defined, stylesheets, on, timeoutMs = UTILITY_TIMEOUT_MS, classes = [], classStylesheets = null }) {
  const result = { findings: [], notRun: [], how: null, classes: null }
  // #469 — exact classes another step needs Tailwind's answer about (`dna check --fix`, the
  // prefer-token-class hint), asked in the SAME question when they are asked of the same Tailwind
  // entry stylesheets; `result.classes` is then `askTailwindClasses`' answer. A Tailwind that did
  // not answer here is not asked again for them: one run waits for Tailwind once.
  const classList = [...new Set(classes)]
  const classJob = classList.length ? tailwindJob(root, model, classStylesheets ?? stylesheets) : null
  const tokenNames = projectTokenNames(model)
  // #2: the project's Tailwind 3 class prefix: a token without it is no utility and is not asked
  // about; a stylesheet defines a class, and Tailwind is asked about it, by its name as written
  const prefix3 = model.classPrefix ?? ''
  const isDefined = (s) => {
    const { stem } = splitModifier(s.base)
    for (const n of [s.raw, prefix3 + s.base, prefix3 + stem, s.negative ? `-${prefix3}${s.base}` : null]) if (n && defined.names.has(n)) return true
    for (const p of defined.prefixes) if ((prefix3 + s.base).startsWith(p)) return true
    return false
  }
  // unknown-utility: the tokens Tailwind must be asked about
  const candidates = new Map() // raw → { raw, base, stem, modifier, lead, trail, sites }
  if (on.unknown) strings.forEach((str, si) => { for (const raw of str.tokens) {
    const s = splitClassToken(raw, prefix3)
    if (!s || isArbitraryBase(s.base)) continue
    const prefix = axisPrefixOf(s.base)
    if (!prefix) continue
    const { stem, modifier } = splitModifier(s.base)
    const value = stem.slice(prefix.length + 1)
    if (tokenNames.has(value) || isDefined(s)) continue
    let c = candidates.get(raw)
    if (!c) { c = { raw, base: s.base, stem, modifier, lead: s.lead, trail: s.trail, sites: [] }; candidates.set(raw, c) }
    c.sites.push({ file: str.file, line: str.line, si })
  } })
  // contradicting-utilities: the tokens of one string, grouped by their variants and `!`
  const groups = [] // { str, tokens, bases, splits }
  if (on.contradicting) strings.forEach((str, si) => {
    const byKey = new Map()
    for (const raw of new Set(str.tokens)) {
      const s = splitClassToken(raw, prefix3)
      if (!s) continue
      const key = `${s.variants}|${s.important ? '!' : ''}`
      if (!byKey.has(key)) byKey.set(key, [])
      byKey.get(key).push(s)
    }
    for (const list of byKey.values()) if (list.length > 1) groups.push({ str, si, tokens: list.map((s) => s.raw), bases: list.map((s) => (prefix3 ? s.raw.slice(s.variants.length + (s.important === '!' ? 1 : 0), s.raw.length - s.trail.length) : `${s.negative ? '-' : ''}${s.base}`)), splits: list, ...(prefix3 ? { bare: list.map((s) => `${s.variants}${s.important === '!' ? '!' : ''}${s.negative ? '-' : ''}${s.base}${s.trail}`) } : {}) })
  })
  if (!candidates.size && !groups.length) {
    if (classList.length) result.classes = classJob.reason ? noClasses(classJob) : classesFrom(await askChild(root, { root, tailwind: classJob, merge: null, candidates: [], classes: classList, groups: [] }, timeoutMs), classJob.version, classList)
    return result
  }

  const tw = locateTailwind(root)
  let twJob = null, twProblem = null
  if (tw.reason) twProblem = tw
  else if (!execConfigEnabled()) twProblem = EXEC_DISABLED
  else if (tw.major === 3) twJob = announceJob({ major: 3, root, dir: tw.dir, version: tw.version, configPath: model.tokenConfig?.path ?? v3ConfigAt(root) }, root)
  else {
    const entries = tailwindEntries(root, stylesheets)
    if (entries.length) twJob = announceJob({ major: 4, root, dir: tw.dir, version: tw.version, entries }, root)
    else twProblem = { reason: 'tailwind-entry-not-found', detail: `tailwindcss ${tw.version} is installed and no stylesheet dna reads (includePaths, tokenSources) has an @import of "tailwindcss" — Tailwind 4 knows its classes only from that stylesheet; add it to tokenSources` }
  }
  const merge = groups.length ? locateMerge(root, cfg) : null
  const mergeJob = merge && !merge.reason ? merge : null
  if (twJob && mergeJob?.kind === 'cn') announceConfigExecution(mergeJob.path, root) // #502: the child imports the project's cn() helper — only when the job is sent to it (twJob)
  const fold = classList.length && twJob && !classJob.reason && sameEntries(twJob, classJob)

  // nothing is asked without Tailwind: both rules then do not run (#368 review)
  const answer = twJob
    ? await askChild(root, {
        root,
        tailwind: twJob,
        merge: mergeJob,
        candidates: twJob ? [...candidates.values()].map(({ sites, ...c }) => c) : [],
        groups: mergeJob ? groups.map((g) => ({ tokens: g.tokens, bases: g.bases, ...(g.bare ? { bare: g.bare } : {}) })) : [],
        ...(prefix3 ? { prefix: prefix3 } : {}),
        ...(fold ? { classes: classList } : {}),
      }, timeoutMs)
    : null
  if (classList.length) {
    if (fold) result.classes = classesFrom(answer, twJob.version, classList)
    else if (classJob.reason) result.classes = noClasses(classJob)
    // the question above went unanswered (a timeout, a load that failed): not asked again
    else if (answer && (answer.type === 'failed' || (answer.tailwind && !answer.tailwind.ok))) result.classes = classesFrom(answer, classJob.version, classList)
    else result.classes = classesFrom(await askChild(root, { root, tailwind: classJob, merge: null, candidates: [], classes: classList, groups: [] }, timeoutMs), classJob.version, classList)
  }
  if (answer?.type === 'failed') {
    twProblem = { reason: answer.reason ?? 'tailwind-load-failed', detail: answer.message }
  } else if (answer?.tailwind && !answer.tailwind.ok) {
    // an @import / @plugin / @config that failed is named as such (#368 review), not as Tailwind
    const named = answer.tailwind.reason === 'stylesheet-import-failed' || answer.tailwind.reason === 'module-load-failed'
    twProblem = { reason: answer.tailwind.reason, detail: named ? `tailwindcss ${tw.version} is installed, and ${answer.tailwind.detail}` : `tailwindcss ${tw.version} could not be loaded: ${answer.tailwind.detail}` }
  }
  if (answer?.tailwind?.ok) result.how = answer.tailwind.how

  // ── unknown-utility findings ──
  if (candidates.size && twProblem) result.notRun.push({ rule: UNKNOWN_UTILITY, ...twProblem, unchecked: candidates.size })
  else if (candidates.size && answer?.type === 'result') {
    const loaded = new Set(answer.cssClasses ?? [])
    const loadedPrefixes = [...loaded].filter((n) => n.endsWith('-*')).map((n) => n.slice(0, -1))
    for (const c of candidates.values()) {
      const a = answer.candidates?.[c.raw]
      if (!a || a.valid || !a.suggestions?.length) continue
      if (loaded.has(c.base) || loaded.has(c.stem) || loadedPrefixes.some((p) => c.base.startsWith(p))) continue
      const value = `${c.raw} → did you mean ${a.suggestions.join(' or ')}?`
      for (const site of c.sites) result.findings.push({ rule: UNKNOWN_UTILITY, file: site.file, line: site.line, value, suggestions: a.suggestions, si: site.si })
    }
  }

  // ── contradicting-utilities findings ──
  // #368 review (Lead) — every pair is decided on Tailwind's own CSS: the properties each class
  // sets, and which one the stylesheet puts later. Without Tailwind it does not run.
  if (groups.length && twProblem) result.notRun.push({ rule: CONTRADICTING_UTILITIES, reason: twProblem.reason, detail: `it decides each pair on Tailwind's own CSS (the properties each class sets, and which one the stylesheet puts later), and Tailwind could not be asked: ${twProblem.detail}`, unchecked: groups.length })
  else if (groups.length && merge?.reason) result.notRun.push({ rule: CONTRADICTING_UTILITIES, ...merge, unchecked: groups.length })
  else if (groups.length && answer?.type === 'result') {
    if (answer.merge && !answer.merge.ok) result.notRun.push({ rule: CONTRADICTING_UTILITIES, reason: answer.merge.reason, detail: answer.merge.reason === 'cn-load-failed' ? `your cn() helper (${path.relative(root, mergeJob.path)}) could not be loaded: ${answer.merge.detail}` : `tailwind-merge could not be loaded: ${answer.merge.detail}`, unchecked: groups.length })
    else groups.forEach((g, gi) => {
      for (const p of answer.groups?.[gi] ?? []) {
        const a = g.splits[p.i], b = g.splits[p.j]
        // #2: tailwind-merge merges prefixed classes only when it is configured with the prefix,
        // and dna has not seen the project's helper: whether it merges these two is not known
        const unsure = prefix3 && mergeJob?.kind === 'tailwind-merge' ? g.str.merge : null
        const verdict = pairVerdict(a.raw, b.raw, p, unsure ? null : g.str.merge, g.str.mergeUnknown ?? unsure ?? null)
        if (!verdict) continue
        result.findings.push({ rule: CONTRADICTING_UTILITIES, file: g.str.file, line: g.str.line, value: `${a.raw} ${b.raw} → ${verdict.text}`, pair: { first: a.raw, second: b.raw, applies: verdict.applies }, si: g.si })
      }
    })
  }
  // in the order the strings were read (file by file, line by line), unknown-utility first;
  // the sort is stable, so the order within one string is the order found
  result.findings.sort((x, y) => x.si - y.si || (x.rule === y.rule ? 0 : x.rule === UNKNOWN_UTILITY ? -1 : 1))
  for (const f of result.findings) delete f.si
  return result
}

/**
 * #369 — which of `classes` (plain class names, no variants) the project's own Tailwind makes,
 * asked through the same child and the same rules as `unknown-utility` above: never a list dna
 * carries. → `{ valid: Set<string>, css: Map<class, css>, problem: null }`, or `{ valid: empty,
 * css: empty, problem: { reason, detail } }` when Tailwind could not be asked (not installed, a
 * major version other than 3 or 4, no stylesheet that imports Tailwind 4, the load failed or
 * timed out). `css` (#469) is the CSS Tailwind makes for each valid class. `dna check --fix`
 * writes a token class only when it is in `valid` and its CSS is this colour (core/fix.mjs).
 */
export async function askTailwindClasses({ root, model, stylesheets, classes, timeoutMs = UTILITY_TIMEOUT_MS }) {
  const job = tailwindJob(root, model, stylesheets)
  if (job.reason) return noClasses(job)
  const list = [...new Set(classes)]
  return classesFrom(await askChild(root, { root, tailwind: job, merge: null, candidates: [], classes: list, groups: [] }, timeoutMs), job.version, list)
}

/** #469 — the job that asks the project's Tailwind (`locateTailwind`, then Tailwind 3's config or
 *  Tailwind 4's entry stylesheets among `stylesheets`), or `{ reason, detail }`. */
function tailwindJob(root, model, stylesheets) {
  const tw = locateTailwind(root)
  if (tw.reason) return { reason: tw.reason, detail: tw.detail }
  if (!execConfigEnabled()) return { ...EXEC_DISABLED }
  if (tw.major === 3) return announceJob({ major: 3, root, dir: tw.dir, version: tw.version, configPath: model.tokenConfig?.path ?? v3ConfigAt(root) }, root)
  const entries = tailwindEntries(root, stylesheets)
  if (!entries.length) return { reason: 'tailwind-entry-not-found', detail: `tailwindcss ${tw.version} is installed and no stylesheet dna reads (includePaths, tokenSources) has an @import of "tailwindcss" — Tailwind 4 knows its classes only from that stylesheet; add it to tokenSources` }
  return announceJob({ major: 4, root, dir: tw.dir, version: tw.version, entries }, root)
}
const sameEntries = (a, b) => a.major === b.major && (a.major === 3 ? a.configPath === b.configPath : a.entries.length === b.entries.length && a.entries.every((e) => b.entries.includes(e)))
const noClasses = (problem) => ({ valid: new Set(), css: new Map(), problem: { reason: problem.reason, detail: problem.detail } })
/** #469 — `askTailwindClasses`' answer from the child's: `{ valid, css, problem }`. */
function classesFrom(answer, version, list) {
  if (answer?.type === 'failed') return noClasses({ reason: answer.reason ?? 'tailwind-load-failed', detail: answer.message })
  if (answer?.tailwind && !answer.tailwind.ok) return noClasses({ reason: answer.tailwind.reason, detail: `tailwindcss ${version} could not be loaded: ${answer.tailwind.detail}` })
  const valid = new Set(), css = new Map()
  for (const c of list) { const a = answer?.classes?.[c]; if (a?.valid === true) { valid.add(c); css.set(c, a.css) } }
  return { valid, css, problem: null }
}

/**
 * #368 review — whether a pair the conflict model names is a contradiction, and what to say.
 * `p` holds the CSS properties each class sets (`propsI` the first, `propsJ` the second) and
 * which one Tailwind's stylesheet puts later (`cssLater`). A class is only reported as having no
 * effect when EVERY property it sets is set by the class that applies — `pl-4 px-2` in a plain
 * string is not one (pl-4 applies and px-2 still sets the right padding):
 *   - inside `cn()` / `twMerge()` (`merge`, the helper's name) the later class applies;
 *   - in a plain string or `@apply`, the one the stylesheet puts later, whatever the order
 *     written; when that order is not known, only two classes setting exactly the same
 *     properties are reported, without naming one;
 *   - (#473 review) inside a `classHelpers` helper not known to merge (`mergeUnknown`, its name):
 *     the later class applies if it merges and the stylesheet's later one if not, so only two
 *     classes setting exactly the same properties are reported, as "keep one", naming no winner.
 * → `{ text, applies }`, or null.
 */
export function pairVerdict(first, second, p, merge, mergeUnknown = null) {
  const I = new Set(p.propsI ?? []), J = new Set(p.propsJ ?? [])
  // coverage is judged on the expanded sets (a logical shorthand covers its physical sides);
  // what is printed stays the properties as Tailwind wrote them
  const covered = (x, y) => x.size > 0 && (([ex, ey]) => [...ex].every((q) => ey.has(q)))([expandLogical(x), expandLogical(y)])
  const props = (x) => [...x].sort().join(', ')
  // #472 — "both set X" only when the class that applies writes every property X names (Tailwind
  // 3, or two classes writing the same properties); when it covers them only through a logical
  // shorthand (Tailwind 4's `px-2` writes padding-inline), each class's own properties are named
  const sets = (l, L, w, W) => [...L].every((q) => W.has(q))
    ? `both set ${props(L)}`
    : `${l} sets ${props(L)}; ${w} sets ${props(W)}, which ${W.size === 1 ? 'includes' : 'include'} ${L.size === 1 ? 'it' : 'them'}`
  if (merge) return covered(I, J) ? { text: `${sets(first, I, second, J)}: ${merge}() keeps the later one, ${second}; remove ${first}`, applies: second } : null
  if (mergeUnknown) return covered(I, J) && covered(J, I) ? { text: `${sets(first, I, second, J)}: which one applies depends on whether ${mergeUnknown}() merges, which dna does not know; keep one`, applies: null } : null
  if (p.cssLater) {
    const [w, l, W, L] = p.cssLater === 'i' ? [first, second, I, J] : [second, first, J, I]
    return covered(L, W) ? { text: `${sets(l, L, w, W)}: ${w} applies (Tailwind's stylesheet puts it later, whatever the order written); remove ${l}`, applies: w } : null
  }
  return covered(I, J) && covered(J, I) ? { text: `${sets(first, I, second, J)}: which one applies depends on the order of Tailwind's stylesheet, not the order written; keep one`, applies: null } : null
}

/**
 * #459 — the logical shorthands, and the properties each one sets. Tailwind 4 writes `px-2` as
 * `padding-inline` and `pl-4` as `padding-left`; the two overlap on the left side though no
 * property name is shared. `physical` are the sides the shorthand sets in a horizontal
 * writing mode (`-inline` → left/right, `-block` → top/bottom); `logical` are the longhands
 * of its own axis, which it sets exactly. `-inline-start` / `-inline-end` are NOT mapped to a
 * physical side: which side they are depends on the text direction.
 */
const LOGICAL_SHORTHANDS = (() => {
  const out = new Map()
  const axes = { inline: ['left', 'right'], block: ['top', 'bottom'] }
  for (const [axis, [a, b]] of Object.entries(axes)) {
    for (const base of ['padding', 'margin', 'scroll-padding', 'scroll-margin']) {
      out.set(`${base}-${axis}`, { physical: [`${base}-${a}`, `${base}-${b}`], logical: [`${base}-${axis}-start`, `${base}-${axis}-end`] })
    }
    out.set(`inset-${axis}`, { physical: [a, b], logical: [`inset-${axis}-start`, `inset-${axis}-end`] })
    for (const part of ['width', 'style', 'color']) {
      out.set(`border-${axis}-${part}`, { physical: [`border-${a}-${part}`, `border-${b}-${part}`], logical: [`border-${axis}-start-${part}`, `border-${axis}-end-${part}`] })
    }
    // `border-inline` sets width, style and colour of both sides
    const parts = ['width', 'style', 'color']
    out.set(`border-${axis}`, { physical: parts.flatMap((x) => [`border-${a}-${x}`, `border-${b}-${x}`]), logical: parts.flatMap((x) => [`border-${axis}-${x}`, `border-${axis}-start-${x}`, `border-${axis}-end-${x}`]) })
  }
  return out
})()

/** `props` with every logical shorthand's longhands added, and a shorthand added back when
 *  both of its physical sides are there (`padding-left` + `padding-right` set `padding-inline`
 *  exactly) — nothing else: `padding` and the other-axis shorthands are left as they are. */
export function expandLogical(props) {
  const out = new Set(props)
  for (const [short, { physical, logical }] of LOGICAL_SHORTHANDS) {
    if (props.has(short)) for (const q of [...physical, ...logical]) out.add(q)
    else if (physical.every((q) => props.has(q))) out.add(short)
  }
  return out
}

/** Tailwind 3's own pick of a config at the project root (its extension order). */
function v3ConfigAt(root) {
  for (const ext of ['.js', '.cjs', '.mjs', '.ts', '.cts', '.mts']) {
    const p = path.join(root, `tailwind.config${ext}`)
    if (fs.existsSync(p)) return p
  }
  return null
}

/** The printed line for a rule that did not run (`notRun` entry). */
export const utilityNotRunLine = (n) => `${n.rule} did not run (${n.reason}) — ${n.detail}; ${n.rule === UNKNOWN_UTILITY ? `${plural(n.unchecked, 'class name')} not checked against your Tailwind` : `${plural(n.unchecked, 'class group')} not compared`} — dna does not guess without it. To turn the rule off: "rules": { "${n.rule}": { "severity": "off" } }`
