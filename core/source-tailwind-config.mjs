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
import { resolutionProblem, escapeName, readProjectBytes, UnsafeFileError } from './safe-read.mjs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { THEME_SECTION_NOT_READ, THEME_KEY_FAILS } from './theme-sections.mjs'
import { evaluateThemeSections, fileHash } from './theme-isolate.mjs'
import { isModuleSyntaxRefusal } from './module-syntax.mjs'
import { execConfigEnabled, announceConfigExecution, EXEC_DISABLED_DETAIL } from './exec-config.mjs'
import { toPx } from './style-syntax.mjs'
import { themeFontStack } from './fonts.mjs'
import { DEFAULT_AXES, tailwindDefaults } from './source-tailwind-defaults.mjs'
import { readTailwind3 } from './tailwind-version.mjs'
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
    return { path: twPath, file, loaded: true, theme, notRead, sectionsNotRead: unread, keysFailing: failing, darkMode: readDarkModeSetting(tw), ...(own ? { themeOwn: readThemeOwn(tw) } : {}) }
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
