// The one place dna runs git (#303). Arguments are an ARRAY handed to `execFileSync`, never
// a string handed to a shell, so a path from `includePaths`, a `--base` value or an identity
// path is a single argument whatever characters it holds (a space, `;`, a backtick, `$(…)`).
// Callers put `--` before any pathspec, so a pathspec can never be read as an option, and
// every pathspec is LITERAL (#301): `:!src`, `:(exclude)x` and `a*` are paths, not magic.
import { execFileSync } from 'node:child_process'
import { AsyncLocalStorage } from 'node:async_hooks'
import path from 'node:path'
import os from 'node:os'

// A git that never answers (a stuck fsmonitor, a lock, a dead network mount) made a full
// `dna doctor` take 41 s; 10 s bounds each call.
// DNA_GIT_TIMEOUT_MS shortens it (the tests use a fake git that sleeps).
// Only an integer of 1 or more is taken; anything else (`0`, `1.5`, `abc`, empty) is the default.
const envTimeout = /^\d+$/.test(process.env.DNA_GIT_TIMEOUT_MS ?? '') ? Number(process.env.DNA_GIT_TIMEOUT_MS) : 0
export const GIT_TIMEOUT_MS = Number.isSafeInteger(envTimeout) && envTimeout >= 1 ? envTimeout : 10_000

// A diff or listing over this is a named failure, never "no changes" (the default is 1 MB).
export const GIT_MAX_BUFFER = 64 * 1024 * 1024

// Each flag stops a setting of the checkout or the user from changing what git prints or runs:
//  - core.fsmonitor: git runs the configured fsmonitor program on status-like commands.
//  - core.quotepath: a non-ASCII file name comes back C-quoted, matching no file.
//  - diff.noprefix / diff.mnemonicPrefix: the `+++ b/<file>` header is how diff mode finds files.
//  - diff.relative (#416 review): `true` makes a diff name its files from the directory git runs
//    in, not from the top, so a package of a monorepo read its own changes as outside it. (A git
//    older than the key ignores it: `-c` takes any key.)
const HARDENING = ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false', '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', '-c', 'diff.relative=false']

// #613 — a repository dna scans may come as an archive with its own `.git/config` (not a clone), and
// git runs programs that config names. dna's git calls only read, and none of them may run anything
// the repository (or the user's config) configures. Each of these is a program git would otherwise run
// on a read-only command, or a way to one (README "Security"):
//  - core.hooksPath: `git diff` refreshes the index and runs a `post-index-change` hook. (The hook
//    installer's two calls that ASK where the hooks live keep the setting: `keepHooksPath`.)
//  - diff.external: an external diff program (`--no-ext-diff` on every diff as well).
//  - core.pager: never used with a pipe; set so no setting can make it so.
//  - log.showSignature: `git log` on a commit carrying a signature runs `gpg.program`.
//  - protocol.allow=never, and GIT_ALLOW_PROTOCOL= (empty) and GIT_NO_LAZY_FETCH=1 below: a partial
//    clone fetches a missing object on `cat-file`, running `core.sshCommand` or a remote helper (an
//    `ext::` url runs its command directly). A repository's own `protocol.<name>.allow=always` beats
//    `protocol.allow`, and GIT_NO_LAZY_FETCH exists only from git 2.44; an empty GIT_ALLOW_PROTOCOL
//    allows no transport whatever the config says (every git since 2.12). No dna call needs the network.
//  - credential.helper / core.askPass: emptied for the same reason (a fetch would ask for them).
// The repository's and the user's `filter.<name>.*` drivers are emptied per call (`filterOverrides`).
// A submodule's own config is never reached: every diff passes `--ignore-submodules=dirty`
// (DIFF_FLAGS), so git does not run `git status` inside a submodule.
const NEUTRAL = ['-c', `core.hooksPath=${os.devNull}`, '-c', 'diff.external=', '-c', 'core.pager=cat', '-c', 'log.showSignature=false', '-c', 'protocol.allow=never', '-c', 'credential.helper=', '-c', 'core.askPass=']
const NEUTRAL_KEEP_HOOKS = NEUTRAL.slice(2)
const FILTER_VARS = ['clean', 'smudge', 'process']

/** #613 — the names of every filter driver git's config defines for `cwd` (the repository's, the
 *  user's, the system's, and what they include), read with `git config --get-regexp`, which only
 *  reads. `[]` when there is none (git exits 1); throws when git could not answer, so a call never
 *  runs without its filters emptied. */
// #613 review — the filter list of each directory, read once per command (`withGitFilterCache`, opened
// by the command's read guard, core/safe-read.mjs): a long-lived `dna mcp` reads it again on its next call
const filterCache = new AsyncLocalStorage()
/** Run `fn` with one filter list per directory for its git calls. A run already inside one keeps it. */
export function withGitFilterCache(fn) {
  return filterCache.getStore() ? fn() : filterCache.run(new Map(), fn)
}
function filterNames(cwd, timeoutMs, env) {
  const cache = filterCache.getStore()
  const key = path.resolve(cwd ?? '.')
  if (cache?.has(key)) return cache.get(key)
  const names = readFilterNames(cwd, timeoutMs, env)
  cache?.set(key, names)
  return names
}
function readFilterNames(cwd, timeoutMs, env) {
  let out
  try {
    out = execFileSync('git', [...HARDENING, ...NEUTRAL, 'config', '-z', '--get-regexp', '^filter\\.'], { encoding: 'utf8', cwd, stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs, maxBuffer: GIT_MAX_BUFFER, env })
  } catch (e) {
    if (e?.status === 1 && !String(e?.stderr ?? '').trim()) return []
    throw e
  }
  const names = new Set()
  for (const entry of out.split('\0')) {
    const nl = entry.indexOf('\n')
    const key = nl === -1 ? entry : entry.slice(0, nl)
    const dot = key.lastIndexOf('.')
    if (key.startsWith('filter.') && dot > 'filter.'.length) names.add(key.slice('filter.'.length, dot))
  }
  return [...names]
}

/** #613 — every filter driver emptied, for one call: `-c filter.<name>.clean=` (and smudge, process,
 *  `required=false`) for each name git can read in a `-c` (one holding `=` it cannot: `-c` splits at
 *  the first one), and the same keys as `GIT_CONFIG_KEY_<n>` / `GIT_CONFIG_VALUE_<n>` (git 2.31 and
 *  later), which carry any name. Appended after variables of that kind the environment already
 *  holds, so ours are read last and win. */
function filterOverrides(names, env) {
  const args = []
  const pairs = []
  for (const name of names) {
    for (const v of FILTER_VARS) pairs.push([`filter.${name}.${v}`, ''])
    pairs.push([`filter.${name}.required`, 'false'])
    if (!name.includes('=')) for (const [k, val] of pairs.slice(-4)) args.push('-c', `${k}=${val}`)
  }
  if (!pairs.length) return { args, env: {} }
  const had = /^[0-9]+$/.test(env.GIT_CONFIG_COUNT ?? '') ? Number(env.GIT_CONFIG_COUNT) : 0
  const vars = { GIT_CONFIG_COUNT: String(had + pairs.length) }
  pairs.forEach(([k, val], i) => { vars[`GIT_CONFIG_KEY_${had + i}`] = k; vars[`GIT_CONFIG_VALUE_${had + i}`] = val })
  return { args, env: vars }
}

/** #416 review — the flags every `git diff` dna reads takes, so no setting of the checkout, the
 *  user or the environment changes what it prints: `--no-ext-diff` (`diff.external`,
 *  `GIT_EXTERNAL_DIFF`: another program writes the diff, without the `+++ b/` headers),
 *  `--no-textconv` (a `diff=<driver>` attribute's textconv rewrites the lines, so their numbers
 *  are not the file's), `--no-color` (`color.ui=always` wraps the headers in escape codes), and
 *  fixed `a/` and `b/` prefixes (`diff.srcPrefix` / `diff.dstPrefix`). All are older than git 1.7. */
export const DIFF_FLAGS = ['--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', '--ignore-submodules=dirty']

/** Run git; return its stdout. Throws on a non-zero exit, a timeout or a missing git.
 *  Pathspecs are literal (`git --literal-pathspecs`): a directory still matches everything
 *  beneath it, and nothing in a path is a pattern or pathspec magic. `magicPathspecs: true`
 *  leaves git's own pathspec reading on, for the calls that need it: one whose
 *  pathspecs are meant as globs (identity staleness, #350, which marks every other
 *  pathspec `:(literal)`), and `check-ignore`, which refuses the literal option.
 *  `cleanPathspecEnv: true` runs git without the `PATHSPEC_ENV` variables, so pathspecs that
 *  carry their own magic mean what they say (identity staleness, #350); a literal call always
 *  runs without them (#429), and so does `check-ignore` when asked (`identityTracking`). `env` sets variables
 *  for the one call (below). */
// #350 — environment variables that change how git reads EVERY pathspec of a call
// (`GIT_LITERAL_PATHSPECS=1` turns `:(glob)x` into a path named `:(glob)x`)
export const PATHSPEC_ENV = ['GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS']
// `env`: variables set for this one call, over the process's own (#401: `{ LC_ALL: 'C' }` for a
// call whose stderr is read for git's words, which git translates; LC_ALL also overrides LANGUAGE)
// `input`: text handed to git on stdin (#416 review: `check-ignore --stdin -z`)
// `encoding`: 'buffer' returns stdout as bytes (#554: `cat-file --batch`, whose sizes are in bytes)
export function gitRun(args, cwd, { timeoutMs = GIT_TIMEOUT_MS, maxBuffer = GIT_MAX_BUFFER, magicPathspecs = false, cleanPathspecEnv = false, env: extraEnv, input, encoding = 'utf8', keepHooksPath = false } = {}) {
  // a call that writes its own pathspec magic is not left to the user's shell to reinterpret.
  // #429 — nor is a literal call (`--literal-pathspecs`): git refuses to combine it with a
  // GIT_GLOB_PATHSPECS or GIT_ICASE_PATHSPECS in the environment ("global 'literal' pathspec
  // setting is incompatible with all other global pathspec settings"), which made the tracking
  // line and diff mode fail; its pathspecs are literal whatever the variables say. Only when one
  // of them is set, so every other call inherits the environment exactly as before.
  const clean = cleanPathspecEnv || (!magicPathspecs && PATHSPEC_ENV.some((k) => process.env[k] !== undefined))
  const baseEnv = clean ? Object.fromEntries(Object.entries(process.env).filter(([k]) => !PATHSPEC_ENV.includes(k))) : extraEnv ? process.env : undefined
  // #613 — GIT_NO_LAZY_FETCH: a partial clone never fetches a missing object (git 2.44 and later;
  // `protocol.allow=never` stops it on an older git)
  const callEnv = { ...(baseEnv ?? process.env), ...(extraEnv ?? {}), GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' }
  const names = filterNames(cwd, timeoutMs, callEnv)
  // #613 review — fail safe, and say why: past this many, or past what the system takes on one command
  // line (E2BIG), git is not run at all rather than run with a filter left in place
  if (names.length > MAX_FILTERS) throw tooManyFilters(names.length)
  const filters = filterOverrides(names, callEnv)
  const env = { ...callEnv, ...filters.env }
  try {
    return execFileSync('git', [...HARDENING, ...(keepHooksPath ? NEUTRAL_KEEP_HOOKS : NEUTRAL), ...filters.args, ...(magicPathspecs ? [] : ['--literal-pathspecs']), ...args], { encoding, cwd, stdio: ['pipe', 'pipe', 'pipe'], timeout: timeoutMs, maxBuffer, env, ...(input !== undefined ? { input } : {}) })
  } catch (e) {
    if (e?.code === 'E2BIG' && names.length) throw tooManyFilters(names.length)
    throw e
  }
}

/** #613 review — the most filter drivers dna empties on one git call. */
export const MAX_FILTERS = 1000
const tooManyFilters = (n) => Object.assign(new Error('too many git filters'), { code: 'EDNAFILTERS', stderr: `the repository's git config defines ${n} filter drivers; dna cannot empty that many on one git call, so it did not run git — not checked` })

/** A path as git prints it in a diff header, decoded. Git C-quotes a name holding a double
 *  quote, a backslash or a control character (`"a\"b.css"`, `\t`, `\n`, `\\`, octal `\NNN`
 *  for a byte); a name it did not quote is returned as it is. `null` when the text opens
 *  with a quote and is not a well-formed quoted name. */
const C_ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 }
export function gitUnquote(text) {
  if (!text.startsWith('"')) return text
  if (text.length < 2 || !text.endsWith('"')) return null
  const bytes = []
  const chars = [...text.slice(1, -1)]
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === '"') return null
    if (chars[i] !== '\\') { bytes.push(...Buffer.from(chars[i], 'utf8')); continue }
    const octal = /^[0-3][0-7]{2}/.exec(chars.slice(i + 1, i + 4).join(''))
    if (octal) { bytes.push(parseInt(octal[0], 8)); i += 3; continue }
    const code = C_ESCAPES[chars[i + 1]]
    if (code === undefined) return null
    bytes.push(code); i++
  }
  return Buffer.from(bytes).toString('utf8')
}

/** What to call a git failure that wrote nothing to stderr: its exit code, the signal that
 *  ended it, or the system error code. */
export const gitSilentFailure = (e) => (typeof e?.status === 'number' ? `exit ${e.status}` : e?.signal ? `ended by ${e.signal}` : e?.code ? String(e.code) : 'it could not be run')

/** Run git and say what happened: `{ ok, out, timedOut, overflowed, missing, status, stderr, message }`.
 *  Never throws. `overflowed`: the output went over `GIT_MAX_BUFFER` (#316). `missing`: git
 *  is not installed (#416: where no `.git` is in sight, that is no repository, not a failure).
 *  `status` is the exit code (null when git could not run, was killed or timed out); `stderr` is the
 *  first line git wrote there ('' when it wrote none); `message` is the named sentence for a
 *  call that did not succeed — `git did not answer within N ms (git diff)` or `git diff
 *  failed: <first line of stderr>`, and `exit <code>` when git said nothing (never the
 *  command line Node puts in its own error text). */
export function gitTry(args, cwd, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? GIT_TIMEOUT_MS
  try {
    return { ok: true, out: gitRun(args, cwd, opts), timedOut: false, overflowed: false, missing: false, status: 0, stderr: '', message: null }
  } catch (e) {
    const timedOut = e?.code === 'ETIMEDOUT'
    const first = String(e?.stderr ?? '').split('\n').find((l) => l.trim()) || ''
    const why = e?.code === 'ENOENT' ? 'git is not installed' : e?.code === 'ENOBUFS' ? `output over ${GIT_MAX_BUFFER} bytes` : first.trim() || gitSilentFailure(e)
    // #316 — a call the timeout ended has no exit code to go by: one that exited in the moment
    // the timer fired comes back with a status (0 included), and a caller reading `status`
    // took the timeout for git's answer ("cannot resolve base ref … is the history shallow?").
    return { ok: false, out: '', timedOut, overflowed: e?.code === 'ENOBUFS', missing: e?.code === 'ENOENT', status: !timedOut && typeof e?.status === 'number' ? e.status : null, stderr: first.trim(), message: timedOut ? `git did not answer within ${timeoutMs} ms (git ${args[0]})` : `git ${args[0]} failed: ${why}` }
  }
}

/** Run git; return its stdout, or '' on any failure — only for a call where "no answer"
 *  genuinely means "nothing to report". */
export function gitOut(args, cwd, opts) {
  const r = gitTry(args, cwd, opts)
  return r.ok ? r.out : ''
}
