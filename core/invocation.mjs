/**
 * #675, #686 — the ONE place that decides how a command dna prints is written.
 *
 * A line like "keep it with `dna allow spacing 7 --why …`" is copied and run by a person or an
 * agent. When dna is a devDependency of the project, `dna` is not on PATH (only
 * `node_modules/.bin` has it), so the line fails as written. So:
 *
 *   - dna resolved from `<project>/node_modules` (or a parent directory's: a monorepo hoists it)
 *       → `npx --no @calibrate-ds/dna …` (LOCAL_PREFIX)
 *   - any other dna (a global install, a clone, `npx` from a cache) → `dna …`
 *
 * #686 — never `npx dna …`. On a checkout where dna is not installed yet (a fresh clone, CI), npx
 * resolves the bare name `dna` to the UNRELATED registry package of that name and, with no
 * terminal (a hook, an agent), installs and runs it without asking. LOCAL_PREFIX can never fetch
 * or run anything: the full name, so npx only ever looks for this package (installed in the
 * project's tree: run with no registry contact at all; not installed: a metadata lookup, then
 * "canceled"), and `--no`, so npx never installs. Not `npx --no dna`: with no local `dna` bin, npx
 * runs whatever `dna` bin it finds in a parent directory's node_modules/.bin or the global bin
 * directory — another package's bin, possibly. A command always names its subcommand right after
 * the prefix (`npx --no @calibrate-ds/dna check …`): npx reads the package name as the value of
 * `--no`, so a flag straight after it (`… --version`) would be npx's own.
 *
 * The decision reads only dna's OWN path (`import.meta.url`, which Node has already resolved) and
 * the project root: it runs nothing, reads no file and asks no package manager. A global install
 * lives in the global `node_modules`, which is not an ancestor of the project's directory.
 * #687 — one exception: dna loaded by Yarn's Plug'n'Play runtime (`process.versions.pnp`, or the
 * `.pnp.cjs` yarn puts in NODE_OPTIONS) has no node_modules at all; when that runtime is the
 * project's own (its `.pnp.cjs` is in the project's directory or above it) a command is
 * `yarn dna …` (`installKind`). Only then is a file looked for (the project's `.pnp.cjs`).
 *
 * Producers write `dna <command> …` as before; the sinks (dnaLog, the console in the CLI, the MCP
 * tool results, the JSON documents) pass the text through `runnable`, so the prefix is decided in
 * this file alone and a printed command cannot forget it. Where dna is not local `runnable`
 * returns the text unchanged. Hook text is never rewritten (KEEP_RE): dna's hook line and its
 * block markers are printed byte for byte as dna writes and recognises them.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** The subcommands whose printed form is a command to run (`dna mcp` is a client's config, not run by hand). */
const SUBS = 'allow|start|check|similar|inventory|resolve|doctor|hook|agent-block|init'
/** #687 — how dna is run in a Yarn Plug'n'Play project (no node_modules/.bin to run it from). */
export const PNP_PREFIX = 'yarn dna'

const OWN_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

/** Is the package at `pkgDir` inside a `node_modules` of `root` or of one of its ancestors?
 *  Pure string work on paths: no filesystem access. */
export function isLocalInstall(pkgDir, root) {
  if (typeof pkgDir !== 'string' || typeof root !== 'string' || !path.isAbsolute(root)) return false
  let dir = path.resolve(root)
  for (;;) {
    const rel = path.relative(path.join(dir, 'node_modules'), pkgDir)
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return true
    const up = path.dirname(dir)
    if (up === dir) return false
    dir = up
  }
}

/** #686 — how a local install is run: the full package name, and npx never installs. */
export const LOCAL_PREFIX = 'npx --no @calibrate-ds/dna'

/** LOCAL_PREFIX when dna runs from the project's node_modules, PNP_PREFIX when Yarn's Plug'n'Play
 *  runs it for the project (#687), else `dna`. `opts` (`env`, `pnp`) is for tests: `installKind`. */
export function dnaInvocation(root = process.cwd(), pkgDir = OWN_DIR, opts) {
  const kind = installKind(root, pkgDir, opts)
  return kind === 'local' ? LOCAL_PREFIX : kind === 'pnp' ? PNP_PREFIX : 'dna'
}

/** A command as it must be typed in this project: `dnaCmd('check --audit --record')`. */
export function dnaCmd(rest, root, pkgDir) {
  return `${dnaInvocation(root, pkgDir)} ${rest}`
}

// `dna <sub>` is a command to run when it opens a backtick span, a quoted string, or follows
// "run" / "re-run" / "with" / "then" / "use" / "usage:" / "example:" / "keep it:". A label like "dna check: …" or the prose
// "dna doctor does not …" is left alone. One pass, no nested quantifiers: linear.
const RUN_RE = new RegExp(`([\`"']|\\b(?:[Rr]un|[Rr]e-run|[Rr]erun|with|then|use|example|usage|keep it|e\\.g\\.):? )(?<!npx )dna (${SUBS})(?![\\w-]|:)`, 'g')

// A command on a line (or a whole value) of its own ("    dna allow color '#aa1100' …", "dna start --force"): only a form that is
// plainly a command — a subcommand with its flag, axis or argument — never prose that starts "dna start would".
const LINE_RE = /^([ \t]*)dna (?=(?:allow (?:type|spacing|radius|color|font|family)\b|(?:start|check|similar|inventory|doctor|init)(?: --|[ \t]*$)|resolve ['"#\d]|hook install\b|agent-block\b))/gm

// A command inside a sentence ("(or dna allow color '#ab12cd' …)", "fix: dna start --force"): only a form that
// is plainly a command, never preceded by a word character, `@`, `/`, `.`, `-` (so `@calibrate-ds/dna check` stays).
// (#687: `init --` too, and never after `yarn `: a PnP command, already written as it runs)
const CMD_RE = /(?<![\w@/.-])(?<!npx )(?<!yarn )dna (?=allow (?:type|spacing|radius|color|font|family) |(?:start|check|similar|inventory|doctor|resolve|init) --|hook install\b|agent-block\b)/g

// #686 — text that is never rewritten, each a span with a fixed start, so the scan is linear:
//   - dna's hook line, in every form (`if [ -x ./node_modules/.bin/dna ]; then …`, a package's
//     `(cd … && <line>)` included), through its closing `; fi` or the end of the line: a line
//     printed to paste into a hook must be the line `dna hook install` recognises as its own;
//   - the start of a hook block's marker lines (`# >>> dna hook install`, `# <<< dna hook install`);
//   - what the hook runs, as `dna hook install` says it (core/hook.mjs `runsNote`: "runs `dna check
//     --only=…`"): the hook runs ./node_modules/.bin/dna or dna on PATH, never npx;
//   - a command already run through npx (`npx dna check`, `npx -p @calibrate-ds/dna -p
//     typescript@5 dna doctor`, quoted from a project's file or written whole), or (#687) through
//     yarn (`yarn dna check`, PNP_PREFIX): up to the end of its backtick span, quoted string or line.
const KEEP_RE = /if \[ -x \.\/node_modules\/\.bin\/dna \]; then (?:[^\n]*?; fi\b|[^\n]*)|# (?:>>>|<<<) dna hook install|\bruns `dna check --only=|\bnpx [^\n`"']*|\byarn dna [^\n`"']*/g
const HOLE = '\uE000'
const HOLE_RE = /\uE000(\d+)\uE001/g

/** `text` with every printed `dna <command>` written as it runs in this project. */
export function runnable(text, root, pkgDir, opts) { // `opts`: installKind's, for tests (#687)
  if (typeof text !== 'string' || !text.includes('dna ')) return text
  const prefix = dnaInvocation(root, pkgDir, opts)
  // a text that already holds the placeholder character is left as it is: a bare `dna` never fetches
  if (prefix === 'dna' || text.includes(HOLE)) return text
  const kept = []
  const masked = text.replace(KEEP_RE, (m) => `${HOLE}${kept.push(m) - 1}\uE001`)
  const out = masked.replace(RUN_RE, (_m, lead, sub) => `${lead}${prefix} ${sub}`).replace(LINE_RE, (_m, ind) => `${ind}${prefix} `).replace(CMD_RE, `${prefix} `)
  return kept.length ? out.replace(HOLE_RE, (_m, i) => kept[Number(i)]) : out
}

/** `value` with `runnable` applied to every string in it (arrays and plain objects, copied). */
export function runnableDeep(value, root, pkgDir) {
  if (dnaInvocation(root, pkgDir) === 'dna') return value
  const walk = (v) => {
    if (typeof v === 'string') return runnable(v, root, pkgDir)
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
      const out = {}
      for (const k of Object.keys(v)) out[k] = walk(v[k])
      return out
    }
    return v
  }
  return walk(value)
}

/** The CLI's console, with `runnable` applied to each string argument (idempotent per process). */
export function installRunnableConsole(root = process.cwd(), pkgDir) {
  if (dnaInvocation(root, pkgDir) === 'dna' || console.__dnaRunnable) return
  for (const m of ['log', 'error', 'warn']) {
    const orig = console[m].bind(console)
    console[m] = (...args) => orig(...args.map((a) => (typeof a === 'string' ? runnable(a, root, pkgDir) : a)))
  }
  console.__dnaRunnable = true
}

/** #683 — is the package at `pkgDir` a copy npx fetched into its cache (`…/_npx/<hash>/node_modules/…`)?
 *  Pure string work on the path, as `isLocalInstall`. */
export function isNpxRun(pkgDir) {
  if (typeof pkgDir !== 'string') return false
  const parts = path.resolve(pkgDir).split(path.sep)
  const at = parts.lastIndexOf('_npx')
  return at >= 0 && parts.indexOf('node_modules', at) > at
}

/**
 * #687 — is the package at `pkgDir` a copy a package manager fetched for one run? npx's cache
 * (`isNpxRun`), pnpm dlx (`…/dlx/<hash>/…/node_modules/…`; `dlx-<pid>` in older pnpm) and bun x
 * (`…/bunx-<uid>-<name>…/node_modules/…`). Pure string work on the path, as `isNpxRun`. (yarn dlx
 * runs dna through Plug'n'Play from a project of its own: `installKind` reads that one.)
 */
export function isOneOffRun(pkgDir) {
  if (isNpxRun(pkgDir)) return true
  if (typeof pkgDir !== 'string') return false
  const parts = path.resolve(pkgDir).split(path.sep)
  const nm = parts.indexOf('node_modules')
  return nm > 0 && parts.slice(0, nm).some((p) => p === 'dlx' || /^dlx-\d+$/.test(p) || p.startsWith('bunx-'))
}

/** #687 — the `.pnp.cjs` Yarn starts node with (`--require <file>` in NODE_OPTIONS), or null. */
export function pnpFileOf(env = process.env) {
  const m = /(?:^|\s)(?:--require|-r)(?:=|\s+)(?:"([^"]*\.pnp\.c?js)"|'([^']*\.pnp\.c?js)'|(\S*\.pnp\.c?js))(?=\s|$)/.exec(env?.NODE_OPTIONS ?? '')
  return m ? m[1] ?? m[2] ?? m[3] : null
}
const realLoose = (p) => { try { return fs.realpathSync(p) } catch { return path.resolve(p) } }
const atOrAbove = (dir, p) => { const rel = path.relative(dir, p); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)) }
/** Is a `.pnp.cjs` in `root` or a directory above it (a Plug'n'Play project, or its workspace root)? */
function pnpProjectFile(root) {
  for (let dir = realLoose(root); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.pnp.cjs')) || fs.existsSync(path.join(dir, '.pnp.js'))) return true
    if (path.dirname(dir) === dir) return false
  }
}

/**
 * #687 — how the running dna is installed, for the project at `root`:
 *   - `local`: in the project's node_modules, or a parent directory's (`isLocalInstall`);
 *   - `pnp`: loaded by the project's own Yarn Plug'n'Play runtime (`yarn dna …`): no node_modules,
 *     so neither the hook's ./node_modules/.bin/dna nor a `dna` on PATH finds it;
 *   - `one-off`: fetched for this one run (npx, pnpm dlx, bun x, or yarn dlx: Plug'n'Play from a
 *     project of its own, not this one) — gone after it, installed nowhere;
 *   - `global`: anything else (a global install, a clone).
 * `opts.env` / `opts.pnp` (`process.versions.pnp`) are for tests.
 */
export function installKind(root = process.cwd(), pkgDir = OWN_DIR, { env = process.env, pnp = process.versions.pnp } = {}) {
  if (isLocalInstall(pkgDir, root)) return 'local'
  const pnpFile = pnpFileOf(env)
  if (pnp || pnpFile) {
    const own = pnpFile ? atOrAbove(realLoose(path.dirname(pnpFile)), realLoose(root)) : pnpProjectFile(root)
    return own ? 'pnp' : 'one-off'
  }
  return isOneOffRun(pkgDir) ? 'one-off' : 'global'
}

/**
 * #687 — the prefix the commands in the agent block (CLAUDE.md / AGENTS.md, core/agent-instructions.mjs)
 * are written with: a file the team commits, read by an agent in this project. A local or one-off
 * run writes LOCAL_PREFIX (after a one-off run `dna init` says to install dna in the project; until
 * then the line fails without fetching anything), Plug'n'Play PNP_PREFIX; a global dna writes `dna`
 * unless the project's package.json (or one above it, in the repository) lists @calibrate-ds/dna,
 * so a teammate with a global install does not rewrite the block of a project that installs it.
 */
export function agentInvocation(root = process.cwd(), pkgDir = OWN_DIR, opts) {
  const kind = installKind(root, pkgDir, opts)
  if (kind === 'local' || kind === 'one-off') return LOCAL_PREFIX
  if (kind === 'pnp') return PNP_PREFIX
  if (!declaresDna(root)) return 'dna'
  return pnpProjectFile(root) ? PNP_PREFIX : LOCAL_PREFIX
}
/** Does the package.json of `root`, or of a directory above it up to the repository's top, list @calibrate-ds/dna? */
function declaresDna(root) {
  for (let dir = realLoose(root); ; dir = path.dirname(dir)) {
    let pkg = null
    try { const st = fs.lstatSync(path.join(dir, 'package.json')); if (st.isFile() && st.size < 1 << 20) pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) } catch { /* none, or not JSON */ }
    if (pkg && ['dependencies', 'devDependencies', 'optionalDependencies'].some((k) => pkg[k] && typeof pkg[k] === 'object' && Object.prototype.hasOwnProperty.call(pkg[k], '@calibrate-ds/dna'))) return true
    if (fs.existsSync(path.join(dir, '.git')) || path.dirname(dir) === dir) return false
  }
}

/** dna's own version, from its package.json (read once, when first asked). */
let ownVersion
function dnaVersion() {
  if (ownVersion === undefined) {
    try { ownVersion = JSON.parse(fs.readFileSync(path.join(OWN_DIR, 'package.json'), 'utf8')).version ?? null } catch { ownVersion = null }
  }
  return ownVersion
}

/**
 * #683 — the command a project's `.mcp.json` runs for `dna mcp`. An MCP client starts it with no
 * terminal, so npx would install whatever the name resolves to without asking:
 *   - dna in the project's node_modules → `npx --no @calibrate-ds/dna mcp` (LOCAL_PREFIX, as every
 *     printed command: on a fresh clone, before `npm install`, `npx dna` would fetch the unrelated
 *     npm package `dna`; `--no`, so npx never installs anything — it runs the local bin or fails);
 *   - #687: dna run by the project's Yarn Plug'n'Play → `yarn dna mcp` (yarn runs only a bin of the
 *     project's own dependencies; it fetches nothing by that name);
 *   - dna fetched for one run (npx, and #687: pnpm dlx, yarn dlx, bun x) → `npx -y
 *     @calibrate-ds/dna@<this dna's exact version> mcp`: pinned, so a client start never pulls a
 *     newer `latest`, and the full name, so never the unrelated `dna` (npx is there wherever node is);
 *   - any other dna (a global install, a clone) → `dna mcp`.
 * Decided from dna's own path (`installKind`), as every printed command is.
 * → `{ command, args }`. `version` and `opts` (`installKind`'s) are for tests.
 */
export function mcpServerEntry(root = process.cwd(), pkgDir = OWN_DIR, version = dnaVersion(), opts) {
  const kind = installKind(root, pkgDir, opts)
  if (kind === 'local') return { command: 'npx', args: [...LOCAL_PREFIX.split(' ').slice(1), 'mcp'] }
  if (kind === 'pnp') return { command: 'yarn', args: ['dna', 'mcp'] }
  if (kind === 'one-off') return { command: 'npx', args: ['-y', `@calibrate-ds/dna${version ? `@${version}` : ''}`, 'mcp'] }
  return { command: 'dna', args: ['mcp'] }
}
