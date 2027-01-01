/**
 * The one `typescript` lookup, used by every JS/TS-aware reader (reader-jsts.mjs,
 * inventory.mjs, similar.mjs, figma/manifest.mjs) and reported by `dna check`, `dna start`
 * and `dna doctor`.
 *
 * `typescript` 5 is a dependency of dna (#753): npm reuses the project's copy when it is in
 * dna's range and installs one for dna when it is not (a project on TypeScript 7, whose root
 * export is a version and no compiler API). A copy can still be unusable in two distinct ways,
 * and both must degrade the SAME way — to "resolver unavailable" — never a throw:
 *   1. ABSENT — nothing resolves.
 *   2. PRESENT BUT INCOMPATIBLE — the import resolves to something truthy without the
 *      expected API surface (observed with TypeScript 7's module shape: `.default`
 *      resolves but lacks `ScriptTarget`/`createSourceFile`). A truthy-but-broken `ts`
 *      passed the old "does it exist" check and then crashed the first real call
 *      (`ts.createSourceFile(...)`) with an unhandled TypeError. This validates
 *      CAPABILITY, not existence, so case 2 collapses into case 1's already-correct
 *      no-op path instead of throwing.
 *
 * Issue #330 — WHERE it is looked for. A bare `import('typescript')` resolves from dna's
 * own files, so a global or `npx` dna never saw the project's TypeScript. The lookup is now per project root, in this order:
 *   1. the project: `createRequire(<root>/package.json).resolve('typescript')`, imported
 *      by file URL;
 *   2. dna's own install: the bare `import('typescript')` it always was;
 *   3. otherwise unavailable (a broken install), with a reason that names the fix.
 * Every candidate goes through `isUsableTs`. A project copy that is not usable while dna's
 * own copy is gives dna's copy and a `note` that says so (`dna check`, `dna start` and
 * `dna doctor` print it) — never a silent switch. #753: that is normal, not a warning, so it is
 * an ℹ line, once per run (`logTypescriptNote`).
 *
 * Issue #611 — WHICH copy may be imported. Importing a copy runs its code, and a project's
 * `typescript` can be the repository's own code (a `file:`, `link:` or workspace package, a
 * tarball, a committed node_modules). So:
 *   - with config execution OFF (`--no-exec-config`, `execConfig: false`, a `dna mcp
 *     --no-exec-config` server), dna never imports the project's copy. It uses only the copy dna's
 *     own install resolves (`createRequire` from this module), imported by that file's URL; with
 *     none, JS/TS is unavailable, as when typescript is missing. The project's copy is only
 *     located, to be named (`notImported`, the `note`). When dna itself is installed inside the
 *     project, the project controls that install: said in the `note` (`localInstall`), never
 *     vetted further — a global or `npx` dna is the answer for an untrusted repository. #606: so
 *     does a dna in a node_modules of a directory the project is inside (a monorepo root's
 *     install, run from `packages/app`), and a dna inside the project's git top-level
 *     (`localInstallOf`);
 *   - with config execution ON (the default) dna already runs the project's Tailwind config, so the
 *     project's copy is imported as before (#330).
 *
 * The root is only known once a command runs, so nothing is loaded at module evaluation.
 * A command looks TypeScript up for its root and runs inside that answer
 * (`withProjectTypescript`); the synchronous readers ask `activeTypescript()`. The answer
 * is kept per root (and per resolved file, so one copy is imported once per process); the
 * cheap `resolve` step runs again on each lookup, so a long-lived `dna mcp` notices a
 * TypeScript installed (or switched) after it started without importing anything twice.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { resolutionProblem } from './safe-read.mjs'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { execConfigEnabled } from './exec-config.mjs'

/** True iff `mod` exposes the minimum API surface every call site here depends on. */
export function isUsableTs(mod) {
  return !!(mod && typeof mod.createSourceFile === 'function' && mod.ScriptTarget)
}

const REINSTALL = 'install dna again: it brings its own typescript 5' // #753: never another typescript in the project
/** The unavailable reason when no copy is found anywhere — the one text `dna check`,
 *  `dna start` and `dna doctor` print for it. */
export const TS_NOT_FOUND_REASON = `typescript not found in this project or next to dna — ${REINSTALL}`

const versionOf = (raw) => raw?.version || raw?.default?.version || 'an unrecognized version'
const unsupported = (version) => `typescript ${version} is not supported (requires ^5)`
const messageOf = (e) => String(e?.message ?? e).split('\n')[0]

// One import per URL (the module cache would dedupe too; this also keeps the outcome).
const imports = new Map() // url → Promise<{ raw } | { error }>
function importOnce(key, load) {
  if (!imports.has(key)) imports.set(key, load().then((m) => ({ raw: m?.default ?? m }), (error) => ({ error })))
  return imports.get(key)
}

/** The project's copy: `{ found: false }`, or `{ found: true, file, raw?, error? }`. */
function projectFile(root) {
  if (resolutionProblem(root, ['typescript'])) return null // #613: Node would block on (or exhaust memory reading) a package.json that is not a regular file
  try { return createRequire(path.join(root, 'package.json')).resolve('typescript') } catch { return null }
}
async function projectCandidate(file) {
  if (!file) return { found: false }
  const url = pathToFileURL(file).href
  const r = await importOnce(url, () => import(url))
  return { found: true, file, ...r }
}

/** dna's own copy — resolved from dna's own files (`createRequire` from this module, as before
 *  #330) and imported by that resolved file's URL (#611: the file named is the file run). One it
 *  cannot locate on disk is not imported (`{ found: false }`). */
let dnaOwnFile
function dnaOwnPath() {
  if (dnaOwnFile === undefined) {
    try { dnaOwnFile = createRequire(import.meta.url).resolve('typescript') } catch { dnaOwnFile = null }
  }
  return dnaOwnFile
}
function dnaCandidate() {
  const file = dnaOwnPath()
  if (!file) return Promise.resolve({ found: false })
  const url = pathToFileURL(file).href
  return importOnce(url, () => import(url)).then((r) => (r.error ? { found: false } : { found: true, file, raw: r.raw }))
}

/** dna's own package directory, as a real path. */
const DNA_DIR = (() => { const d = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'); try { return fs.realpathSync.native(d) } catch { return d } })()
const inside = (child, parent) => { const rel = path.relative(parent, child); return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) }

/**
 * @typedef {{ ts: object|null, version: string|null, origin: 'project'|'dna install'|null,
 *   file: string|null, reason: string|null, note: string|null, root: string|null,
 *   notImported: { copy: 'project', file: string, reason: string }[], localInstall?: string }} TypescriptState
 * `ts` the usable module or null; `reason` why it is null (null when usable); `note` set
 * when there is something to say about the copy in use (the project's copy passed over; a local
 * install under `--no-exec-config`); `origin`/`version`/`file` describe the copy in use;
 * `notImported` (#611) the project copy that resolved and was not imported because config
 * execution is off; `localInstall` (#611) dna's own directory when dna is installed inside the
 * project and config execution is off.
 */
const usable = (root, c, origin, note = null, extra = {}) => ({ ts: c.raw, version: versionOf(c.raw), origin, file: c.file ?? null, reason: null, note, root, notImported: [], ...extra })
const unavailable = (root, reason, extra = {}) => ({ ts: null, version: null, origin: null, file: null, reason, note: null, root, notImported: [], ...extra })

/** #611 — why the project's copy is not imported with config execution off. */
export const PROJECT_TS_EXEC_DISABLED = "dna was run with --no-exec-config (or execConfig: false), so it runs no project code and does not import the project's typescript; it uses only the typescript of its own install"
/** #611 — the caveat when dna itself is installed inside the project; #606 — or in a node_modules
 *  of a directory the project is inside (a workspace root), or inside the project's git top-level. */
const LOCAL_INSTALL_WHERE = {
  inside: 'inside this project',
  'node-modules-owner': 'in the node_modules of a directory this project is inside',
  'git-top-level': "inside this project's git repository",
}
const localInstallNote = (root, kind = 'inside') => `dna is installed ${LOCAL_INSTALL_WHERE[kind]} (${path.relative(root, DNA_DIR).split(path.sep).join('/') || '.'}), so the project controls dna's own install, its typescript included: --no-exec-config cannot protect you from this project. For a repository you do not trust, run a global dna, or npx started outside the repository with --cwd`

/** #606 — the directories that own a `node_modules` on `dir`'s path: for each `node_modules`
 *  segment (any case: a case-insensitive file system), the path before it
 *  (`/ws/node_modules/.pnpm/x/node_modules/@calibrate-ds/dna` → `/ws/node_modules/.pnpm/x` and
 *  `/ws`). Split on `p.sep` only, so give it a path in `p`'s own form (a real path). */
export function nodeModulesOwners(dir, p = path) {
  const parts = String(dir).split(p.sep)
  const out = []
  for (let i = 1; i < parts.length; i++) if (parts[i].toLowerCase() === 'node_modules') out.push(p.dirname(parts.slice(0, i + 1).join(p.sep)))
  return out
}

/** #606 — the git top-level of `realRoot`: the nearest directory at or above it that holds a
 *  `.git` entry (a directory, or the file of a worktree or submodule; a link to one counts too,
 *  never followed). Found by file-system lookups alone: git is not run, so nothing of the
 *  project's git configuration runs. null when there is none. */
export function gitTopOf(realRoot, p = path) {
  let dir = realRoot
  for (;;) {
    try { fs.lstatSync(p.join(dir, '.git')); return dir } catch { /* go up */ }
    const up = p.dirname(dir)
    if (up === dir) return null
    dir = up
  }
}

/**
 * #611, #606 — whether dna's own install (`dnaDir`, a real path) is one the project at `realRoot`
 * (a real path) controls, and how: `'inside'` (dna is inside the project), `'node-modules-owner'`
 * (the project is inside a directory that owns a `node_modules` on dna's path: a workspace root's
 * install run from a package below it), `'git-top-level'` (dna is inside the project's git
 * top-level), or null. Both paths are real paths, so a link can neither hide dna's install nor
 * move it; `p` is the path module of their form (`path.win32` compares without case). A warning
 * only: it changes what is said, never what is imported.
 */
export function localInstallOf(realRoot, dnaDir, { p = path, gitTop } = {}) {
  const within = (child, parent) => { const rel = p.relative(parent, child); return rel === '' || (rel !== '..' && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel)) }
  if (within(dnaDir, realRoot)) return 'inside'
  if (nodeModulesOwners(dnaDir, p).some((owner) => within(realRoot, owner))) return 'node-modules-owner'
  const top = gitTop === undefined ? gitTopOf(realRoot, p) : gitTop
  if (top && within(dnaDir, top)) return 'git-top-level'
  return null
}

/** Normal mode (config execution on): the project's copy, else dna's own — as before #611. */
async function lookUp(root, file) {
  const project = await projectCandidate(file)
  if (project.found && !project.error && isUsableTs(project.raw)) return usable(root, project, 'project')
  const own = await dnaCandidate()
  const ownUsable = own.found && isUsableTs(own.raw)
  if (!project.found) {
    if (ownUsable) return usable(root, own, 'dna install')
    return unavailable(root, own.found ? `${unsupported(versionOf(own.raw))} — ${REINSTALL}` : TS_NOT_FOUND_REASON)
  }
  // The project has a copy dna cannot use.
  const projectWhy = project.error
    ? `project typescript (${project.file}) could not be loaded (${messageOf(project.error)})`
    : `project typescript ${versionOf(project.raw)} has no compiler API dna can use`
  if (ownUsable) return usable(root, own, 'dna install', `JS/TS is read with dna's own typescript ${versionOf(own.raw)}: ${projectWhy}`)
  // A local install whose own copy is missing resolves the project's file: one copy, not two.
  const other = own.found && own.file !== project.file
    ? `; dna's own ${unsupported(versionOf(own.raw))}`
    : ', and no other typescript was found next to dna'
  return unavailable(root, `${projectWhy}${other} — ${REINSTALL}`)
}

/** #611 — config execution off: never the project's copy, only dna's own. The project's copy is
 *  only located (`resolve`, which runs nothing), to be named. */
async function lookUpOwnOnly(root, file) {
  let realRoot = root
  try { realRoot = fs.realpathSync.native(root) } catch { /* as given */ }
  const local = localInstallOf(realRoot, DNA_DIR) // #606: a workspace root's dna, or one in the git top-level, too
  const shown = file && inside(file, root) ? path.relative(root, file).split(path.sep).join('/') : file // root-relative, as `file` is
  const extra = {
    notImported: file && file !== dnaOwnPath() ? [{ copy: 'project', file: shown, reason: PROJECT_TS_EXEC_DISABLED }] : [],
    ...(local ? { localInstall: DNA_DIR } : {}),
  }
  const caveat = local ? localInstallNote(realRoot, local) : null
  const own = await dnaCandidate()
  if (own.found && isUsableTs(own.raw)) {
    const passed = extra.notImported.length ? `the project's typescript (${shown}) was not imported: ${PROJECT_TS_EXEC_DISABLED}` : null
    return usable(root, own, 'dna install', [passed, caveat].filter(Boolean).join('; ') || null, extra)
  }
  const why = own.found
    ? `dna's own ${unsupported(versionOf(own.raw))}`
    : 'dna\'s own install has no typescript'
  const state = unavailable(root, `${why}, and ${PROJECT_TS_EXEC_DISABLED} — ${REINSTALL}, or run without --no-exec-config to use the project's`, extra)
  return caveat ? { ...state, reason: `${state.reason}; ${caveat}` } : state
}

const byRoot = new Map() // `<mode>|<root>` → { file, promise }

/**
 * The TypeScript for `root` (absolute or relative to the cwd), never a throw. With config
 * execution off in this context (`--no-exec-config`, `execConfig: false`) it is dna's own copy
 * only (#611).
 * @param {string} [root]
 * @returns {Promise<TypescriptState>}
 */
export function getTypescript(root = process.cwd()) {
  const abs = path.resolve(root)
  const ownOnly = !execConfigEnabled()
  const file = projectFile(abs)
  const key = `${ownOnly ? 'own' : 'project'}|${abs}`
  const kept = byRoot.get(key)
  if (kept && kept.file === file) return kept.promise
  const promise = ownOnly ? lookUpOwnOnly(abs, file) : lookUp(abs, file)
  byRoot.set(key, { file, promise })
  return promise
}

const scope = new AsyncLocalStorage()
const NOT_LOOKED_UP = unavailable(null, 'typescript was not looked up for this call (no project root)')
let processDefault = null

/** The TypeScript of the command running in this async context: the one
 *  `withProjectTypescript` set, else the process default (`loadDefaultTypescript`), else
 *  unavailable with a reason that says it was never looked up. */
export function activeTypescript() {
  return scope.getStore() ?? processDefault ?? NOT_LOOKED_UP
}

/**
 * The TypeScript script kind a source file is parsed as, by extension, in one place so
 * `dna check`, `dna similar` and the library reader cannot disagree (#397): `.ts` / `.mts`
 * / `.cts` TS (where `<number>y` and `<T>(x: T) => x` are not JSX), `.tsx` TSX, and
 * `.js` / `.jsx` / `.mjs` / `.cjs` JSX (JavaScript, where JSX is common). An extension none
 * of these names keeps the TSX reading every JS/TS file had before.
 */
export function scriptKindOf(file) {
  const { ts } = activeTypescript()
  switch (path.extname(file).toLowerCase()) {
    case '.ts': case '.mts': case '.cts': return ts.ScriptKind.TS
    case '.js': case '.jsx': case '.mjs': case '.cjs': return ts.ScriptKind.JSX
    default: return ts.ScriptKind.TSX // `.tsx`, and anything else
  }
}

/** Run `fn` with `state` as `activeTypescript()` for everything it does, sync or async. */
export function withTypescript(state, fn) {
  return scope.run(state, fn)
}

/** Look TypeScript up for `root` and run `fn` inside that answer. A call already running
 *  inside the answer for the same root keeps it. */
export async function withProjectTypescript(root, fn) {
  const state = await getTypescript(root)
  if (scope.getStore() === state) return fn()
  return scope.run(state, fn)
}

const noted = new AsyncLocalStorage()
/** #753 — run `fn` as one run: a note `logTypescriptNote` printed in it is not printed again by a
 *  later step (`dna check` runs lint, then similar). */
export function withTypescriptNoteOnce(fn) {
  return noted.run(new Set(), fn)
}
/** Print `state.note`, when there is one: ℹ (which copy reads JS/TS, and why), or ⚠ for the one
 *  note that is a warning (#611: `--no-exec-config` with a dna the project controls). */
export function logTypescriptNote(state, log) {
  if (!state.note || noted.getStore()?.has(state.note)) return
  noted.getStore()?.add(state.note)
  log(`  ${state.localInstall ? '⚠' : 'ℹ'} ${state.note}`)
}

/** For a caller that uses the readers directly (a test, a library user) rather than through
 *  a command: the answer for `root` becomes the one used outside any command. */
export async function loadDefaultTypescript(root = process.cwd()) {
  processDefault = await getTypescript(root)
  return processDefault
}

/** `typescript 5.6.3 (project)` / `typescript 5.6.3 (dna install)` / `not found` — what is
 *  in use, for a human. */
export function describeTypescript(state) {
  if (!state.ts) return 'not found'
  return `typescript ${state.version} (${state.origin})`
}

/** The file in use: relative to the root when it is inside it, else absolute. */
export function typescriptFileLabel(state) {
  if (!state.file || !state.root) return state.file ?? null
  const rel = path.relative(state.root, state.file)
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : state.file
}

/** The machine-readable form (`dna doctor --json`, the `dna_check` payload). */
export function typescriptInfo(state) {
  const where = typescriptFileLabel(state)
  // #611 — a copy found and not imported (not an installed package): named, never dropped
  const notImported = {
    ...(state.notImported?.length ? { notImported: state.notImported.map((n) => ({ ...n })) } : {}),
    ...(state.localInstall ? { localInstall: state.localInstall } : {}),
  }
  return state.ts
    ? { version: state.version, origin: state.origin, file: where, ...(state.note ? { note: state.note } : {}), ...notImported }
    : { version: null, origin: null, reason: state.reason, ...notImported }
}

/** Returns { ts, reason } for `root` — the shape this module always exported. */
export async function loadTypescriptWithReason(root = process.cwd()) {
  const s = await getTypescript(root)
  return { ts: s.ts, reason: s.reason }
}

/** Returns a usable `typescript` module for `root`, or null (absent / incompatible — never throws). */
export async function loadTypescript(root = process.cwd()) {
  return (await getTypescript(root)).ts
}
