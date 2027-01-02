/**
 * Issue #520 (M2-3, ADR-0006 §1) — the Tailwind config as a SYSTEM SOURCE: the one place dna
 * runs a `tailwind.config.*` and reads the values its theme declares (core/system-sources.mjs
 * has the contract and the registry).
 *
 * The loader below moved here from core/model.mjs unchanged (`loadTokenConfig` and what it
 * needs: the import, the reload and own-root switches of `dna mcp`, the error wording,
 * `mergeThemeExtend`, the config-file order); model.mjs re-exports every name it exported. So
 * do the execution boundary and its disclosure (#502, core/exec-config.mjs): the gate and the
 * `dna: loading <file> (this runs the file's code)` line are in `loadTokenConfig`, as before,
 * and the theme's functions are evaluated in the worker (core/theme-isolate.mjs) or, for a
 * root that is not the process's own, in the child process (core/theme-config-process.mjs).
 *
 * `TAILWIND_CONFIG.load` adds what `buildModel` did with the outcome: the theme's colours (names
 * only, as before), `fontSize`, `spacing` and `fontFamily` become `declared` entries, a
 * spacing / fontSize value that is not a length a note. Tailwind's DEFAULT theme is not loaded
 * for the old engine, as it never was: a config with only `extend` declares only what it lists.
 * Issue #537 (ADR-0006 §1) — for the learned engine's model (`opts.defaults`) the default spacing,
 * font sizes and palette are declared too (core/source-tailwind-defaults.mjs), on each axis the
 * config does not replace, each entry with `source: 'tailwind-default'`.
 */
import fs from 'node:fs'
import { resolutionProblem, escapeName, readProjectBytes, readText, readJsonGuarded, repoTop, MAX_PACKAGE_JSON, UnsafeFileError } from './safe-read.mjs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { THEME_SECTION_NOT_READ, THEME_KEY_FAILS } from './theme-sections.mjs'
import { evaluateThemeSections, fileHash } from './theme-isolate.mjs'
import { isModuleSyntaxRefusal } from './module-syntax.mjs'
import { execConfigEnabled, announceConfigExecution, EXEC_DISABLED_DETAIL } from './exec-config.mjs'
import { toPx, parseStylesheet, STYLESHEET_PARSE_LIMIT_BYTES } from './style-syntax.mjs'
import { themeFontStack } from './fonts.mjs'
import { DEFAULT_AXES, tailwindDefaults } from './source-tailwind-defaults.mjs'
import { readTailwind3, installedTailwindMajor, declaresTailwind4Build } from './tailwind-version.mjs'
import { activeTypescript, loadTypescript } from './ts-capability.mjs'
export { THEME_SECTION_NOT_READ, THEME_KEY_FAILS }

// #663 — `values` (optional): each colour name → `{ value, key }`, the leaf as the theme writes it
// (`value` a string, else null: a function, a number) and its theme key (`theme.colors.primary.500`),
// the first leaf a name is met at. The names (`out`) are what they always were.
function flattenColors(obj, prefix, out, values = null, keyPath = 'theme.colors', depth = 0) {
  // a theme is never this deep: a hostile object is a theme that cannot be read, named as the config's
  // load error (`readTheme` reads all or nothing), never a stack overflow
  if (depth > 64) throw new Error('theme.colors is nested more than 64 levels deep')
  for (const [k, v] of Object.entries(obj || {})) {
    const name = prefix ? `${prefix}-${k}` : k
    const key = `${keyPath}.${k}`
    if (v && typeof v === 'object') flattenColors(v, k === 'DEFAULT' ? prefix : name, out, values, key, depth + 1)
    else {
      const leaf = k === 'DEFAULT' ? prefix : name
      out.add(leaf)
      if (values && leaf && !values.has(leaf)) values.set(leaf, { value: typeof v === 'string' ? v : null, key })
    }
  }
}

/** True when an import failure looks like Node rejecting ESM syntax in a file it resolved
 *  as CommonJS — the exact gap this function exists to paper over. Issue #279 (item 5) —
 *  the one definition, shared with core/config-import.mjs (core/module-syntax.mjs): an
 *  `import`/`export` statement, a top-level `await` or `import.meta`. */
const looksLikeModuleSyntaxError = isModuleSyntaxRefusal

/** Import a `.js` config file that may be ESM-syntax without `"type": "module"` in its
 *  package.json. Newer Node (>=~20/22, exact version undocumented) auto-detects module
 *  syntax in an otherwise-CJS-defaulted `.js` file and imports it as ESM anyway; Node
 *  18.17 (this package's declared minimum) lacks that heuristic and throws
 *  `SyntaxError: Unexpected token 'export'`. Rather than depend on Node's own
 *  version-dependent behaviour, that one failure is retried by evaluating the file's text
 *  as an ES module in memory (`importEsmFile`, core/config-import.mjs — issue #260), with
 *  its imports resolved by Node from the config's real location. No file is written:
 *  until #260 the retry was a `.mjs` copy written beside the config, a write outside
 *  `.dna/`. The direct import is tried first and, when it works, is all that happens —
 *  the fallback module and its lexer are not even loaded. Any failure unrelated to module
 *  syntax (real syntax error, missing file, throwing config) is re-thrown untouched so
 *  the caller reports it. */
async function importConfig(configPath) {
  // #613 — Node reads the config and the package.json that scopes it with a blocking read: a FIFO
  // or a link to a device there would hang or exhaust the process before any code runs
  let st = null
  try { st = fs.statSync(configPath) } catch { /* the import names it */ }
  const unsafe = st && !st.isFile() ? `${configPath} is not a regular file` : resolutionProblem(path.dirname(configPath))
  if (unsafe) throw new Error(`not loaded: ${escapeName(unsafe)} (dna does not hand Node a file it cannot read safely)`)
  if (reloadEditedConfigs) {
    const { importFileFresh } = await import('./config-import.mjs')
    return importFileFresh(configPath, looksLikeModuleSyntaxError)
  }
  try {
    return await import(pathToFileURL(configPath).href)
  } catch (err) {
    if (path.extname(configPath) !== '.js' || !looksLikeModuleSyntaxError(err)) throw err
    const { importEsmFile } = await import('./config-import.mjs')
    return importEsmFile(configPath)
  }
}

/** Issue #261 — for a process that outlives one command (`dna mcp`). Node evaluates an
 *  imported file once per process, so a server kept the theme config it loaded first and
 *  never saw an edit to it. With this on, a config is re-imported whenever its BYTES have
 *  changed since the last successful load, and only then (`importFileFresh`,
 *  core/config-import.mjs — the same content-keyed rule #260 gave the in-memory path).
 *  Off by default and never turned on by the one-shot CLI, which imports the file once,
 *  exactly as it always has: nothing is hashed, and the reload code is not even loaded. */
let reloadEditedConfigs = false
export function reloadThemeConfigOnEdit(on = true) { reloadEditedConfigs = !!on }

/** Issue #448 — for `dna mcp` too: a server answers for the root each call names, which need
 *  not be the directory it was started in, and a theme config that reads a file by a relative
 *  path reads it from the process's directory. With this on, a config of a root that is not
 *  this process's directory is loaded in a child process started in that root
 *  (core/theme-config-process.mjs), so it reads what the CLI run there reads. Off by default:
 *  the CLI always runs in its root (`--cwd` moves it there first), and never loads that code. */
let configsInTheirRoot = false
export function loadThemeConfigInItsRoot(on = true) { configsInTheirRoot = !!on }

/** Issue #253 — which token source is the executed theme config (a `tailwind.config.*`).
 *  ONE definition, so `buildModel` and every caller that asks "is there a config, and did
 *  it load" (`dna doctor`) pick the same file. */
export const TOKEN_CONFIG_RE = /tailwind\.config\.[cm]?[jt]s$/

/** The skip-bucket name for a theme config that could not be executed. A reason of its
 *  own: it is NOT `resolver-unavailable` (that is a source file whose resolver cannot run
 *  — the optional `typescript` peer missing or incompatible; this import never uses that
 *  package) and NOT `parse-error` (a stylesheet or source file a parser rejected). */
export const CONFIG_LOAD_ERROR = 'config-load-error'

/** One-line, human-readable account of why a config import failed. The first line of the
 *  error's own message, with the project root stripped from any path in it (the message
 *  is printed beside a root-relative file name). The one case that gets words of its own
 *  is a Node that cannot import the file's TYPE at all (`ERR_UNKNOWN_FILE_EXTENSION` on a
 *  `.ts`/`.mts`/`.cts` config, on a Node without native type stripping): nothing is wrong
 *  with the config there, and saying only "Unknown file extension" would send the reader
 *  to fix a file that is fine. */
function describeConfigError(err, configPath, root) {
  let msg = String(err?.message ?? err).split('\n').map((l) => l.trim()).find(Boolean) || 'unknown error'
  if (root) {
    for (const base of [pathToFileURL(root).href + '/', root + path.sep]) msg = msg.split(base).join('')
  }
  if (err?.code === 'ERR_UNKNOWN_FILE_EXTENSION') {
    return `this Node (${process.version}) cannot import a ${path.extname(configPath)} file (${msg}) — the config itself was not evaluated; run dna on a Node that imports TypeScript natively, or provide a .js/.mjs config`
  }
  return msg
}

/** Issue #258 — `theme` with `theme.extend` folded in the way Tailwind folds it: `extend`
 *  ADDS TO a key's base object and overrides individual entries of it; it does not
 *  replace the object. This was `{ ...theme, ...theme.extend }`, a top-level spread, so a
 *  config holding both `theme.spacing` and `theme.extend.spacing` was read as the extend
 *  block alone — `spacing: { a: '8px', b: '16px' }` plus `extend.spacing: { c: '28px' }`
 *  gave `[28]` — and the same for `fontSize` and `colors`. Half a declared scale was never
 *  read, and nothing said so. Harmless-looking while the spacing array was only ever
 *  written once; destructive once `dna start --force` re-derives the array from the theme.
 *
 *  Plain objects merge key by key, recursively (Tailwind's own rule, which is what lets
 *  `extend.colors.brand: { 600: … }` add a shade to a base `colors.brand` family). Anything
 *  else — a string, a `['16px', { lineHeight }]` tuple, a function — is a leaf: the extend
 *  value replaces the base one. A key present on only one side is that side's value
 *  untouched, so a config with only `theme.X` or only `theme.extend.X` reads exactly as it
 *  did. */
const isPlainObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v)
function mergeThemeValue(base, ext) {
  if (!isPlainObject(base) || !isPlainObject(ext)) return ext
  const out = { ...base }
  for (const k of Object.keys(ext)) out[k] = k in base ? mergeThemeValue(base[k], ext[k]) : ext[k]
  return out
}
export function mergeThemeExtend(theme) {
  const out = { ...theme }
  if (!isPlainObject(theme?.extend)) return out
  for (const k of Object.keys(theme.extend)) out[k] = k in out ? mergeThemeValue(out[k], theme.extend[k]) : theme.extend[k]
  return out
}

/** Issue #261 — the skip-bucket name for a theme config that matched the token sources and
 *  was NOT the one executed. dna reads one theme config per project root, as Tailwind does
 *  (it loads exactly one — the `.js` config in the directory it runs in, else the `.cjs`,
 *  `.mjs`, `.ts`, `.cts` or `.mts` one, unless a path is given — and never merges two). Reading a
 *  second one would put names in the token model that the build never emits; saying nothing
 *  about it (what happened until #261) left half a workspace's theme unread with no trace. */
export const CONFIG_NOT_READ = 'config-not-read'

/** Tailwind's own resolution order for a config in one directory (tailwindcss 3.4,
 *  `resolveConfigPath`). */
export const TAILWIND_CONFIG_ORDER = ['.js', '.cjs', '.mjs', '.ts', '.cts', '.mts']

/** Issue #253 — find and execute the theme config among `files` (absolute paths: the
 *  `configs` of `expandTokenSources`, whose first entry is the one to read; any list of
 *  token-source files works, and is read in the order given). Returns
 *    `null`                                        — no config file among the token sources
 *    `{ path, file, loaded: true,  theme, notRead, sectionsNotRead }` — imported; `theme` is
 *                                                    `theme` merged with `theme.extend`,
 *                                                    possibly `{}` (a config that LOADED and
 *                                                    declares nothing is not a failure, and
 *                                                    is never reported as one)
 *    `{ path, file, loaded: false, reason, detail, notRead }` — the import threw
 *  `file` is root-relative. `notRead` (#261) is one `{ file, reason: CONFIG_NOT_READ,
 *  detail }` per further config that matched and was not executed — `[]` on almost every
 *  project. Never throws, and never writes: every caller, `dna doctor` included, gets the
 *  same answer for the same file (#260).
 *  `sectionsNotRead` (#277) is one `{ section, detail }` per read theme key written as a
 *  function that could not be evaluated exactly as Tailwind evaluates it
 *  (core/theme-sections.mjs) — that key is absent from `theme`; `[]` for a theme of plain
 *  values, which is read exactly as before. `keysFailing` (#324) is one `{ section, detail }`
 *  per theme key dna does NOT read whose function fails as Tailwind calls it; any call of a
 *  theme function happens in a worker thread (core/theme-isolate.mjs). `darkMode` (#358) is
 *  the config's top-level Tailwind `darkMode` setting as `readDarkModeSetting` reads it —
 *  the project's declared dark-mode variant (`darkModeVariant`, core/token-scopes.mjs). */
export async function loadTokenConfig(files, root, { onImported, announce = true, themeOwn: own = false } = {}) {
  const [twPath, ...others] = files.filter((f) => TOKEN_CONFIG_RE.test(f))
  if (!twPath) return null
  const file = path.relative(root, twPath)
  const notRead = others.map((f) => ({
    file: path.relative(root, f),
    reason: CONFIG_NOT_READ,
    detail: `dna reads one theme config per project, as Tailwind itself loads exactly one, and it read ${file}; nothing this file declares is in the token model. To have this one read instead, list it alone (or first) in tokenSources; in a workspace with a config per package, run dna inside the package`,
  }))
  // Issue #502 — the one gate: nothing below (the import, the worker, the child process) runs
  // when config execution is off, and the theme is named as not loaded
  if (!execConfigEnabled()) return { path: twPath, file, loaded: false, reason: CONFIG_LOAD_ERROR, detail: EXEC_DISABLED_DETAIL, notRead }
  // #659 — the config is read (hashed, then imported) only through the guard of core/safe-read.mjs: a
  // link to /dev/zero, a FIFO or a link out of the repository is named on the unsafe line, never read
  // and never run (the hash below once read it without a bound)
  try { readProjectBytes(twPath) } catch (e) {
    if (e instanceof UnsafeFileError) return { path: twPath, file, loaded: false, reason: CONFIG_LOAD_ERROR, detail: `not loaded: ${escapeName(e.why.replace(/ — not read$/, ''))} (dna does not hand Node a file it cannot read safely)`, notRead }
    // absent or unreadable: the import below names it, as before
  }
  // ...and the first execution in this process says so (the child process of #448 is told not to:
  // its parent has already)
  if (announce) announceConfigExecution(twPath, root)
  if (configsInTheirRoot) {
    const { loadTokenConfigInDir, sameDirectory } = await import('./theme-config-process.mjs')
    if (!sameDirectory(process.cwd(), root)) {
      return loadTokenConfigInDir(files, root, { twPath, ...(own ? { themeOwn: true } : {}), failed: (detail) => ({ path: twPath, file, loaded: false, reason: CONFIG_LOAD_ERROR, detail, notRead }) })
    }
  }
  try {
    // #324 — the bytes about to be imported, so the worker that evaluates the theme's functions
    // (core/theme-isolate.mjs) can tell if it imports different ones
    const hash = fileHash(twPath)
    const started = Date.now()
    const namespace = await importConfig(twPath)
    const importMs = Date.now() - started
    const tw = namespace.default
    // #324 — any call of the config's theme functions happens in that worker
    const { theme, unread, failing } = await evaluateThemeSections(tw, mergeThemeExtend, { file: twPath, namespace, importMs, hash, ...(onImported ? { onPlan: (plan) => onImported(plan, importMs) } : {}) })
    return { path: twPath, file, loaded: true, theme, notRead, sectionsNotRead: unread, keysFailing: failing, darkMode: readDarkModeSetting(tw), ...prefixField(readPrefixSetting(tw)), ...(own ? { themeOwn: readThemeOwn(tw) } : {}) }
  } catch (e) {
    return { path: twPath, file, loaded: false, reason: CONFIG_LOAD_ERROR, detail: describeConfigError(e, twPath, root), notRead }
  }
}

/** Issue #537 — what of Tailwind's default theme the config replaces, read without calling
 *  anything (and only when asked, `loadTokenConfig`'s `themeOwn`: the old engine reads the
 *  config's top level exactly as before): `{ keys, presets }` — `keys` the config's own `theme` keys (not `extend`): a key there
 *  replaces that axis of the default theme, where `theme.extend` adds to it; `presets` is `'empty'`
 *  for `presets: []` (no default theme at all), `'given'` for a non-empty list, else null. Null
 *  when reading it throws (a getter). Read by the learned engine only (`TAILWIND_CONFIG.load`'s
 *  `defaults`). */
function readThemeOwn(tw) {
  try {
    if (tw == null || typeof tw !== 'object') return { keys: [], presets: null }
    const theme = tw.theme
    const keys = theme != null && typeof theme === 'object' ? Object.keys(theme).filter((k) => k !== 'extend') : []
    const p = tw.presets
    return { keys, presets: p === undefined ? null : Array.isArray(p) && p.length === 0 ? 'empty' : 'given' }
  } catch {
    return null
  }
}

/** Issue #358 — the config's own `darkMode` key, read without calling anything: `{ set,
 *  value, presets }` (`presets`: the config lists a non-empty `presets`, which can set it when
 *  the config does not), or `{ error }` when reading it throws (a getter). */
function readDarkModeSetting(tw) {
  try {
    if (tw == null || typeof tw !== 'object') return { set: false, value: undefined, presets: false }
    const value = tw.darkMode // read as Tailwind reads it: any property, own or inherited
    const presets = tw.presets !== undefined && !(Array.isArray(tw.presets) && tw.presets.length === 0)
    return { set: value !== undefined, value, presets }
  } catch (e) {
    return { error: e?.message ?? String(e) }
  }
}

// ── the class prefix (#2) ─────────────────────────────────────────────────────

/** The skip reason of a Tailwind 3 `prefix` dna could not read (`themeConfigSkips`, core/model.mjs). */
export const CLASS_PREFIX_NOT_READ = 'class-prefix-not-read'

const prefixField = (prefix) => (prefix ? { prefix } : {})
/** What a config says of its `prefix`, when it is neither `{ value }` nor `{ why }` (it sets one dna
 *  could not read): it plainly sets none, or dna cannot see all of what sets it. */
const NO_PREFIX = Object.freeze({ none: true })
const UNSEEN = Object.freeze({ unseen: true })
/** The config's `prefix` as it loaded, or its nearest preset's, as Tailwind reads it: the config first
 *  (`exports.default` when it has one), then its presets, the last one first, and the first that has
 *  the key decides, also when it is `undefined`. `{ value }`, `{ why }` when it is no string or reading
 *  it throws, `UNSEEN` when only a preset written as a function (never called) could set it, or null
 *  when nothing has it. */
function readPrefixSetting(tw) {
  const seen = new Set() // a preset listed twice, or inside itself, is read once
  const read = (c) => {
    if (typeof c === 'function') return UNSEEN
    if (c == null || typeof c !== 'object' || seen.has(c)) return null
    seen.add(c)
    if (Object.prototype.hasOwnProperty.call(c, 'prefix')) {
      const value = c.prefix
      if (value == null) return NO_PREFIX
      return typeof value === 'string' ? { value } : { why: `it is a ${typeof value}, not a string` }
    }
    let unseen = null
    if (Array.isArray(c.presets)) for (const p of [...c.presets].reverse()) { const r = read(p); if (r?.unseen) unseen = r; else if (r) return r }
    return unseen
  }
  try {
    return read(tw?.default ?? tw)
  } catch {
    return { why: 'reading it throws' }
  }
}

/** The config's `prefix` read from its source, which is never run:
 *   - `{ value }`: a string written in the exported object or a preset of it (through `as` / `satisfies`,
 *     a `const` of the file, a spread of an object of the file);
 *   - `{ why }`: the file sets it in a way only running it can tell (computed, in one branch, in a
 *     function call, assigned to the object later);
 *   - `{ none: true }`: every part of the exported object is in the file and none sets it;
 *   - `{ unseen: true }`: none seen, and something in or outside the file could set it.
 *  The plain answers, `value` and `none`, are given only when every use of each object they rest on is
 *  one this knows to leave it alone (`isHarmless`, or the place it was read at). An object used in any
 *  other way, such as passed to a function, can be changed there. Each name is read once, so the
 *  cost is linear in the file. */
export function staticPrefixSetting(ts, file, text) {
  const ext = path.extname(file)
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /^\.[cm]?ts$/.test(ext) ? ts.ScriptKind.TS : ts.ScriptKind.JSX)
  // what does not parse is no config: the failed load names it
  if (sf.parseDiagnostics?.length) return UNSEEN
  const K = ts.SyntaxKind
  const OTHER = { why: 'it is not a plain string written in the file' }
  const IN_CALL = { why: 'the config is the result of a function call, which can change it' }
  const CHANGED = { why: 'something after it in the file can change it' }
  const NO_PRESET = Object.freeze({ none: true }) // the object has `presets`, and none of them has a prefix
  const isSet = (s) => s?.value !== undefined || s?.why !== undefined
  // an object as what its `prefix` and its `presets` say, null when it has no such key, and whether it
  // has a `default`, which Tailwind takes in place of `module.exports`
  const empty = { own: null, presets: null, inner: false }
  const unseen = { own: UNSEEN, presets: UNSEEN, inner: false }, other = { ...empty, own: OTHER }
  /** `next` written after `was`. An empty prefix that may have changed is as unknown as none would be. */
  const over = (was, next) => (next === null ? was : next === UNSEEN && isSet(was) && was.value !== '' ? CHANGED : next)
  const sets = (o) => isSet(o.own) || isSet(o.presets)
  /** Sets one that is not `''`: a function handed an empty prefix is one handed none. */
  const warns = (o) => [o.own, o.presets].some((s) => s?.why !== undefined || !!s?.value)
  const settle = ({ own, presets }) => (own === UNSEEN ? (isSet(presets) ? OTHER : UNSEEN) : own ?? (presets === NO_PRESET ? NO_PREFIX : presets) ?? NO_PREFIX)
  /** One of several objects, and which one is not known. */
  const oneOf = (list) => (list.some(sets) ? other : list.every((o) => o.own === list[0].own && o.presets === list[0].presets) ? { ...list[0], inner: list.some((o) => o.inner) } : unseen)
  const unwrap = (e) => {
    while (e && (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression?.(e) || ts.isSatisfiesExpression?.(e) || ts.isAwaitExpression(e))) e = e.expression
    return e
  }
  const isAssignment = (e) => ts.isBinaryExpression(e) && e.operatorToken.kind >= K.FirstAssignment && e.operatorToken.kind <= K.LastAssignment

  // ── the file's top-level names
  const names = new Map() // name → { init, fixed, node }
  for (const st of sf.statements) {
    if (ts.isVariableStatement(st)) {
      const fixed = (st.declarationList.flags & ts.NodeFlags.Const) !== 0
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) names.set(d.name.text, { init: d.initializer, fixed, node: d.name })
    } else if (ts.isFunctionDeclaration(st) && st.name) names.set(st.name.text, { init: st, fixed: true, node: st.name })
  }
  const texts = new Map()
  /** A value read as text: `{ value }`, `NO_PREFIX` for `undefined` and `null`, else `OTHER`. */
  const textOf = (e) => {
    e = unwrap(e)
    if (!e) return OTHER
    if (ts.isStringLiteralLike(e)) return { value: e.text }
    if (e.kind === K.NullKeyword) return NO_PREFIX
    if (!ts.isIdentifier(e)) return OTHER
    if (e.text === 'undefined') return NO_PREFIX
    if (!texts.has(e.text)) {
      texts.set(e.text, OTHER) // a name defined by itself
      const c = names.get(e.text)
      if (c?.fixed) texts.set(e.text, textOf(c.init))
    }
    return texts.get(e.text)
  }
  /** `{ on, key }` of `on.key` / `on['key']`; `key` null when it is not written there. */
  const member = (e) => {
    e = unwrap(e)
    if (e && ts.isPropertyAccessExpression(e)) return { on: unwrap(e.expression), key: e.name.text }
    if (e && ts.isElementAccessExpression(e)) return { on: unwrap(e.expression), key: textOf(e.argumentExpression).value ?? null }
    return null
  }
  const EXPORTS = 'module.exports' // no name of a variable
  /** The name an object is known by: a variable's, `EXPORTS`, or null. */
  const nameOfObject = (e) => {
    if (e && ts.isIdentifier(e)) return e.text === 'exports' ? EXPORTS : e.text
    const m = member(e)
    return m?.key === 'exports' && ts.isIdentifier(m.on) && m.on.text === 'module' ? EXPORTS : null
  }

  // ── every use of a name, and every place that can set a prefix, in the whole file
  const uses = new Map() // name → its identifiers, `EXPORTS` holding `module` and `exports`
  const assigned = new Map() // name → the expressions assigned to it
  const given = new Map() // name → the arguments of calls made on it (`presets.push(…)`, `Object.assign(c, …)`)
  const exported = [] // { value, plain, cjs }
  let written = false // some object's `prefix` is assigned, deleted or defined
  const push = (map, name, v) => { if (name) { if (!map.has(name)) map.set(name, []); map.get(name).push(v) } }
  const around = (n) => { let p = n.parent; while (p && unwrap(p) !== p) p = p.parent; return p }
  /** Whether nothing but `module.exports` itself can hold what is assigned to it here. */
  const isPlain = (n) => { for (n = around(n); isAssignment(n); n = around(n)) if (nameOfObject(unwrap(n.left)) !== EXPORTS) return false; return ts.isExpressionStatement(n) && ts.isSourceFile(n.parent) }
  const known = new Set() // identifiers used in a place that leaves the object as it is
  const isName = (n) => { // a key or a member's name, not a use of a variable
    const p = n.parent
    return (ts.isPropertyAccessExpression(p) && p.name === n) || ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isAccessor(p)) && p.name === n) || (ts.isBindingElement(p) && p.propertyName === n)
  }
  const visit = (n) => {
    if (ts.isIdentifier(n)) { if (!isName(n)) push(uses, n.text === 'module' || n.text === 'exports' ? EXPORTS : n.text, n) }
    else if (isAssignment(n)) {
      const left = unwrap(n.left), m = member(left)
      const target = ts.isIdentifier(left) ? left : m?.on && ts.isIdentifier(m.on) ? m.on : null
      if (nameOfObject(left) === EXPORTS) {
        if (n.operatorToken.kind === K.EqualsToken) known.add(target)
        if (!ts.isIdentifier(left)) exported.push({ value: n.right, plain: n.operatorToken.kind === K.EqualsToken && isPlain(n), cjs: true })
      } else if (m?.key === 'default' && nameOfObject(m.on) === EXPORTS) exported.push({ value: n.right, plain: isPlain(n), cjs: true, inner: true })
      else if (ts.isIdentifier(left)) push(assigned, left.text, n.right)
      if (m?.key === 'prefix') written = true
    } else if (ts.isDeleteExpression(n)) { if (member(n.expression)?.key === 'prefix') written = true }
    else if (ts.isCallExpression(n)) {
      const m = member(n.expression)
      if (m && (m.key === 'defineProperty' || m.key === 'set') && n.arguments[1] && textOf(n.arguments[1]).value === 'prefix') written = true
      if (m) for (const on of [m.on, member(m.on)?.on, ts.isIdentifier(m.on) && /^(?:Object|Reflect)$/.test(m.on.text) ? unwrap(n.arguments[0]) : null]) push(given, nameOfObject(on), n.arguments)
    } else if (ts.isExportAssignment(n)) exported.push({ value: n.expression, plain: true })
    else if (ts.isExportSpecifier(n) && n.name.text === 'default' && !n.parent.parent.moduleSpecifier) exported.push({ value: n.propertyName ?? n.name, plain: true })
    ts.forEachChild(n, visit)
  }
  visit(sf)
  for (const c of names.values()) known.add(c.node)
  /** A use that reads or writes another key of the object (`config.plugins.push(…)`). */
  const isHarmless = (id) => {
    let e = id, p = around(e)
    if (ts.isTypeQueryNode(p)) return true // `typeof config` in a type
    if (id.text === 'module') { // `module.exports`, or another key of `module`
      const m = member(p)
      if (!m || m.on !== id || m.key === null) return false
      if (m.key !== 'exports') return true
      e = p; p = around(e)
    }
    const m = member(p)
    if (!m || m.on !== e || m.key === null || /^\d+$/.test(m.key) || ['prefix', 'presets', 'length'].includes(m.key)) return false
    if (m.key === 'default') { const a = around(p); return nameOfObject(e) === EXPORTS && isAssignment(a) && unwrap(a.left) === p }
    const call = around(p)
    return !((ts.isCallExpression(call) || ts.isTaggedTemplateExpression(call)) && unwrap(call.expression ?? call.tag) === p)
  }

  // ── the objects: read once to learn which uses are the reader's own, then with every name that has
  // another use held open
  let open = new Set()
  let objects, lists, readHere, readAside, aside
  const reached = new Set()
  const use = (id) => { reached.add(id.text); if (!aside) known.add(id) }
  /** Read without taking the place for a harmless one: what is passed to a function can be changed. */
  const inside = (f) => { const was = aside; aside = true; try { return f() } finally { aside = was } }
  const anySets = (args) => inside(() => args.some((a) => !ts.isSpreadElement(a) && warns(objectOf(a))))
  const isGiven = (name) => (given.get(name) ?? []).some(anySets) || anySets(assigned.get(name) ?? [])
  const held = (name, o) => {
    if (!open.has(name)) return o
    return isGiven(name) ? other : { ...o, own: over(o.own, UNSEEN), presets: over(o.presets, UNSEEN) }
  }
  const named = (id) => {
    const name = id.text, c = names.get(name)
    use(id)
    if (!c || (c.init && !ts.isFunctionDeclaration(c.init) && c.init.end > id.pos)) return unseen // not in the file, or not yet set here
    if (!objects.has(name)) {
      objects.set(name, unseen) // an object defined by itself
      objects.set(name, held(name, c.init ? objectOf(c.init) : unseen))
    }
    return objects.get(name)
  }
  const returned = (fn) => {
    if (fn.body && !ts.isBlock(fn.body)) return [objectOf(fn.body)]
    const out = []
    const walk = (n) => { if (ts.isReturnStatement(n)) { if (n.expression) out.push(objectOf(n.expression)) } else if (!ts.isFunctionLike(n)) ts.forEachChild(n, walk) }
    if (fn.body) ts.forEachChild(fn.body, walk)
    return out
  }
  const presetsOf = (e) => {
    e = unwrap(e)
    if (ts.isIdentifier(e) && names.get(e.text)?.init) {
      const name = e.text, c = names.get(name)
      use(e)
      if (c.init.end > e.pos) return UNSEEN
      if (!lists.has(name)) {
        lists.set(name, UNSEEN)
        const list = presetsOf(c.init)
        lists.set(name, !open.has(name) ? list : isSet(list) || isGiven(name) ? OTHER : UNSEEN)
      }
      return lists.get(name)
    }
    if (!ts.isArrayLiteralExpression(e)) return UNSEEN
    let found = null
    for (const p of [...e.elements].reverse()) { // the last preset that has the key decides
      const o = ts.isSpreadElement(p) ? unseen : objectOf(p)
      const r = o.own === null && (o.presets === null || o.presets === NO_PRESET) ? null : settle(o)
      if (isSet(r)) return found === UNSEEN ? OTHER : r
      if (r === NO_PREFIX && found !== UNSEEN) return r
      if (r === UNSEEN) found = UNSEEN
    }
    return found ?? NO_PRESET
  }
  /** Each expression is read once, and once more for what is passed on (`inside`). */
  function objectOf(e) {
    e = unwrap(e)
    if (!e) return unseen
    const memo = aside ? readAside : readHere
    if (!memo.has(e)) memo.set(e, readObject(e))
    return memo.get(e)
  }
  function readObject(e) {
    if (ts.isIdentifier(e)) return e.text === 'undefined' ? empty : named(e)
    // `module.exports = exports = {…}`
    if (isAssignment(e) && e.operatorToken.kind === K.EqualsToken && nameOfObject(unwrap(e.left)) === EXPORTS) return objectOf(e.right)
    if (isAssignment(e)) return inside(() => { const o = objectOf(e.right); return sets(o) ? other : unseen })
    if (ts.isConditionalExpression(e)) return oneOf([objectOf(e.whenTrue), objectOf(e.whenFalse)])
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind
      if (op === K.AmpersandAmpersandToken) return oneOf([empty, objectOf(e.right)])
      return op === K.BarBarToken || op === K.QuestionQuestionToken ? oneOf([objectOf(e.left), objectOf(e.right)]) : unseen
    }
    if (ts.isFunctionLike(e)) return inside(() => (returned(e).some(sets) ? other : unseen))
    if (ts.isCallExpression(e)) {
      const m = member(e.expression)
      // the config is a wrapper's first argument; what follows is the wrapper's own options
      const args = m && ts.isIdentifier(m.on) && m.on.text === 'Object' && m.key === 'assign' ? [...e.arguments] : e.arguments.slice(0, 1)
      if (anySets(args)) return { ...empty, own: IN_CALL }
      return !m && anySets([e.expression]) ? other : unseen
    }
    if (ts.isLiteralExpression(e) || [K.NullKeyword, K.TrueKeyword, K.FalseKeyword].includes(e.kind)) return empty
    if (!ts.isObjectLiteralExpression(e)) return unseen
    let { own, presets, inner } = empty
    for (const p of e.properties) { // the last one that sets it applies
      if (ts.isSpreadAssignment(p)) { const o = objectOf(p.expression); own = over(own, o.own); presets = over(presets, o.presets); inner ||= o.inner; continue }
      const key = ts.isComputedPropertyName(p.name) ? textOf(p.name.expression).value ?? null : p.name.text
      if (key === null) { own = over(own, UNSEEN); presets = over(presets, UNSEEN); continue }
      const value = ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : null
      if (key === 'prefix') own = value ? textOf(value) : OTHER
      else if (key === 'presets') presets = value ? presetsOf(value) : UNSEEN
      else if (key === 'default') inner = true
    }
    return { own, presets, inner }
  }
  const result = () => {
    objects = new Map(); lists = new Map(); readHere = new Map(); readAside = new Map(); aside = false
    const last = exported.filter((x) => x.inner).pop() ?? exported[exported.length - 1]
    if (!last) return unseen
    let o = objectOf(last.value)
    if (exported.length > 1 && exported.some((x) => !x.plain || x.inner !== last.inner || x.cjs !== last.cjs)) o = exported.some((x) => sets(objectOf(x.value))) ? other : unseen
    else if (!last.plain) o = sets(o) ? other : unseen
    if (last.cjs) o = held(EXPORTS, o)
    return last.cjs && !last.inner && o.inner ? (sets(o) ? other : unseen) : o
  }
  result()
  open = new Set([EXPORTS, ...reached].filter((name) => (uses.get(name) ?? []).some((id) => !known.has(id) && !isHarmless(id))))
  const answer = settle(result())
  return written ? OTHER : answer
}

/** The longest class prefix dna reads, in characters. */
const MAX_CLASS_PREFIX = 64
/** Why `value` is no prefix a class can carry (a class holds no space and is printed), or null. */
const prefixProblem = (value) => (value.length > MAX_CLASS_PREFIX ? `it is longer than ${MAX_CLASS_PREFIX} characters` : /[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(value) ? 'it holds a space or a control character, which no class name has' : null)

/** The project's `tailwind.config.*` at `root` in Tailwind's own order, or null. */
function rootConfig(root) {
  for (const ext of TAILWIND_CONFIG_ORDER) { const p = path.join(root, `tailwind.config${ext}`); if (fs.existsSync(p)) return p }
  return null
}

/** Which Tailwind the project's own files show, for a project whose version is not known (`files`, its
 *  token sources): 4 when package.json lists a `@tailwindcss/*` build package of Tailwind 4 or a
 *  stylesheet imports `tailwindcss` itself, 3 when a stylesheet has `@tailwind base` or `components`,
 *  null when nothing does or both do. */
function tailwindShown(root, files, top) {
  const seen = new Set()
  if (declaresTailwind4Build(root)) seen.add(4)
  for (const file of files) {
    if (!/\.(?:css|pcss|postcss|scss|less)$/i.test(file)) continue
    const text = readText(file, STYLESHEET_PARSE_LIMIT_BYTES, top)
    if (text == null || !text.includes('tailwind')) continue
    let css
    try { css = parseStylesheet(file, text) } catch { continue } // the CSS source names a file that does not parse
    css.walkAtRules((r) => {
      const name = r.name.toLowerCase()
      if (name === 'tailwind' && /^(?:base|components)$/.test(r.params.trim())) seen.add(3)
      else if (name === 'import' && /^(?:url\(\s*)?["']?tailwindcss(?:\/(?:index|theme|preflight)(?:\.css)?)?(?=["'\s);]|$)/.test(r.params.trim())) seen.add(4)
      else if (name === 'import' && /^(?:url\(\s*)?["']?tailwindcss\/(?:base|components)(?=["'.\s);]|$)/.test(r.params.trim())) seen.add(3)
    })
  }
  return seen.size === 1 ? [...seen][0] : null
}

/**
 * Issue #2: the project's Tailwind 3 class prefix (`tw-` of `tw-p-4`): `{ prefix, problem, fix }`.
 * Never guessed from the classes in the source files. In this order:
 *   1. the config dna loaded (`tc`, `loadTokenConfig`'s outcome): its `prefix`, or a preset's. One that
 *      sets none is an answer: no prefix;
 *   2. a config that did not load (`--no-exec-config`, an error) or is not among the token sources:
 *      its source, read through the TypeScript parser, never run, when that says it;
 *   3. `tailwind.prefix` of the root's components.json, when there is no config or the config could
 *      not tell. Only one that ends in `-`: Tailwind 4 writes its prefix there without one, and it
 *      is a variant (`tw:p-4`).
 * A project known to be on another Tailwind major has none: Tailwind 4's `tw:` is read as the
 * variant it is. Where no version is known, the files decide (`tailwindShown`, `files` the token
 * sources), and a prefix with no `-` that either could mean is not used. `problem` (`{ file, section,
 * reason, detail }`): the config sets a `prefix` dna could not read or place, and what it did instead;
 * `fix` how to clear it. The quoted prefix is never a hostile one (`prefixProblem`).
 */
export async function resolveClassPrefix(root, tc, files = []) {
  const none = { prefix: '', problem: null }
  const file = tc?.path ?? rootConfig(root)
  const top = repoTop(root)
  const written = readJsonGuarded(path.join(root, 'components.json'), MAX_PACKAGE_JSON, top)?.tailwind?.prefix
  const components = typeof written === 'string' && written.endsWith('-') && !prefixProblem(written) ? written : ''
  let set = UNSEEN, mentions = false
  if (tc?.loaded || tc?.prefix) set = tc.prefix ?? NO_PREFIX
  else if (file) {
    const text = readText(file, MAX_PACKAGE_JSON, top)
    mentions = !!text?.includes('prefix')
    // with no such word in it and no components.json, both answers are "no prefix"
    const ts = text != null && (components || mentions) ? activeTypescript().ts ?? await loadTypescript(root) : null
    // the parser throws on a file nested thousands deep: the failed load names the file
    if (ts) try { set = staticPrefixSetting(ts, file, text) } catch { set = UNSEEN }
  }
  const why = set.why ?? (set.value === undefined ? null : prefixProblem(set.value))
  const prefix = !why && !set.unseen ? set.value ?? '' : components
  // only running the config can tell: its source sets a prefix, or says the word and dna cannot rule it out
  const unread = !!why || (!!set.unseen && mentions)
  if (!prefix && !unread) return none
  const known = readTailwind3(root)
  if (known.declared && !known.assumed && !known.why) return none
  const problem = (detail) => ({ file: path.relative(root, file), section: 'prefix', reason: CLASS_PREFIX_NOT_READ, detail })
  const UNUSED = 'classes are read as if there were none, so a class that carries the prefix is not checked'
  if (!known.assumed) {
    const major = installedTailwindMajor(root) ?? tailwindShown(root, files, top)
    if (major !== null && major !== 3) return none
    if (major === null && !why && prefix && !prefix.endsWith('-')) return { prefix: '', problem: problem(`the config sets the class prefix ${JSON.stringify(prefix)} and dna could not tell whether the project uses Tailwind 3 (${prefix}p-4) or Tailwind 4 (${prefix}:p-4): ${UNUSED}. List tailwindcss with its version in package.json`), fix: 'list tailwindcss with its version in package.json' }
  }
  if (!why) return { prefix, problem: null, ...(unread ? { unread } : {}) }
  const then = prefix ? `classes are read with the prefix ${JSON.stringify(prefix)} of components.json` : UNUSED
  return { prefix, unread: true, problem: problem(`the config sets a class prefix and dna could not read it: ${why}${tc?.loaded ? '' : ' (the config was not loaded)'}; ${then}. Write it as a plain string`), fix: `write prefix in ${path.relative(root, file)} as a plain string` }
}

/** `resolveClassPrefix` for a step that builds no token model (`dna similar`), `sources` its expanded
 *  token sources: from the config's source when that says it, so the step runs no config it did not
 *  run before; the config is loaded only when its source has the word `prefix` and only running it can
 *  tell what it sets. */
export async function classPrefixWithoutModel(root, { configs, files }) {
  const written = await resolveClassPrefix(root, configs.length ? { path: configs[0], loaded: false } : null, files)
  if (!written.unread || !configs.length || !execConfigEnabled()) return written
  return resolveClassPrefix(root, await loadTokenConfig(configs, root), files)
}

/** The skip reason of a theme `spacing` / `fontSize` value that is not a length dna reads as px
 *  (#277): `dna start` names each one with it. */
export const UNCLASSIFIED_VALUE = 'unclassified-value'

/** Issue #520 — the theme of a config that loaded, read as `buildModel` read it (#253, #277,
 *  #284): every colour name (`flattenColors`), every `fontSize` and `spacing` key whose value
 *  is a length, every `fontFamily` key that is a font list; a `fontSize` / `spacing` value that
 *  is not a length is a note. All or nothing: a theme that throws half-way leaves nothing behind
 *  and the config counts as not loaded (`tc.loaded = false`, with the error), as before. */
function readTheme(tc, root) {
  try {
    const theme = tc.theme
    const themeColors = new Set(), colorValues = new Map(), themeFonts = new Map(), themeSpacing = [], themeRadius = [], notLengths = []
    const themeStacks = Object.entries(isPlainObject(theme.fontFamily) ? theme.fontFamily : {}).map(([key, val]) => ({ key, stack: themeFontStack(val) })).filter((t) => t.stack)
    flattenColors(theme.colors, '', themeColors, colorValues)
    for (const [name, val] of Object.entries(theme.fontSize || {})) {
      const size = Array.isArray(val) ? val[0] : val
      const px = toPx(size)
      if (px != null) themeFonts.set(name, px)
      else notLengths.push({ section: 'theme.fontSize', key: name, value: size })
    }
    // theme.spacing (or extend.spacing) is the project's own DECLARED spacing scale —
    // unlike colors/fontSize this key is only ever present when a project authored it
    // itself (this raw import never merges Tailwind's own huge default palette), so
    // its presence genuinely means "the codebase declared these exact steps."
    for (const [name, val] of Object.entries(theme.spacing || {})) {
      const px = toPx(val)
      if (px != null) themeSpacing.push({ name, px })
      else notLengths.push({ section: 'theme.spacing', key: name, value: val })
    }
    // #663 — theme.borderRadius (or extend.borderRadius): the project's declared radius steps, by key
    for (const [name, val] of Object.entries(isPlainObject(theme.borderRadius) ? theme.borderRadius : {})) {
      const px = typeof val === 'string' || typeof val === 'number' ? toPx(val) : null
      if (px != null) themeRadius.push({ name, px })
      // a `var()` reference (shadcn: `var(--radius)`, `calc(var(--radius) - 2px)`) is no unreadable
      // value: it is declared with no px, and `dna start` names it with the theme's other references
      else if (typeof val === 'string' && /var\(/i.test(val)) themeRadius.push({ name, px: null, value: val })
      else notLengths.push({ section: 'theme.borderRadius', key: name, value: val })
    }
    const declared = [
      // #663 — a colour also carries its leaf as written (`value`, null when it is not a string) and
      // its theme key, so `dna start` can record the theme's palette under the theme's names
      ...[...themeColors].map((name) => ({ kind: 'color', name, file: tc.file, ...(colorValues.has(name) ? { value: colorValues.get(name).value, key: colorValues.get(name).key } : {}) })),
      ...[...themeFonts].map(([name, px]) => ({ kind: 'fontSize', name, px, file: tc.file })),
      ...themeSpacing.map(({ name, px }) => ({ kind: 'spacing', name, px, file: tc.file })),
      ...themeStacks.map(({ key, stack }) => ({ kind: 'fontFamily', name: key, stack, file: tc.file })),
      ...themeRadius.map(({ name, px, value }) => ({ kind: 'radius', name, px, ...(px == null ? { value } : {}), file: tc.file, key: `theme.borderRadius.${name}` })),
    ]
    return { declared, valuesNotRead: notLengths }
  } catch (e) {
    tc.loaded = false
    tc.reason = CONFIG_LOAD_ERROR
    tc.detail = describeConfigError(e, tc.path, root)
    return { declared: [], valuesNotRead: [] }
  }
}

/** The skip reason of Tailwind's default theme not declared for a config that names presets: a
 *  preset can replace any axis of it, and dna does not read a preset's theme (#537). */
export const DEFAULTS_NOT_DECLARED = 'tailwind-defaults-not-declared'

/** Issue #537 — the default entries (core/source-tailwind-defaults.mjs) a loaded Tailwind 3 config
 *  keeps: none with `presets: []`, or with presets dna does not read (a note says so); else each
 *  axis whose `theme` key the config does not set itself, without the names its theme declares on
 *  that axis (`theme.extend` adds to the default: a name it sets is the config's own entry). */
function tailwindConfigDefaults(tc, own, valuesNotRead = []) {
  const o = tc.themeOwn
  if (!o || o.presets === 'empty') return { declared: [], notes: [] }
  if (o.presets === 'given') return { declared: [], notes: [{ file: tc.file, reason: DEFAULTS_NOT_DECLARED, detail: 'the config names presets, which can replace any part of Tailwind\'s default theme, and dna does not read a preset\'s theme; no default spacing, font size or colour is declared' }] }
  const declared = []
  for (const axis of DEFAULT_AXES) {
    if (o.keys.includes(axis.theme3)) continue
    const skip = new Set(own.filter((d) => d.kind === axis.kind).map((d) => d.name))
    const section = `theme.${axis.theme3}`
    // #754 — a name the theme sets to a value dna does not read (`sm: 'var(--fs-sm)'`), or may set (a
    // section not read): the default stays declared, as before, marked as not known to be the px it has
    const sectionUnread = (tc.sectionsNotRead ?? []).some((s) => s.section === section)
    const unread = new Set(valuesNotRead.filter((v) => v.section === section).map((v) => v.key))
    declared.push(...tailwindDefaults(axis.kind, 3, skip).map((d) => ({ ...d, file: tc.file, ...(axis.kind === 'fontSize' && (sectionUnread || unread.has(d.name)) ? { valueUnread: true } : {}) })))
  }
  return { declared, notes: [] }
}

/** The skip reason of Tailwind 3's default spacing scale assumed for a config that did not
 *  load (#638): a note, not a skip (nothing dna reads is missing that was not already named by the
 *  config-load-error). */
export const DEFAULTS_ASSUMED = 'tailwind-defaults-assumed'

/** Issue #638 — the config did not load (a load error, or `--no-exec-config`): when the project is
 *  on Tailwind 3 (core/tailwind-version.mjs, read statically), declare Tailwind 3's default SPACING
 *  scale, origin `default`, as a loaded config with no override would. The theme the config could
 *  not give is unknown: a `theme.extend` value is missed, and so is a full `theme.spacing`
 *  replacement; the line says so.
 *  Not assumed: font sizes, colours and radius. Measured on the corpus replay (ADR-0006, #638):
 *  declaring `text-xs`..`text-9xl` made every frequent arbitrary 10/11/13/15px size a near miss of a
 *  declared step (declared outranks usage), +6 blocked commits and none of the two expected cleared;
 *  spacing alone clears them and moves no other finding. Colours: a config that replaces
 *  `theme.colors` is common. Radius: the engine declares no default radius scale. Returns
 *  `{ declared, notes, assumed }` — `assumed` goes on the outcome, for the start/check line. */
function assumedTailwind3Defaults(tc, root) {
  const v = readTailwind3(root)
  if (!v.assumed) return { declared: [], notes: [], assumed: v.why ? { assumed: false, why: v.why } : null }
  const declared = []
  for (const axis of DEFAULT_AXES) {
    if (axis.kind !== 'spacing') continue // see above: only spacing is assumed
    declared.push(...tailwindDefaults(axis.kind, 3).map((d) => ({ ...d, file: tc.file })))
  }
  const detail = `Tailwind 3 defaults assumed (tailwindcss ${v.version}: ${v.via}, read without running anything): the default spacing scale is declared, but a theme override in this config is not known (a theme.extend value is missed; a full theme.spacing replacement would be missed)`
  return { declared, notes: [{ file: tc.file, reason: DEFAULTS_ASSUMED, detail }], assumed: { assumed: true, version: v.version, via: v.via, detail } }
}

/** Issue #520 — the Tailwind config system source (contract: core/system-sources.mjs).
 *  `opts.configs`: the token sources that are theme configs, first the one to run
 *  (`expandTokenSources(…).configs`, core/model.mjs). → `{ declared, modes, notes, outcome }`:
 *    - `declared`: `{ kind: 'color' | 'fontSize' | 'spacing' | 'fontFamily' | 'radius', name, px?,
 *      stack?, value?, key?, file }`, in the theme's order, colours first (#663: a colour also
 *      carries its leaf as written and its theme key; `radius` is `theme.borderRadius`);
 *    - `modes`: the config's `darkMode` setting (`{ kind: 'darkMode', file, setting }`) once it
 *      loaded — `darkModeVariant` (core/token-scopes.mjs) still reads it from `outcome`;
 *    - `notes`: what was not read — the config that did not load (`config-load-error`, the
 *      exec-disabled case included), a theme key not evaluated (`theme-section-not-read`), a
 *      further config not run (`config-not-read`), a key whose function fails
 *      (`theme-key-fails`, not a skip) and a value that is not a length (`unclassified-value`);
 *    - `outcome`: `loadTokenConfig`'s record (the model's `tokenConfig`), null without a config.
 *  `opts.readTheme: false` returns that outcome without reading the theme (`declared` empty).
 *  `opts.defaults` (#537, the learned engine's model only) also declares Tailwind's default
 *  spacing, font sizes and palette on each axis the config does not replace (`source:
 *  'tailwind-default'`); without it `declared` is exactly what it always was. */
export const TAILWIND_CONFIG = Object.freeze({
  id: 'tailwind-config',
  detect: (root, { configs = [] } = {}) => configs.some((f) => TOKEN_CONFIG_RE.test(f)),
  async load(root, { configs = [], readTheme: read = true, defaults = false } = {}) {
    const tc = await loadTokenConfig(configs, root, defaults && read ? { themeOwn: true } : {})
    if (!tc) return { declared: [], modes: [], notes: [], outcome: null }
    // `readTheme: false` — the loader's outcome alone, the theme not read into `declared`:
    // `dna doctor` asks only whether the config loads and what its darkMode is, as it always
    // did, so a theme whose values throw when read (a getter, a Symbol) does not change its answer
    const { declared, valuesNotRead } = tc.loaded && read ? readTheme(tc, root) : { declared: [], valuesNotRead: [] }
    const notes = [
      ...(tc.loaded ? [] : [{ file: tc.file, reason: tc.reason, detail: tc.detail }]),
      ...(tc.loaded ? (tc.sectionsNotRead ?? []).map((s) => ({ file: tc.file, section: s.section, reason: THEME_SECTION_NOT_READ, detail: s.detail })) : []),
      ...tc.notRead.map((s) => ({ file: s.file, reason: s.reason, detail: s.detail })),
      ...(tc.loaded ? (tc.keysFailing ?? []).map((s) => ({ file: tc.file, section: s.section, reason: THEME_KEY_FAILS, detail: s.detail })) : []),
      ...valuesNotRead.map((v) => ({ file: tc.file, reason: UNCLASSIFIED_VALUE, ...v })),
    ]
    const modes = tc.loaded ? [{ kind: 'darkMode', file: tc.file, setting: tc.darkMode }] : []
    // #537 — learned engine only: Tailwind's default theme, on each axis the config does not replace
    if (defaults && tc.loaded && read) {
      const d = tailwindConfigDefaults(tc, declared, valuesNotRead)
      declared.push(...d.declared)
      notes.push(...d.notes)
    }
    // #638 — learned engine only: the config did not load, so Tailwind 3's defaults are assumed
    // when the project is on Tailwind 3; the outcome says so (or why not), for the model's line
    if (defaults && read && !tc.loaded) {
      const a = assumedTailwind3Defaults(tc, root)
      declared.push(...a.declared)
      notes.push(...a.notes)
      if (a.assumed) tc.defaultsAssumed = a.assumed
    }
    return { declared, modes, notes, outcome: tc }
  },
})
