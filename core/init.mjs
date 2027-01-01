/**
 * Issue #683 — `dna init`: one command that sets dna up in a project. It runs, in order, the
 * steps a new user used to run by hand, each through the code its own command uses:
 *
 *   1. identity — `dna start` (runStart) when there is no `.dna/identity.yaml`, with its usual
 *      questions about files outside `.dna/` (`--yes` makes those changes without asking). An
 *      identity that exists is kept, never re-extracted (no `--force`); when it is out of date,
 *      the line `dna check` prints for that is printed.
 *   2. hook — `dna hook install` (runHookInstall). A pre-commit file dna did not write is never
 *      replaced: under `core.hooksPath` (husky and the like) or in a monorepo package, dna's
 *      marked block is appended (asked in a terminal, made with `--yes`), what is in the file
 *      kept; in git's own hooks directory a hook of someone else's (a plain hook, lefthook's) is
 *      left alone and the step is "needs you", with the line to add. `--strict` passes through.
 *   3. agent — `dna agent-block` (runAgentBlock): CLAUDE.md / AGENTS.md, the same link rules.
 *   4. mcp — a `dna` entry in the project's `.mcp.json` (`mcpServers.dna`), only when no server
 *      there runs `dna mcp` yet. An existing file is edited in place (core/config-edit.mjs
 *      `addNestedMember`: every other byte kept); one that does not parse, or whose
 *      `mcpServers` is not an object, is never rewritten — the snippet is printed. The command
 *      is core/invocation.mjs `mcpServerEntry`. No user-level or editor config is touched.
 *
 * #687 — a step is `done` (or `already set`) only when it works on the next commit; otherwise it is
 * `needs you: <command>`. After the steps run, init checks what they leave behind:
 *   - identity: a file `dna check` reads is in scope (the default `includePaths: [src]`, with no
 *     config file, reads nothing in a Next app or at a monorepo's top), and no change `dna start`
 *     proposes was left unmade for want of a terminal (`dna init --yes` makes them: over an identity
 *     that exists too, core/start.mjs `settleExistingIdentitySetup`);
 *   - hook: the hook finds a dna to run — ./node_modules/.bin/dna where it runs (and, in a package,
 *     each directory above it up to the top: core/hook.mjs `abovePath`), or a dna on PATH that is
 *     not a one-run copy (npx, pnpm dlx, bun x, yarn dlx put theirs on PATH for that run only);
 *     otherwise the command that installs dna where the hook looks (the project's package manager);
 *   - mcp: an entry that runs `dna mcp` has a dna on PATH to run (a one-run or Plug'n'Play dna gets
 *     an entry that does not need one: core/invocation.mjs `mcpServerEntry`).
 *
 * Then one line per step — `done`, `already set` or `needs you: <command>` — and what to commit.
 * A second run changes no byte and says `already set` for each step. `dryRun` writes nothing and
 * runs no step: it says what each step would do. Every write is contained in the project by the
 * helpers each step already uses (core/safe-write.mjs, core/atomic-write.mjs, the hook's link
 * refusals, agentFileTarget); nothing here touches the network, and no project code runs that
 * `dna start` and `dna check` would not run (the out-of-date line reads the theme config as they
 * do; `--no-exec-config` holds for it too). Exit 0 when every step is done, already set or needs
 * you; 1 when a step was refused or failed.
 */
import { isRunnerPathEntry } from './which-dna.mjs' // #723
import fs from 'node:fs'
import path from 'node:path'
import { runStart } from './start.mjs'
import { runAgentBlock, planAgentInstructions, agentFileTarget } from './agent-instructions.mjs'
import { runHookInstall, hookTarget, linkRefusal, hookLine, hasDnaPreCommitHook, inspectPreCommit, shQuote, shownPath } from './hook.mjs'
import { mcpServerEntry, installKind } from './invocation.mjs'
import { settleExistingIdentitySetup } from './start.mjs'
import { scanFiles } from './scope.mjs'
import { resolverFor } from './resolvers.mjs'
import { MISSING_NOTICE, MISSING_BLOCKED } from './hook.mjs'
import { addNestedMember } from './config-edit.mjs'
import { parseJsonText, describeJsonError } from './json-text.mjs'
import { readProjectText } from './safe-read.mjs'
import { writeFileAtomic } from './atomic-write.mjs'
import { writeFailureText } from './safe-write.mjs'
import { loadConfig } from './lint.mjs'
import { buildModel, themeConfigSkips, themeConfigLine } from './model.mjs'
import { identityOutOfDate, identityOutOfDateLine } from './identity-out-of-date.mjs'
import { withProjectTypescript } from './ts-capability.mjs'
import { withParseCache } from './parse-cache.mjs'

export const DONE = 'done', ALREADY = 'already set', NEEDS = 'needs you', WOULD = 'would do', REFUSED = 'refused', FAILED = 'error'
export const MCP_FILE = '.mcp.json'
const IDENTITY = '.dna/identity.yaml'
const LEFTHOOK_FILES = ['lefthook.yml', 'lefthook.yaml', '.lefthook.yml', '.lefthook.yaml', 'lefthook.json', 'lefthook.toml']

/** A regular file's bytes (a link followed), or null. */
function bytesOf(abs) {
  try { return fs.statSync(abs).isFile() ? fs.readFileSync(abs) : null } catch { return null }
}
const sameBytes = (a, b) => (a == null ? b == null : b != null && a.equals(b))
const exists = (abs) => { try { fs.lstatSync(abs); return true } catch { return false } }

/** The flags a printed `dna <command>` carries for this run. */
function flagsOf({ configPath, strict }) {
  return `${strict ? ' --strict' : ''}${configPath !== undefined ? ` --config=${shQuote(configPath)}` : ''}`
}

/** `.dna/`'s committed files (every regular file in it but the two local-only ledger files). */
function dnaFiles(root) {
  const dir = path.join(root, '.dna')
  let names = []
  try { if (fs.lstatSync(dir).isDirectory()) names = fs.readdirSync(dir) } catch { /* none */ }
  return names.filter((n) => n !== 'log.jsonl' && n !== 'state.json').map((n) => path.join(dir, n))
}

/** The files init may change that belong in a commit (absolute paths), for "what to commit". */
function committable(root, { configPath, hookFile }) {
  const files = [...dnaFiles(root), path.join(root, IDENTITY), path.resolve(root, configPath ?? 'ds-lint.config.json'), path.join(root, '.gitignore'), path.join(root, 'CLAUDE.md'), path.join(root, 'AGENTS.md'), path.join(root, MCP_FILE)]
  if (hookFile) files.push(hookFile)
  return [...new Set(files)]
}

/** The pre-commit file a hook step writes, when it is one the team commits (inside the project, not in the git directory). */
function committedHookFile(root, t) {
  if (t?.status !== 'ok' || t.mode !== 'hooks-path' || t.outside || !t.realFile) return null
  const rel = path.relative(t.realRoot ?? root, t.realFile)
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) && rel.split(path.sep)[0] !== '.git' ? path.join(root, rel) : null
}

// ── 1. identity ──────────────────────────────────────────────────────────────────────
// #261 — a theme config that was not read is named, as `dna check` names it: the comparison was made without it
const INIT_THEME_CONFIG_CONSEQUENCE = 'theme config: the identity was compared with the declared values without it, so a value only it declares was not compared'
async function outOfDateLine(root, configPath, log) {
  return withParseCache(() => withProjectTypescript(root, async () => {
    const cfg = loadConfig(root, configPath)
    if (!cfg?.identity) return null
    const model = await buildModel(cfg, root)
    for (const skip of themeConfigSkips(model)) log(`  ${themeConfigLine(skip, INIT_THEME_CONFIG_CONSEQUENCE)}`)
    return identityOutOfDateLine(identityOutOfDate(cfg, model))
  }), { readsOnce: true })
}

async function identityStep({ root, configPath, yes, ask, dryRun, log }) {
  const step = { id: 'identity', file: IDENTITY }
  if (exists(path.join(root, IDENTITY))) {
    let line = null
    try { line = await outOfDateLine(root, configPath, log) } catch (e) { line = `the identity was not compared with the declared values: ${e.message}` }
    if (line) { log(`  ⚠ ${line}`); step.outOfDate = line }
    const kept = `${IDENTITY} kept (dna init never re-extracts it${line ? '; it is out of date, see above' : ''})`
    if (dryRun) return { ...step, status: ALREADY, detail: kept }
    // #687 — what `dna start` proposes outside .dna/ for an identity that exists (the starter config,
    // the .gitignore lines): made with --yes, asked in a terminal, otherwise "needs you"
    let r
    try { r = await settleExistingIdentitySetup({ root, configPath, yes, ask }) } catch (e) { r = { status: 'error', message: e.message } }
    if (r.status === 'error') return { ...step, status: FAILED, detail: r.message ?? 'dna start failed (see above)' }
    return settled(step, r.setup, { root, configPath, status: ALREADY, detail: kept })
  }
  if (dryRun) return { ...step, status: WOULD, detail: `run \`dna start${flagsOf({ configPath })}\`: extract ${IDENTITY}${yes ? ' and make the changes it proposes outside .dna/' : ' (changes outside .dna/ are asked about in a terminal, or made with --yes)'}` }
  const r = await runStart({ root, configPath, yes, ask, skipProposals: ['agent-block'] })
  if (r.status === 'error') return { ...step, status: FAILED, detail: r.message ?? 'dna start failed (see above)' }
  if (!exists(path.join(root, IDENTITY))) return { ...step, status: NEEDS, command: 'dna start', detail: 'dna start found nothing to extract an identity from (see above): add the stylesheets or components, then run `dna start`' }
  return settled(step, r.setup, { root, configPath, status: DONE, detail: `${IDENTITY} created` })
}

/** #687 — is any file `dna check` reads in scope (includePaths, a resolver for it)? null when the config cannot be read (its own error says why). */
function anyFileInScope(root, configPath) {
  let cfg
  try { cfg = loadConfig(root, configPath) } catch { return null }
  if (!cfg) return null
  try { for (const f of scanFiles(root, cfg)) if (resolverFor(f, cfg)) return true } catch { return null }
  return false
}

/**
 * #687 — the identity step's line from how `dna start`'s changes outside .dna/ were settled
 * (`setup`: `[{ file, change, outcome }]`) and what `dna check` then reads: `done` / `already set`
 * only when a file is in scope and no change was left unmade for want of a terminal.
 */
function settled(step, setup = [], { root, configPath, status, detail }) {
  const of = (o) => setup.filter((s) => s.outcome === o)
  const files = (list) => list.map((s) => s.file).join(', ')
  const refused = of('refused')
  if (refused.length) return { ...step, status: REFUSED, detail: `${detail}; not written: ${files(refused)} (see above)` }
  const written = of('written'), unasked = of('proposed'), declined = of('declined'), snippet = of('snippet')
  const notChanged = [...unasked, ...declined, ...snippet].map((s) => s.file)
  const extra = notChanged.length ? { notChanged } : {}
  let d = `${detail}${written.length ? `; written: ${files(written)}` : ''}`
  if (anyFileInScope(root, configPath) === false) {
    const starter = [...unasked, ...declined].find((s) => s.change === 'starter-config')
    const configFile = configPath ?? 'ds-lint.config.json'
    return {
      ...step, status: NEEDS, ...extra,
      command: starter ? 'dna init --yes' : `name the folders that hold your styles and components in "includePaths" of ${configFile}`,
      detail: `${d}; but no file is in scope for \`dna check\`${starter ? ` (with no ${starter.file}, it reads dna's built-in includePaths: [src])` : ` (the includePaths of ${configFile} match none)`}, so every commit is checked against nothing${starter ? ` — \`dna init --yes\` writes the starter config, which names the folders found here (printed above)` : ''}`,
    }
  }
  if (unasked.length) return { ...step, status: NEEDS, command: 'dna init --yes', ...extra, detail: `${d}; not changed: ${files(unasked)} (not an interactive terminal, so dna did not ask — printed above; \`dna init --yes\` makes ${unasked.length === 1 ? 'it' : 'them'})` }
  if (snippet.length) return { ...step, status: NEEDS, command: `add the lines printed above to ${files(snippet)}`, ...extra, detail: `${d}; not changed: ${files(snippet)} (dna cannot add the lines without rewriting the file's own formatting)` }
  if (declined.length) d += `; not changed: ${files(declined)} (printed above with the command that applies each)`
  return { ...step, status: status === ALREADY && written.length ? DONE : status, detail: d, ...extra }
}

// ── 2. hook ──────────────────────────────────────────────────────────────────────────
async function hookStep({ root, configPath, yes, ask, dryRun, strict }) {
  const step = { id: 'hook' }
  const t = hookTarget(root)
  if (t.status === 'not-git') return { ...step, status: NEEDS, command: 'git init', detail: 'not a git repository — the pre-commit hook needs one: run `git init`, then `dna init` again' }
  // the file a write lands in: the top's, for a package of a monorepo
  const ft = t.status === 'subdir' ? hookTarget(t.top) : t
  // a marked block, appended beside what is there: core.hooksPath (husky, …) and a monorepo package
  const blockMode = t.status === 'subdir' || (t.status === 'ok' && t.mode === 'hooks-path')
  const install = `dna hook install${blockMode ? ' --force' : ''}${flagsOf({ configPath, strict })}`
  // a pre-commit file dna never writes, --force or not: one git ignores (husky 9's generated `.husky/_`)
  // or one outside the project — the line goes into the hook script the tool runs, by hand
  if (blockMode && ft.status === 'ok' && ft.file && (ft.outside || inspectPreCommit(ft).ignored)) {
    const shown = shownPath(ft, ft.file)
    const own = !ft.outside && path.basename(ft.hooksDir) === '_' ? path.join(path.dirname(ft.hooksDir), 'pre-commit') : null
    const into = ft.outside ? shown : own ? shownPath(ft, own) : `the hook script the tool that generates ${shown} runs`
    return { ...step, status: NEEDS, command: `add this line to ${into}: ${hookLine(configPath, strict)}`, detail: `${shown} is ${ft.outside ? 'outside this project' : 'a file git ignores (generated)'} — dna does not write it, --force or not` }
  }
  if (dryRun) {
    if (t.status === 'ok' && hasDnaPreCommitHook(root)) return { ...step, status: ALREADY, detail: `dna's check is in ${shownPath(ft, ft.file)} (\`dna hook install\` would say whether it is current)` }
    return { ...step, status: WOULD, detail: `run \`dna hook install${flagsOf({ configPath, strict })}\`${ft.file ? ` for ${shownPath(ft, ft.file)}` : ''}${blockMode ? ' (dna\'s marked block, appended; what is in the file kept)' : ' (a hook dna did not write is left as it is)'}` }
  }
  const files = ft.status === 'ok' && ft.file ? [...new Set([ft.file, ft.realFile, path.join(ft.hooksDir, 'pre-merge-commit')].filter(Boolean))] : []
  const before = files.map(bytesOf)
  // never --force in git's own hooks directory: there it replaces a hook dna did not write
  const code = await runHookInstall({ root, force: blockMode && yes, strict, configPath, ask: blockMode && !yes ? ask : null })
  const changed = files.some((f, i) => !sameBytes(before[i], bytesOf(f)))
  if (code === 0) return { ...step, status: changed ? DONE : ALREADY, ...(ft.file ? { file: shownPath(ft, ft.file) } : {}), detail: changed ? `dna's check written to ${shownPath(ft, ft.file)}` : `dna's check is already in ${shownPath(ft, ft.file)}` }
  // #387 — a link out of the project (or a chain dna cannot follow): the hook install's refusal
  const linkRefused = t.status === 'foreign-git' || t.status === 'git-error' || (ft.status === 'ok' && (ft.linkLoop || ft.stuck || (ft.mode === 'git-dir' && linkRefusal(ft)) || (ft.mode === 'hooks-path' && ft.linkTo && ft.outside)))
  if (linkRefused) return { ...step, status: REFUSED, detail: 'dna hook install refused to write the pre-commit file (see above)' }
  if (ft.mode === 'no-hooks') return { ...step, status: NEEDS, command: 'git config --show-origin core.hooksPath', detail: 'git runs no hooks here (core.hooksPath): unset it or point it at a hooks directory, then `dna init` again' }
  if (blockMode) return { ...step, status: NEEDS, command: install, detail: `${ft.file ? shownPath(ft, ft.file) : 'the pre-commit file'} is not dna's: \`${install}\` appends dna's marked block and keeps what is in it (or add the line printed above yourself)` }
  const shown = ft.file ? shownPath(ft, ft.file) : '.git/hooks/pre-commit'
  if (LEFTHOOK_FILES.some((f) => exists(path.join(root, f)))) {
    // #686 — the line the hook itself runs (the local install, then dna on PATH), never a bare npx: printed as is
    return { ...step, status: NEEDS, command: `add a pre-commit command running \`${hookLine(configPath, strict)}\` to your lefthook config (quoted: the line holds \`: \`)`, detail: `${shown} is lefthook's (it rewrites that file): add dna's check to the lefthook config instead` }
  }
  return { ...step, status: NEEDS, command: `add this line to ${shown}: ${hookLine(configPath, strict)}`, detail: `${shown} already exists and is not dna's — dna init never replaces it` }
}

/** Can `file` be run (a link followed)? */
function isExecutable(file) {
  try { if (!fs.statSync(file).isFile()) return false } catch { return false }
  if (process.platform === 'win32') return true
  try { fs.accessSync(file, fs.constants.X_OK); return true } catch { return false }
}
// a PATH entry a package manager adds for one run only: `isRunnerPathEntry` (core/which-dna.mjs, #723 — the
// one list doctor's which-dna line uses too); gone when git runs the hook or a client starts a server
/** #687 — the `dna` a shell's `command -v dna` finds on PATH, leaving out the entries a package manager adds for one run; or null. */
export function dnaOnPath(env = process.env) {
  for (const dir of String(env?.PATH ?? '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir) || isRunnerPathEntry(dir)) continue
    const f = path.join(dir, 'dna')
    if (isExecutable(f)) return f
  }
  return null
}

/** The project's package manager: the nearest `packageManager` field or lockfile from `root` up to `top`; npm when none. */
function packageManagerOf(root, top) {
  const locks = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'], ['package-lock.json', 'npm'], ['npm-shrinkwrap.json', 'npm']]
  for (let dir = root; ; dir = path.dirname(dir)) {
    let field = null
    try { field = JSON.parse(readProjectText(path.join(dir, 'package.json'))).packageManager } catch { /* none */ }
    const named = typeof field === 'string' ? /^(npm|pnpm|yarn|bun)@/.exec(field)?.[1] : null
    if (named) return named
    const lock = locks.find(([f]) => exists(path.join(dir, f)))
    if (lock) return lock[1]
    if (!top || dir === top || path.dirname(dir) === dir) return 'npm'
  }
}
/** #687 — the command that installs dna in the project at `root` (a devDependency), with its package manager. */
export function installCommand(root, top) {
  const pm = packageManagerOf(root, top)
  if (pm === 'pnpm') return `pnpm add -D${exists(path.join(root, 'pnpm-workspace.yaml')) ? ' -w' : ''} @calibrate-ds/dna`
  if (pm === 'yarn') return 'yarn add -D @calibrate-ds/dna'
  if (pm === 'bun') return 'bun add -d @calibrate-ds/dna'
  return 'npm i -D @calibrate-ds/dna'
}
/** #687 — Yarn Plug'n'Play makes no node_modules/.bin: the change that makes one, so the hook finds dna. */
export const PNP_HOOK_FIX = 'yarn config set nodeLinker node-modules && yarn install'

/**
 * #687 — the hook step's line after the post-check: dna's hook (and a package's line) runs
 * ./node_modules/.bin/dna where it runs — in a package, the node_modules/.bin of each directory
 * above it up to the top too — else a dna on PATH, else prints MISSING_NOTICE and checks nothing.
 * A hook that finds none is `needs you`, with the command that installs dna where it looks.
 */
function hookFindsDna(step, { root, t, strict, env, kind }) {
  if (step.status !== DONE && step.status !== ALREADY && step.status !== WOULD) return step
  const dirs = []
  for (let d = t.status === 'subdir' ? t.here : root; ; d = path.dirname(d)) {
    dirs.push(d)
    if (t.status !== 'subdir' || d === t.top || path.dirname(d) === d) break
  }
  if (dirs.some((d) => isExecutable(path.join(d, 'node_modules', '.bin', 'dna'))) || dnaOnPath(env)) return step
  const command = kind === 'pnp' ? PNP_HOOK_FIX : installCommand(root, t.status === 'subdir' ? t.top : root)
  const where = t.status === 'subdir' ? 'in this package or above it, up to the top,' : 'here'
  const why = kind === 'one-off' ? ' — this dna was fetched for this one run and is installed nowhere' : kind === 'pnp' ? ' — Yarn Plug\'n\'Play makes no node_modules/.bin (or install dna globally: npm i -g @calibrate-ds/dna)' : ''
  const consequence = `${strict ? 'every commit is blocked' : 'every commit goes through unchecked'} ("${strict ? MISSING_BLOCKED : MISSING_NOTICE}")`
  if (step.status === WOULD) return { ...step, detail: `${step.detail}; the hook would find no dna to run (no node_modules/.bin/dna ${where} and none on PATH)${why}: run \`${command}\` too` }
  return { ...step, status: NEEDS, command, detail: `${step.detail}, but the hook finds no dna to run: no node_modules/.bin/dna ${where}, and none on PATH, so ${consequence}${why}; \`${command}\` installs it where the hook looks` }
}

// ── 3. agent instructions ────────────────────────────────────────────────────────────
function agentStep({ root, dryRun, log, pkgDir, kindOpts }) {
  const step = { id: 'agent' }
  if (dryRun) {
    const plan = planAgentInstructions(root, undefined, undefined, { pkgDir, opts: kindOpts })
    const problem = plan.guard()
    if (plan.before === plan.after) return { ...step, status: ALREADY, file: plan.file, detail: `the dna block in ${plan.file} is current` }
    if (problem) return { ...step, status: REFUSED, file: plan.file, detail: problem }
    return { ...step, status: WOULD, file: plan.file, detail: `${plan.before == null ? 'create' : plan.hadBlock ? 'refresh the dna block in' : 'add the dna block to'} ${plan.file}` }
  }
  const r = runAgentBlock({ root, pkgDir, opts: kindOpts }) // #687: its commands as they run here
  log(r.message)
  if (r.code) return { ...step, status: REFUSED, detail: r.message.replace(/^✗ /, '') }
  return { ...step, status: r.status === 'up-to-date' ? ALREADY : DONE, file: r.file, detail: r.status === 'up-to-date' ? `the dna block in ${r.file} is current` : `the dna block written to ${r.file}` }
}

// ── 4. MCP ───────────────────────────────────────────────────────────────────────────
/** The `mcpServers` key (other than `dna`) that already runs `dna mcp`, as doctor reads it, or null. */
function dnaServerKey(servers) {
  for (const [k, s] of Object.entries(servers)) {
    const cmd = [s?.command, ...(Array.isArray(s?.args) ? s.args : [])].filter((x) => typeof x === 'string').join(' ')
    if (/\bdna\b/.test(cmd) && /\bmcp\b/.test(cmd)) return k
  }
  return null
}

function mcpStep(opts) {
  const s = mcpStepOf(opts)
  return mcpRuns(s, opts)
}
/** #687 — an entry that runs `dna mcp` needs a dna on PATH (an MCP client starts it as a command): without one it is `needs you`. */
function mcpRuns(step, { env, entryOf }) {
  if ((step.status !== DONE && step.status !== ALREADY && step.status !== WOULD) || step.runs?.command !== 'dna' || dnaOnPath(env)) return step
  const wanted = entryOf()
  const command = wanted.command !== 'dna' ? `set "dna" in "mcpServers" in ${MCP_FILE} to ${JSON.stringify(wanted)}` : 'npm i -g @calibrate-ds/dna'
  const why = 'no dna is on PATH, so an MCP client starting `dna mcp` fails (ENOENT)'
  if (step.status === WOULD) return { ...step, detail: `${step.detail}; ${why}` }
  return { ...step, status: NEEDS, command, detail: `${step.detail}, but ${why}` }
}
function mcpStepOf({ root, dryRun, log, entryOf }) {
  const step = { id: 'mcp', file: MCP_FILE }
  const entry = entryOf()
  const snippet = JSON.stringify({ mcpServers: { dna: entry } }, null, 2)
  const needs = (why) => {
    log(`  ${MCP_FILE} not changed — ${why}. Add this entry to it yourself:`)
    for (const l of snippet.split('\n')) log(`      ${l}`)
    return { ...step, status: NEEDS, command: `add "dna": ${JSON.stringify(entry)} to "mcpServers" in ${MCP_FILE}`, detail: why, snippet }
  }
  const where = agentFileTarget(root, MCP_FILE, fs, path, 'the dna entry')
  if (where.problem) return { ...step, status: REFUSED, detail: where.problem }
  let text = null
  if (exists(where.target)) {
    try { text = readProjectText(where.target) } catch (e) { return { ...step, status: REFUSED, detail: `${MCP_FILE} could not be read (${e.code ?? e.message}), so dna did not write it` } }
  }
  let next
  if (text == null) next = `${snippet}\n`
  else {
    let parsed
    try { parsed = parseJsonText(text) } catch (e) { { const d = describeJsonError(e, text); return needs(`it is not valid JSON (${d.line != null ? `line ${d.line}, column ${d.column}: ` : ''}${d.reason}), and dna never rewrites a file it cannot parse`) } }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return needs('its top level is not a JSON object')
    const servers = parsed.mcpServers
    if (servers !== undefined && (!servers || typeof servers !== 'object' || Array.isArray(servers))) return needs('its "mcpServers" is not an object')
    if (servers && Object.prototype.hasOwnProperty.call(servers, 'dna')) {
      const runs = dnaServerKey({ dna: servers.dna }) === 'dna'
      return { ...step, status: ALREADY, ...(runs ? { runs: servers.dna } : {}), detail: runs ? `"dna" is in ${MCP_FILE}` : `"dna" is in ${MCP_FILE} (it does not run \`dna mcp\`; dna init leaves it as it is)` }
    }
    const other = servers ? dnaServerKey(servers) : null
    if (other) return { ...step, status: ALREADY, runs: servers[other], detail: `"${other}" in ${MCP_FILE} already runs \`dna mcp\`` }
    const edit = addNestedMember(text, ['mcpServers', 'dna'], entry)
    if (edit.problem) return needs('dna could not add the entry without changing the rest of the file')
    next = edit.text
  }
  if (dryRun) return { ...step, status: WOULD, runs: entry, detail: `${text == null ? 'create' : 'add "dna" to "mcpServers" in'} ${MCP_FILE} (${[entry.command, ...entry.args].join(' ')})` }
  try { writeFileAtomic(where.target, next, { root }) } catch (e) { return { ...step, status: REFUSED, detail: `${MCP_FILE} not written: ${writeFailureText(e)}` } }
  log(`✓ ${text == null ? 'created' : 'added "dna" to "mcpServers" in'} ${MCP_FILE} (${[entry.command, ...entry.args].join(' ')})`)
  return { ...step, status: DONE, runs: entry, detail: `${text == null ? 'created' : '"dna" added to'} ${MCP_FILE} (${[entry.command, ...entry.args].join(' ')})` }
}

/** The step's summary line. */
export function stepLine(s) {
  const status = s.status === NEEDS ? `${NEEDS}: ${s.command}` : s.status
  return `  ${s.id.padEnd(8)} ${status} — ${s.detail}`
}

/**
 * → `{ code, dryRun, steps: [{ id, status, detail, command?, file? }], commit: [paths] }`. Prints
 * each step's own lines (the commands' own output) with `log`/`error`, then the summary.
 * `ask` (a terminal's prompt) is passed to the steps that ask; `pkgDir` is for tests only.
 */
export async function runInit({ root = process.cwd(), configPath, yes = false, ask = null, dryRun = false, strict = false, log = console.log, error = console.error, pkgDir, env = process.env, pnp = process.versions.pnp } = {}) {
  // #687 — how this dna is installed (local, Yarn Plug'n'Play, fetched for one run, global): what the
  // hook, the agent block and the MCP entry can count on. `pkgDir`, `env`, `pnp` vary it in tests.
  const kindOpts = { env, pnp }
  const kind = installKind(root, pkgDir, kindOpts)
  const t0 = hookTarget(root)
  const hookFile = committedHookFile(root, t0.status === 'subdir' ? hookTarget(t0.top) : t0)
  const watched = committable(root, { configPath, hookFile })
  const before = watched.map(bytesOf)
  const steps = []
  const section = (name) => log(`\n── ${name}`)
  section('1/4 identity'); steps.push(await identityStep({ root, configPath, yes, ask, dryRun, log }))
  section('2/4 pre-commit hook'); steps.push(hookFindsDna(await hookStep({ root, configPath, yes, ask, dryRun, strict }), { root, t: t0, strict, env, kind }))
  section('3/4 agent instructions'); steps.push(agentStep({ root, dryRun, log, pkgDir, kindOpts }))
  section('4/4 MCP server'); steps.push(mcpStep({ root, dryRun, log, env, entryOf: () => mcpServerEntry(root, pkgDir, undefined, kindOpts) }))
  for (const st of steps) delete st.runs
  // the files a new dna run wrote (the ones that belong in a commit), in the order they are listed
  const after = [...dnaFiles(root), ...watched]
  const changed = [...new Set(after)].filter((f) => { const i = watched.indexOf(f); return !sameBytes(i >= 0 ? before[i] : null, bytesOf(f)) })
  const commit = changed.map((f) => path.relative(root, f).split(path.sep).join('/'))
  const code = steps.some((s) => s.status === REFUSED || s.status === FAILED) ? 1 : 0
  log(`\ndna init${dryRun ? ' --dry-run (nothing written)' : ''}:`)
  for (const s of steps) (s.status === REFUSED || s.status === FAILED ? error : log)(stepLine(s))
  if (dryRun) log('  nothing was written; run `dna init` to make these changes')
  else if (commit.length) log(`  commit: ${commit.join(', ')}${t0.status === 'not-git' ? ' (once the repository exists)' : ` — git add ${commit.map((f) => shQuote(f)).join(' ')} && git commit`}`)
  else log('  nothing new to commit')
  return { code, dryRun, steps, commit }
}
