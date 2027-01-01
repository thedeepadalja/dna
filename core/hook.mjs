// Pre-commit hook body + detection (#121, #161), shared between `bin/dna.mjs`
// (`dna hook install`), `core/doctor.mjs` (the `hook` line) and `core/start.mjs` (`dna
// start`'s closing hint) so the marker string, the hook content and the answer to "where
// does git run this project's pre-commit hook from" live in exactly one place.
import { packageJsonText, readRegularText, escapeName } from './safe-read.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { writeFileSafe } from './safe-write.mjs' // #653
import { AsyncLocalStorage } from 'node:async_hooks'
import { gitTry } from './git.mjs'
import { changedLines, isYes } from './consent.mjs'
import { MAX_LINK_HOPS } from './inside-root.mjs' // #523 — the one cap on links, shared with the project-state checks

// Marker embedded in every pre-commit hook `dna hook install` writes — lets a
// re-install recognize its own prior output (safe to overwrite) vs. a foreign/user
// hook (must not clobber, #121), and lets `dna start`'s closing hint (#161) tell
// whether a dna-managed hook already exists without duplicating this string.
export const HOOK_MARKER = '# installed by `dna hook install`'

// Static gate only (#161): lint + cn-merge guard. `render` (headless Chrome) and
// `manifest` are expensive and environment-dependent — they belong in CI or an
// explicit `dna check --only=render,manifest` run, never blocking every commit.
// Prefers the project-local install (`./node_modules/.bin/dna`) so the hook runs the
// version the team actually pinned in package.json, falling back to `dna` on PATH for
// global-only installs. Plain POSIX `sh`, no npx, no network.
//
// #215: `--config=<path>` threads through to the `check` call the hook body runs, so a
// project that reads a ds-lint config from a non-default location (`dna check
// --config=<path>`, #214) gets the SAME config honored on every commit, not just when
// run by hand. Omitting `configPath` (the common case) produces a hook body
// byte-identical to before this change — `hookContent()` with no argument IS the
// default export below, not a near-miss of it.
//
// Single-quoted (issue #215 post-review): a path containing a space (or any other
// shell-special character) written unquoted into the `sh` command line breaks at
// commit time — `sh` word-splits it into multiple arguments. Single-quoting is POSIX
// `sh`-safe for every character except a literal `'`, which is escaped as `'\''`
// (close the quote, an escaped literal quote, reopen the quote) — the standard POSIX
// idiom, not project-specific.
export function shQuote(value) {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

//
// #499: when dna is installed nowhere (no local install, none on PATH) the hook used to exit 127
// and `|| exit 1` blocked every commit. It now prints MISSING_NOTICE and lets the commit through;
// `dna hook install --strict` writes the form that prints MISSING_BLOCKED and blocks instead.
// `DNA_HOOK=1` in front of the check marks the run as a hook's: `dna check` then appends nothing to
// `decisions.jsonl` (it is committed, and the hook never stages it) and warns, never blocking, when
// the dna that runs is not the version package.json pins. Older dna ignores the variable.
// The default missing-dna branch never exits: `DNA=true` makes the check line below a no-op, so any
// line after it in the file (a team's, a pasted package line) still runs.
export const MISSING_NOTICE = 'dna: not installed (run npm install) — commit not checked'
export const MISSING_BLOCKED = 'dna: not installed (run npm install) — commit blocked (hook installed with --strict)'
export const HOOK_ENV = 'DNA_HOOK'

// `dna hook install` runs inside this store so every line and body it writes (and compares against)
// is the `--strict` form or not, without threading a flag through each helper below. Outside an
// install (doctor, `dna start`) the store is empty: both forms count as current.
const strictStore = new AsyncLocalStorage()
export const withHookStrictness = (strict, fn) => strictStore.run(!!strict, fn)
const wantedStrict = () => strictStore.getStore()
const strictNow = () => wantedStrict() === true

// #662 — the steps the hook's check runs: lint, the cn-merge guard and `dna similar` on the staged
// change (a rebuild of a library component is a warning; `similar.block: true` makes it an error).
// The similar step is asked for by the variable SIMILAR_ENV, never by `--only`: a dna without the
// step ignores the variable and runs `--only=lint,cn` as before, so a hook written by this dna never
// fails a commit run by an older one (a pinned local install, a teammate's shared hooks directory,
// an older branch checked out). Costs nothing at commit time: no probe, no second process.
// PREVIOUS_STEPS is what the hooks of 0.2.31 to 0.2.40 ran: still dna's, recognised, and outdated.
export const HOOK_STEPS = 'lint,cn,similar'
export const PREVIOUS_STEPS = 'lint,cn'
export const SIMILAR_ENV = 'DNA_HOOK_SIMILAR'
/** The variables and `--only` of the hook's check, for the steps it runs. */
const checkEnv = (steps) => (steps === HOOK_STEPS ? `${HOOK_ENV}=1 ${SIMILAR_ENV}=1` : `${HOOK_ENV}=1`)
export const HOOK_CALL = `${HOOK_ENV}=1 ${SIMILAR_ENV}=1 dna check --only=lint,cn`
/** #662 — why the guarded line of 0.2.31 to 0.2.40 is outdated. */
export const GUARDED_NO_SIMILAR = 'it runs no similar step, so a commit that rebuilds a library component is not checked for it'
export function hookContent(configPath, strict = strictNow(), steps = HOOK_STEPS) {
  const configFlag = configPath ? ` --config=${shQuote(configPath)}` : ''
  return `#!/bin/sh
${HOOK_MARKER}
# New session? Run \`dna inventory\` first — check what exists before building anything new.
if [ -x ./node_modules/.bin/dna ]; then
  DNA=./node_modules/.bin/dna
elif command -v dna >/dev/null 2>&1; then
  DNA=dna
else
  echo "${strict ? MISSING_BLOCKED : MISSING_NOTICE}" >&2
  ${strict ? 'exit 1' : 'DNA=true'}
fi
${checkEnv(steps)} "$DNA" check --only=lint,cn${configFlag} || exit 1
`
}

// The hook body dna wrote before #499 (0.2.30 and earlier): still dna's own, recognised wherever
// the current one is, and never current — a re-install with `--force` replaces it.
export function legacyHookContent(configPath) {
  const configFlag = configPath ? ` --config=${shQuote(configPath)}` : ''
  return `#!/bin/sh
${HOOK_MARKER}
# New session? Run \`dna inventory\` first — check what exists before building anything new.
if [ -x ./node_modules/.bin/dna ]; then
  DNA=./node_modules/.bin/dna
else
  DNA=dna
fi
"$DNA" check --only=lint,cn${configFlag} || exit 1
`
}

export const HOOK_CONTENT = hookContent(undefined, false)

// Every whole-file body dna has written, for a given `--config`.
const contentTexts = (cp) => [hookContent(cp, false), hookContent(cp, true), hookContent(cp, false, PREVIOUS_STEPS), hookContent(cp, true, PREVIOUS_STEPS), legacyHookContent(cp)]
/** Is this text byte for byte a hook body dna has written (any form, the legacy one included)? */
export const isDnaContent = (text, cp) => contentTexts(cp).includes(text)
// the forms that count as up to date: the wanted one during an install, either outside one
const currentContents = (cp) => (wantedStrict() === undefined ? [hookContent(cp, false), hookContent(cp, true)] : [hookContent(cp)])
/** Is this text byte for byte the hook body dna writes now (`--strict` or not: either, outside an install)? */
export const isCurrentContent = (text, cp) => currentContents(cp).includes(text)

// Extracts the `--config=<path>` a hook body (or dna's one line, below) was installed
// with, if any, straight from the text itself (issue #215 revision) — the ONLY honest
// source: what doctor or a later install was given has no necessary relationship to what
// an earlier install was given.
//
// `hookContent` single-quotes the path (a space or other shell-special character breaks
// an unquoted word at commit time) — so this reads the quoted form first. The lazy
// `(.*?)'(?= \|\|)` stops at the LAST `'` immediately before ` ||`, which is the true
// closing quote even when the path itself contains an escaped literal `'` (written as the
// 4-character `'\''` idiom, which never matches `' ` on its own since it's never followed
// by a space). Falls back to the legacy unquoted form so a hand-written hook — or one
// this same string ever produced before that fix — still reads correctly, never a false
// "outdated".
export function parseHookConfigPath(body) {
  if (!body) return undefined
  const quoted = /--config='(.*?)'(?= \|\|)/.exec(body)
  if (quoted) return quoted[1].replace(/'\\''/g, "'")
  return /--config=(\S+)/.exec(body)?.[1]
}

// ── #348: a pre-commit file dna does not own ─────────────────────────────────────────
// With `core.hooksPath` set (a hook manager, or a team by hand) git runs hooks from that
// directory and never reads `.git/hooks`. The pre-commit file there belongs to the human
// or to that tool, so dna never writes a whole file: it adds ONE line, wrapped in a
// marked block, and only with `--force`. The single line runs exactly what
// `hookContent`'s body runs (the local install first, `dna` on PATH as the fallback,
// `--config` threaded through) and sets no shell variable in someone else's script.
const configFlagOf = (configPath) => (configPath ? ` --config=${shQuote(configPath)}` : '')
export function hookLine(configPath, strict = strictNow(), steps = HOOK_STEPS) {
  const run = (bin) => `${checkEnv(steps)} ${bin} check --only=lint,cn${configFlagOf(configPath)} || exit 1`
  return `if [ -x ./node_modules/.bin/dna ]; then ${run('./node_modules/.bin/dna')}; elif command -v dna >/dev/null 2>&1; then ${run('dna')}; else echo "${strict ? MISSING_BLOCKED : MISSING_NOTICE}" >&2${strict ? '; exit 1' : ''}; fi`
}
// #499 — the line as 0.2.30 and earlier wrote it (recognised as dna's, never current)
export function legacyHookLine(configPath) {
  const run = (bin) => `${bin} check --only=lint,cn${configFlagOf(configPath)} || exit 1`
  return `if [ -x ./node_modules/.bin/dna ]; then ${run('./node_modules/.bin/dna')}; else ${run('dna')}; fi`
}
// the lines a block holds that count as up to date for `lineFor`: the wanted form during an install, both outside one
function currentLines(lineFor, cp) {
  const ws = wantedStrict() === undefined ? [false, true] : [wantedStrict()]
  return ws.map((b) => strictStore.run(b, () => lineFor(cp)))
}

// The GUARDED line, for a pre-commit file outside the project (a global `core.hooksPath`):
// git runs that file in every repository using the directory, so the line does nothing
// where dna is not installed locally — no `dna` on PATH fallback.
export function hookLineGuarded(configPath, steps = HOOK_STEPS) {
  return `if [ -x ./node_modules/.bin/dna ]; then ${checkEnv(steps)} ./node_modules/.bin/dna check --only=lint,cn${configFlagOf(configPath)} || exit 1; fi`
}
// #499 — the guarded line before the `DNA_HOOK=1` prefix: still dna's, left as it is, and (#575) outdated
const legacyHookLineGuarded = (configPath) => `if [ -x ./node_modules/.bin/dna ]; then ./node_modules/.bin/dna check --only=lint,cn${configFlagOf(configPath)} || exit 1; fi`

// The block's first and last lines. Neither contains HOOK_MARKER: a file holding dna's
// block is never mistaken for a file dna wrote (which a re-install would replace whole).
export const BLOCK_BEGIN = '# >>> dna hook install >>>'
export const BLOCK_END = '# <<< dna hook install <<<'
// #418 — a block marked with the directory it checks, in the pre-commit file git runs at the top
// of a monorepo: one per package (`pkg/web`, named from the top) and the top's own (`.` — no
// package below the top is ever named `.`). The same block as #348's, with the directory in its
// marker lines; `label` omitted is #348's block.
export const TOP_LABEL = '.'
const TOP_NAME = `dna's block for the top of the repository (${TOP_LABEL})`
export const blockBeginOf = (label) => (label == null ? BLOCK_BEGIN : `# >>> dna hook install (${label}) >>>`)
export const blockEndOf = (label) => (label == null ? BLOCK_END : `# <<< dna hook install (${label}) <<<`)
export function hookBlock(configPath, { label, line } = {}) {
  return `${blockBeginOf(label)} added by dna; delete from this line through the <<< line to remove it\n${line ?? hookLine(configPath)}\n${blockEndOf(label)}\n`
}

// #418 — every block marked with a directory, in a file's lines (CR already removed): `{ blocks:
// [{ label, start, end }], unpaired: { begins, ends } | null }` (0-based indexes; `unpaired` the
// marker lines that do not pair up, `{ line, label }` with 1-based line numbers: a block opened
// inside another, an end with no begin, or of another directory, a begin never ended). The label
// is read up to the last `) >>>` / `) <<<` of its line, so a directory name holding a `)` is read whole.
const LABELLED_BEGIN = /^# >>> dna hook install \((.*)\) >>>(?: |$)/
const LABELLED_END = /^# <<< dna hook install \((.*)\) <<<$/
export function labelledBlocks(lines) {
  const blocks = [], begins = [], ends = []
  let open = null
  lines.forEach((l, i) => {
    const b = LABELLED_BEGIN.exec(l)
    if (b) {
      if (open) begins.push({ line: open.start + 1, label: open.label })
      open = { label: b[1], start: i }
      return
    }
    const e = LABELLED_END.exec(l)
    if (!e) return
    if (open && open.label === e[1]) { blocks.push({ ...open, end: i }); open = null } else ends.push({ line: i + 1, label: e[1] })
  })
  if (open) begins.push({ line: open.start + 1, label: open.label })
  return { blocks, unpaired: begins.length || ends.length ? { begins, ends } : null }
}
const linesOf = (text) => text.split('\n').map((l) => l.replace(/\r$/, ''))
/** Does this text hold a block (or a marker line) dna marks with a directory (#418)? */
export const hasLabelledBlocks = (text) => {
  if (text == null) return false
  const { blocks, unpaired } = labelledBlocks(linesOf(text))
  return blocks.length > 0 || !!unpaired
}

/** dna's line (or its guarded form), for whatever `--config` it carries: `{ guarded,
 *  configPath }`, or null. Surrounding whitespace (a BOM, a CR) is not part of the line. */
export function dnaLineOf(line) {
  const l = line.trim()
  if (!l.startsWith('if ')) return null
  const configPath = parseHookConfigPath(l)
  // `current`: the line is the form dna writes now (an install's wanted form, either outside one);
  // the 0.2.30 form is dna's and not current; a guarded line is never rewritten by dna (#575: the one without DNA_HOOK=1 is not current, and dna prints its replacement)
  if (l === hookLine(configPath, false)) return { guarded: false, configPath, current: wantedStrict() !== true }
  if (l === hookLine(configPath, true)) return { guarded: false, configPath, current: wantedStrict() !== false }
  if (l === legacyHookLine(configPath)) return { guarded: false, configPath, current: false }
  // #662 — the line of 0.2.31 to 0.2.40 (no similar step): dna's, not current
  if (l === hookLine(configPath, false, PREVIOUS_STEPS) || l === hookLine(configPath, true, PREVIOUS_STEPS)) return { guarded: false, configPath, current: false }
  // #575 — the guarded line without `DNA_HOOK=1` is dna's, and not current: without the prefix a commit through it judges the working tree, not the staged content
  if (l === hookLineGuarded(configPath)) return { guarded: true, configPath, current: true }
  if (l === hookLineGuarded(configPath, PREVIOUS_STEPS)) return { guarded: true, configPath, current: false, stale: 'no-similar' } // #662
  if (l === legacyHookLineGuarded(configPath)) return { guarded: true, configPath, current: false }
  return null
}
export const isDnaLine = (line) => !!dnaLineOf(line)

// The check line of `hookContent`'s body. In a file that also carries HOOK_MARKER, it is a
// copy of dna's whole hook pasted into the file git runs: dna's check, already there.
function copiedCheckOf(line) {
  const l = line.trim()
  const configPath = parseHookConfigPath(l)
  const rest = `"$DNA" check --only=lint,cn${configFlagOf(configPath)} || exit 1`
  if (l === `${checkEnv(HOOK_STEPS)} ${rest}`) return { configPath }
  // #662 — 0.2.31 to 0.2.40's check line (no similar step), and the 0.2.30 one: dna's, not current
  return l === rest || l === `${checkEnv(PREVIOUS_STEPS)} ${rest}` ? { configPath, legacy: true } : null
}

// #387 round 3: joined without normalizing, so a root such as `lnk/..` (an MCP `cwd`) is the
// directory git itself runs in, not the one text normalization names
export function isGitRepo(root) {
  return fs.existsSync(joinName(root, '.git'))
}

// ── #387: where the SYSTEM takes a path ──────────────────────────────────────────────
// A path git prints, or a link's target, is never normalized as text. `lnk/..` is the parent
// of the directory `lnk` points to, not the directory holding `lnk` — which is what
// path.resolve/join/normalize say, and fs.realpathSync too for a path that does not exist.
// `walkPath` reads an absolute path one name at a time, as the system does when it opens
// it: a `..` is taken from the real directory reached so far, a link is replaced by its
// target (a relative one read from the directory holding the link), every link of a chain is
// followed (a dangling end included). Only the part that exists is canonicalised, with
// `fs.realpathSync.native` (the real spelling on a case-insensitive disk); the names that do
// not exist yet are appended as written. Result `{ path, tooDeep, stuck }`:
//  - `path`: where a write to `p` lands — creating, at most, the missing directories of
//    `path` itself (what `dna hook install` does for a dangling link inside the project);
//  - `tooDeep`: more than MAX_LINK_HOPS links (a loop included); nothing past it is resolved;
//  - `stuck`: `{ kind, at, code? }` when no write can land anywhere knowable, so callers
//    refuse: `dotdot` (a `..` under `at`, which does not exist: where it leads depends on
//    what is created later), `not-dir` (the path goes on through `at`, which is not a
//    directory), `dir-name` (it ends in `/` or `.` under `at`, which does not exist: it names a
//    directory, never a file), `unreadable` (`at` could not be looked at: `code`).
// 32: the most links macOS (and so git there) follows in one path; Linux allows 40. A longer
// chain is refused by name, never written through, and never reaches a raw ELOOP.
const SEPARATORS = process.platform === 'win32' ? /[\\/]/ : /\//
const hasDotDot = (p) => p.split(SEPARATORS).includes('..')
// `name` under `dir` without normalizing: a `..` left in `dir` (a path that cannot be followed,
// `stuck`) must stay where it is, not swallow the name before it
const joinName = (dir, name) => (hasDotDot(dir) ? `${dir}${path.sep}${name}` : path.join(dir, name))
const canonical = (dir) => { try { return fs.realpathSync.native(dir) } catch { return dir } }
export function walkPath(p) {
  let cur = path.parse(p).root
  const todo = p.slice(cur.length).split(SEPARATORS)
  let hops = 0
  while (todo.length) {
    const name = todo.shift()
    if (name === '' || name === '.') continue
    // `cur` is always a real directory (no link, no `..` in it): its parent is its dirname
    if (name === '..') { cur = path.dirname(cur); continue }
    const next = path.join(cur, name)
    let st
    try { st = fs.lstatSync(next) } catch (e) {
      if (e.code !== 'ENOENT') return { path: next, tooDeep: false, stuck: { kind: 'unreadable', at: cur, code: e.code ?? e.message } }
      // `next` does not exist: the rest is appended as written, unless it cannot be
      const at = path.join(canonical(cur), name)
      if (todo.includes('..')) return { path: [at, ...todo].join(path.sep), tooDeep: false, stuck: { kind: 'dotdot', at } }
      const names = todo.filter((n) => n !== '' && n !== '.')
      const last = todo.length ? todo[todo.length - 1] : name
      if (last === '' || last === '.') return { path: [at, ...names].join(path.sep), tooDeep: false, stuck: { kind: 'dir-name', at } }
      return { path: [at, ...names].join(path.sep), tooDeep: false, stuck: null }
    }
    if (st.isSymbolicLink()) {
      if (++hops > MAX_LINK_HOPS) return { path: next, tooDeep: true, stuck: null }
      const target = fs.readlinkSync(next)
      if (path.isAbsolute(target)) cur = path.parse(target).root
      todo.unshift(...target.slice(path.isAbsolute(target) ? cur.length : 0).split(SEPARATORS))
      continue
    }
    // a name after a file (`file/x`, `file/..`, `file/`): the system refuses, ENOTDIR
    if (!st.isDirectory() && todo.length) return { path: [next, ...todo].join(path.sep), tooDeep: false, stuck: { kind: 'not-dir', at: canonical(next) } }
    cur = next
  }
  return { path: canonical(cur), tooDeep: false, stuck: null }
}
const realpathLoose = (p) => walkPath(p).path
// the directory git runs in for `root` (relative to the process's own directory), walked
const realRootOf = (root) => realpathLoose(path.isAbsolute(root) ? root : `${process.cwd()}${path.sep}${root}`)

/**
 * #401 — where `root` is, as git sees it. `.git` at the root is the top of a repository, as
 * before (no git call). Otherwise git is asked (`git rev-parse --show-toplevel`), so a
 * directory below the top of a repository is never called "not a git repository":
 *  - `{ status: 'top' }` — `.git` at the root;
 *  - `{ status: 'not-git' }` — git says no repository holds it (or the root is no directory);
 *  - `{ status: 'subdir', here, top }` — inside the repository whose top is `top`, below it;
 *    both are the real directories (`walkPath`), never normalized as text;
 *  - `{ status: 'git-error', message, timedOut, missing }` — git did not answer, or failed some
 *    other way (`git did not answer within N ms (git rev-parse)`, git's own first line): nothing
 *    guessed. `missing`: git is not installed.
 * Git naming the root itself, or a top that does not hold it (`GIT_DIR` / `GIT_WORK_TREE`
 * set by hand), stays `not-git`, as before #401.
 */
export function repoPlace(root) {
  if (isGitRepo(root)) return { status: 'top' }
  // #416 review — within one run (`withRepoPlaceCache`) git is asked once per root: identity
  // staleness, the token sources it cannot count, tracking and doctor's hook line all ask
  const cache = placeRuns.getStore()
  const key = path.isAbsolute(root) ? root : `${process.cwd()}${path.sep}${root}`
  if (cache?.has(key)) return cache.get(key)
  const place = askRepoPlace(root)
  cache?.set(key, place)
  return place
}

// #416 review — one `repoPlace` answer per root for the length of one `dna check` or `dna doctor`
// run (an MCP call included), never longer: a repository created between two MCP calls is seen.
const placeRuns = new AsyncLocalStorage()
export const withRepoPlaceCache = (fn) => (placeRuns.getStore() ? fn() : placeRuns.run(new Map(), fn))

function askRepoPlace(root) {
  const here = realRootOf(root)
  let isDir = false
  try { isDir = fs.statSync(here).isDirectory() } catch { /* absent: no git can run there */ }
  if (!isDir) return { status: 'not-git' }
  // LC_ALL=C: git translates its messages (`Kein Git-Repository`), and this one is read below
  const r = gitTry(['rev-parse', '--show-toplevel'], root, { env: { LC_ALL: 'C' } })
  if (!r.ok) {
    // exit 128 with "not a git repository" is git's answer; anything else (a timeout, git
    // missing, "dubious ownership") is named in git's own words
    if (r.status === 128 && /not a git repository/i.test(r.stderr)) return { status: 'not-git' }
    // #416 — `timedOut` and `missing` (git not installed) for the callers that stay silent where
    // no repository is known (identity staleness and tracking, core/lint.mjs)
    return { status: 'git-error', message: r.message, timedOut: r.timedOut, missing: r.missing }
  }
  const out = r.out.replace(/\r?\n$/, '')
  if (!out || !path.isAbsolute(out)) return { status: 'git-error', message: 'git named no top-level directory' }
  const top = realpathLoose(out)
  if (!isInside(top, here)) return { status: 'not-git' }
  return { status: 'subdir', here, top }
}

/**
 * #416 — the one line that runs dna's check in a package below the top, for the pre-commit file
 * git runs in the top directory: `(cd '<package>' && <dna's line>) || exit 1`. The package is
 * named relative to the top (`place.here` and `place.top` are the real directories, `walkPath`),
 * so the same line serves every worktree of the repository. dna does not write it.
 * `unset GIT_DIR GIT_WORK_TREE` (#416 review): in a linked worktree git runs the hook with
 * `GIT_DIR=<repo>/.git/worktrees/<name>` and no `GIT_WORK_TREE`, so after the `cd` git would
 * take the package as the top of the work tree and read every tracked file as untracked; once
 * unset, git finds the repository from the package itself, as when dna is run by hand.
 */
export function subdirHookLine(place, configPath) {
  const rel = path.relative(place.top, place.here).split(path.sep).join('/')
  return `(cd ${shQuote(rel)} && unset GIT_DIR GIT_WORK_TREE && ${abovePath(rel)} && ${hookLine(configPath)}) || exit 1`
}
/**
 * #687 — `PATH="…"` with the node_modules/.bin of each directory above the package, up to the top
 * (nearest first), put before PATH: a workspace installs dna once, at the top (npm and yarn hoist
 * it; a pnpm root devDependency is linked there only), where the package's ./node_modules/.bin/dna
 * is absent, so `command -v dna` in dna's line finds that one before any dna on PATH. Named from
 * the package (`$PWD/..`), so the same line serves every worktree. `rel`: the package from the top.
 */
export function abovePath(rel) {
  return `PATH="${rel.split('/').map((_, i) => `$PWD/${'../'.repeat(i + 1)}node_modules/.bin`).join(':')}:$PATH"`
}

/**
 * #401 — what to say for a `subdir` place. `{ project, head, sentence?, markers?, audit?, ci?,
 * line?, where? }` (`sentence` for a directory that is no project). A directory holding a dna
 * project of its own (`.dna/` or `ds-lint.config.json` in it: a package of a monorepo) is not
 * helped by "run dna from the top": git runs the pre-commit hook in the top directory, where
 * `dna check` checks the top, not this project. #416: `dna check` run there in its default mode
 * checks the lines changed in the package (git's names are read from the top), so the line that
 * runs it there from the top's hook is given (`line`, `subdirHookLine`), and for CI the diff run
 * (`ci`) and the full scan (`audit`), `--config` carried. #418: `dna hook install` there writes
 * that line in a block of the package's own (`packageBlockTarget`).
 */
export function subdirAdvice(place, configPath) {
  const { here, top } = place
  const head = `${here} is inside the git repository at ${top}, not at its top`
  const markers = ['.dna/', 'ds-lint.config.json'].filter((m) => fs.existsSync(path.join(here, m)))
  if (!markers.length) return { project: false, head, sentence: `${head} — run dna from ${top}` }
  return {
    project: true,
    head,
    markers: markers.join(' and '),
    audit: `dna check --audit${configFlagOf(configPath)}`,
    ci: `dna check --base=<base ref>${configFlagOf(configPath)}`,
    line: subdirHookLine(place, configPath),
    where: `the pre-commit file git runs in ${top} (the path that git rev-parse --git-path hooks/pre-commit prints there)`,
  }
}

// Can a file exist under `dir`? No when the nearest part of it that exists is not a
// directory (`/dev/null`, a regular file).
function canHoldFiles(dir) {
  for (let p = dir; ; p = path.dirname(p)) {
    try { return fs.statSync(p).isDirectory() } catch (e) { if (e.code === 'ENOTDIR') return false; if (e.code !== 'ENOENT') return true }
    if (path.dirname(p) === p) return true
  }
}

const isInside = (dir, p) => {
  const rel = path.relative(dir, p)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

/** How a path is shown: relative to the project root when inside it, absolute otherwise.
 *  `native` keeps the platform separator (what `dna hook install` has always printed);
 *  without it the separator is `/` (what `dna doctor` has always printed). */
export function shownPath(target, p, { native = false } = {}) {
  // #418: `showFrom` — run from a package, the top's files are named from the package (absolute)
  const from = target.showFrom ?? target.realRoot
  if (p === from) return '.'
  // a path that cannot be followed keeps its `..` (#387): made relative, it would name another file
  if (hasDotDot(p)) return p
  if (!isInside(from, p)) return p
  const rel = path.relative(from, p)
  return native ? rel : rel.split(path.sep).join('/')
}

/** The pre-commit file of a `hooks-path` target as messages name it: with the file it
 *  really is when that differs (a symlink, a linked directory). */
export function shownFile(t) {
  const shown = shownPath(t, t.file)
  return t.linkTo ? `${shown} (a link to ${shownPath(t, t.linkTo)})` : shown
}

const readText = (p) => { try { return readRegularText(p) } catch { return null } }

// generic-ok: the one hook-manager layout recognized by name below is husky v9's (its stubs and `h` runner, read from the published package).
// A directory of GENERATED stubs: each stub (`pre-commit` here) sources a runner `h`
// beside it, and `h` runs the hook of the same name one directory up with `sh -e`
// (`$(dirname "$(dirname "$0")")/$n`, or `${0%/*/*}/$h` in older releases), exiting 0
// when that file does not exist. The stubs are rewritten whenever the manager reinstalls,
// so the file a human edits, and the one dna's line belongs in, is the one up a level.
// Both stub spellings shipped: `. "${0%/*}/h"` and `. "$(dirname "$0")/h"`.
const STUB_SOURCES_RUNNER = /^\.\s+"(\$\{0%\/\*\}|\$\(dirname (-- )?"\$0"\))\/h"$/
const RUNNER_RUNS_PARENT = /\$\(dirname (-- )?"\$\(dirname (-- )?"\$0"\)"\)\/|\$\{0%\/\*\/\*\}\//
// #387 round 3: the runner takes `dirname` of the path git ran the stub by (`gitFile`, as git
// prints it) as TEXT, twice, and only then does the system follow it: so does this. With no
// link and no `..` in it, that is the real hooks directory's parent, as before.
function delegatedPreCommit(hooksDir, gitFile) {
  const stub = readText(path.join(hooksDir, 'pre-commit'))
  const runner = readText(path.join(hooksDir, 'h'))
  if (stub == null || runner == null) return null
  const body = stub.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
  if (body.length !== 1 || !STUB_SOURCES_RUNNER.test(body[0]) || !RUNNER_RUNS_PARENT.test(runner)) return null
  return joinName(realpathLoose(path.dirname(path.dirname(gitFile))), 'pre-commit')
}

/**
 * Where git runs this project's pre-commit hook from (#348) — asked of git, never assumed:
 * `git rev-parse --git-path hooks/pre-commit` names the file git runs, honouring
 * `core.hooksPath` (whose empty value is `/pre-commit`, not a directory joined with
 * `pre-commit`), and in a linked worktree (where `.git` is a FILE) names the shared hooks
 * directory of the main checkout.
 *
 *  - `{ status: 'not-git' }` — no `.git` at the root, and git says no repository holds it
 *    (today's "not a git repository").
 *  - `{ status: 'subdir', here, top }` — #401: the root is below the top of a repository
 *    (`repoPlace`); nothing is hooked from there.
 *  - `{ status: 'git-error', message }` — git could not be asked; nothing is guessed.
 *  - `{ status: 'ok', mode: 'git-dir', file, realFile, linkTo, outside, ... }` — git runs hooks
 *    from its own `hooks` directory: dna owns `file` when it carries HOOK_MARKER, exactly as
 *    before #348. When `file` is a symlink (#387), `linkTo` is where a write lands (`realFile`,
 *    the end of the whole chain of links), `outside` says whether that is outside the project
 *    root and the git directory, `linkLoop` that the chain is longer than 32 links; all are
 *    null/false for a regular file. `hooksDirOutside`: `.git/hooks` is itself a link to a
 *    directory outside the project. `linked`: a linked worktree.
 *  - `{ status: 'ok', mode: 'no-hooks', hooksPathValue, ... }` — `core.hooksPath` is empty,
 *    or names a place no file can be under (`/dev/null`, a regular file): git runs no hook.
 *  - `{ status: 'ok', mode: 'hooks-path', file, realFile, linkTo, hooksDir, delegated,
 *    outside, leftover, ... }` — `core.hooksPath` points elsewhere. `file` is the pre-commit
 *    file git runs (or, for a directory of generated stubs, the file the stub runs:
 *    `delegated`); `realFile` is where a write to it lands (`linkTo` when that differs: a
 *    symlink); `linkLoop` (#503) that the chain is longer than 32 links, as in `git-dir`;
 *    `outside` when that is outside the project root; `leftover` is a dna hook in
 *    git's own `hooks` directory, which git does not run.
 */
export function hookTarget(root) {
  const place = repoPlace(root) // #401: `not-git`, `subdir`, `git-error` are returned as they are
  if (place.status !== 'top') return place
  const r = gitTry(['rev-parse', '--git-path', 'hooks/pre-commit', '--git-common-dir', '--git-dir'], root, { keepHooksPath: true }) // #613: asks where the hooks live
  const [fileOut, commonOut, dirOut] = r.ok ? r.out.split('\n') : []
  if (!r.ok || !fileOut || !commonOut || !dirOut) return { status: 'git-error', message: r.ok ? 'git named no hooks directory' : r.message }
  // #387 round 3 — every path git prints is read the way git itself uses it, through the
  // system (`walkPath`), never normalized as text first: `core.hooksPath` = `lnk/../hk` makes
  // git print `lnk/../hk/pre-commit`, and git runs the file under the directory `lnk` points
  // to's parent. A relative one is relative to the directory git ran in: the root.
  const realRoot = realRootOf(root)
  const fromRoot = (p) => (path.isAbsolute(p) ? p : `${realRoot}${path.sep}${p}`)
  // #653 review — where the hooks land, judged once for install, --force, doctor and a package's
  // block: a `.git` file, a `.git` link or a `commondir` can name another repository's git directory
  const foreign = foreignHookPlace(realRoot, fromRoot(dirOut), fromRoot(commonOut))
  if (foreign) return { status: 'foreign-git', message: foreign }
  const gitFile = fromRoot(fileOut)
  const hooksWalk = walkPath(path.dirname(gitFile))
  const hooksDir = hooksWalk.path
  const gitDir = realpathLoose(fromRoot(commonOut))
  const gitHooksDir = realpathLoose(path.join(gitDir, 'hooks'))
  const base = { status: 'ok', realRoot, hooksDir, gitHooksDir }
  if (hooksDir === gitHooksDir) {
    // #387: only when the pre-commit file ITSELF is a symlink does a write land elsewhere.
    // The hooks directory of a linked worktree is the main checkout's (outside this root, and
    // not a link), and the git directory itself is never "outside": it is not the project's files.
    const file = path.join(hooksDir, 'pre-commit')
    const lstatOf = (p) => { try { return fs.lstatSync(p) } catch { return null } }
    const isLink = !!lstatOf(file)?.isSymbolicLink()
    const followed = isLink ? walkPath(file) : null
    const realFile = followed ? followed.path : file
    const hooksLinkPath = path.join(gitDir, 'hooks')
    // `.git/hooks` itself a symlink to a directory outside the project: git runs the hooks of
    // every repository that uses that directory, so it is judged like an outside `core.hooksPath`
    const hooksDirOutside = !!lstatOf(hooksLinkPath)?.isSymbolicLink() && !isInside(realRoot, hooksDir) && !isInside(gitDir, hooksDir)
    return {
      ...base, mode: 'git-dir', file, realFile, gitDir, hooksLinkPath, hooksDirOutside,
      scope: checkoutScope(realRoot, gitDir, realpathLoose(fromRoot(dirOut))),
      // #523 — `.git/hooks` itself a chain over the cap is a loop too: the file below it is not reachable by dna's count
      linkTo: isLink || hooksWalk.tooDeep ? realFile : null, linkLoop: !!followed?.tooDeep || hooksWalk.tooDeep, stuck: followed?.stuck ?? null,
      outside: isLink && !isInside(realRoot, realFile) && !isInside(gitDir, realFile),
    }
  }
  const leftoverPath = path.join(gitHooksDir, 'pre-commit')
  const v = gitTry(['config', '--get', 'core.hooksPath'], realRoot, { keepHooksPath: true }) // #613: reads the setting itself
  const common = { ...base, hooksPathValue: v.ok ? v.out.replace(/\r?\n$/, '') : null, leftover: readText(leftoverPath)?.includes(HOOK_MARKER) ? leftoverPath : null }
  if (common.hooksPathValue === '' || !canHoldFiles(hooksDir)) return { ...common, mode: 'no-hooks' }
  const delegatedTo = hooksWalk.stuck || hooksWalk.tooDeep ? null : delegatedPreCommit(hooksDir, gitFile) // #523: nothing is read below a chain over the cap
  // the file git runs: the pre-commit name in the REAL hooks directory (what `lnk/../hk/
  // pre-commit` reaches; joined as text only when that directory exists, so a `..` left in a
  // path that cannot be followed stays and is refused); when nothing in git's path is a `..`,
  // the path as git names it (a linked directory then shows as "a link to" the real file, as
  // before)
  const file = delegatedTo ?? (hasDotDot(gitFile) ? joinName(hooksDir, 'pre-commit') : path.resolve(gitFile))
  const walked = walkPath(file)
  const realFile = walked.path
  // #503 — `linkLoop`: the chain is longer than dna's own cap (MAX_LINK_HOPS). Before this the
  // cap was not applied here and the refusal came from the system's ELOOP alone: macOS stops at
  // 32 links, Linux follows 40, so 33 to 40 links were written through on Linux only. #523: the
  // DIRECTORY part counts too — with a `..` in core.hooksPath the file is joined to the directory
  // the walk stopped at (`hooksWalk`), and the rest of its chain was left to the system
  return { ...common, mode: 'hooks-path', file, realFile, linkTo: realFile !== file ? realFile : null, linkLoop: walked.tooDeep || hooksWalk.tooDeep, delegated: !!delegatedTo, stuck: walked.stuck, outside: !isInside(realRoot, realFile) }
}

/**
 * #653 review — why the git directory git uses for the checkout at `realRoot` is not this
 * checkout's own (a sentence), or null. Judged on real paths (links resolved by the system, case as
 * on disk), never on how a `.git` file, a `.git` link or a `commondir` file spells them:
 *   - the git directory (`git rev-parse --git-dir`) and the common directory (`--git-common-dir`,
 *     where the hooks live) both inside the checkout: its own;
 *   - otherwise only what git itself makes:
 *     (a) a linked worktree: the git directory is exactly `<common>/worktrees/<name>` and its
 *         `gitdir` file leads back to this checkout's `.git`;
 *     (b) a submodule: the git directory is the common directory, and its own config's
 *         `core.worktree` is this checkout.
 * A `.git` link, a `.git` file naming another repository (`gitdir: ../dotfiles/.git`), a `.git`
 * directory or git directory inside the checkout whose `commondir` leads out, and a git directory
 * shipped beside the checkout with a forged back-pointer (it is not under the other repository's
 * `worktrees/`) are refused: dna would write another repository's hooks.
 */
const realOf = (p) => { try { return fs.realpathSync.native(p) } catch { return realpathLoose(p) } }
function foreignHookPlace(realRoot, gitDirGiven, commonGiven) {
  const root = realOf(realRoot)
  const gitDir = realOf(gitDirGiven)
  const common = realOf(commonGiven)
  if (isInside(root, gitDir) && isInside(root, common)) return null
  // (a) a linked worktree
  if (path.dirname(gitDir) === path.join(common, 'worktrees')) {
    const back = readText(path.join(gitDir, 'gitdir'))
    if (back != null && back.trim() && realOf(path.resolve(gitDir, back.trim())) === realOf(path.join(realRoot, '.git'))) return null
  }
  // (b) a submodule
  if (gitDir === common) {
    const wt = gitTry(['config', '--file', path.join(gitDir, 'config'), '--get', 'core.worktree'], realRoot)
    const worktree = wt.ok ? wt.out.replace(/\r?\n$/, '') : ''
    if (worktree && realOf(path.resolve(gitDir, worktree)) === root) return null
  }
  return `git keeps this checkout's hooks in ${escapeName(path.join(common, 'hooks'))}, outside it, and git did not make that this checkout's: it is no linked worktree of it (its git directory ${escapeName(gitDir)} is not under ${escapeName(path.join(common, 'worktrees'))} with a gitdir file leading back here) and no submodule of it (no core.worktree naming this directory) — a .git file, a .git link or a commondir names another repository; dna does not install a hook in another repository, --force or not; nothing written`
}

// What "outside" is outside of, for the messages (#387): a linked worktree (its git directory
// differs from the common one), a submodule (`.git` is a file there too, but it is no
// worktree: git names a superproject), or the project.
function checkoutScope(realRoot, commonDir, gitDir) {
  if (gitDir !== commonDir) return 'this worktree'
  let dotGit = null
  try { dotGit = fs.lstatSync(path.join(realRoot, '.git')) } catch { /* absent */ }
  if (dotGit?.isFile()) {
    const s = gitTry(['rev-parse', '--show-superproject-working-tree'], realRoot)
    if (s.ok && s.out.trim()) return 'this submodule'
  }
  return 'this project'
}

// The shells whose syntax dna's line is written in. A shebang naming anything else (node,
// python, …) makes dna's line text that program cannot run; no shebang at all, git runs the
// file with `sh`.
const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh', 'ash'])
function shebangOf(text) {
  const first = text.split('\n')[0]
  if (!first.startsWith('#!')) return null
  const line = first.replace(/\r$/, '')
  const words = line.slice(2).trim().split(/\s+/)
  let interpreter = path.posix.basename(words[0] ?? '')
  if (interpreter === 'env') interpreter = path.posix.basename(words.slice(1).find((w) => !w.startsWith('-') && !/^\w+=/.test(w)) ?? '')
  return { line, cr: first.endsWith('\r'), interpreter: interpreter || '(none)', shell: SHELLS.has(interpreter) }
}

// A column-0 `exit`, or an `exec` that runs a command, may end the script before a later
// line (a heuristic: an `exit` inside `if … fi` written in column 0 counts, an indented one in
// a function is missed). `exec` with only redirections (`exec 1>&2`, `exec < /dev/tty` — the
// first is in git's own pre-commit.sample) does not end it.
const REDIRECTION = /^\s*\d*(?:>>|>&|<&|<>|>\||>|<)\s*[^\s;]+/
function mayEndScript(line) {
  const m = /^(exit|exec)(?=\s|;|$)(.*)$/.exec(line)
  if (!m) return false
  if (m[1] === 'exit') return true
  let rest = m[2]
  for (let r = REDIRECTION.exec(rest); r; r = REDIRECTION.exec(rest)) rest = rest.slice(r[0].length)
  rest = rest.trim()
  return !(rest === '' || rest.startsWith('#') || rest.startsWith(';'))
}

// Does git ignore the file a write to `target` would land in (`realFile`, inside the project)?
// `{ ignored }`, or `{ message }` when git could not say. check-ignore: 0 = ignored, 1 = not
// ignored (a tracked file is never ignored).
function askIgnored(target) {
  const rel = path.relative(target.realRoot, target.realFile).split(path.sep).join('/')
  // #429 — check-ignore refuses every GIT_*_PATHSPECS variable ("pathspec magic not supported by
  // this command"), so it runs without them: the same answer as without the variables
  const ig = gitTry(['check-ignore', '-q', '--', rel], target.realRoot, { magicPathspecs: true, cleanPathspecEnv: true })
  if (!ig.ok && ig.status !== 1) return { message: ig.message }
  return { ignored: ig.ok }
}

/**
 * What the pre-commit file of a `hooks-path` target holds (#348). Never throws.
 *  - `problem`: `{ kind: 'unreadable', error }` (not a file, a permission error), `{ kind:
 *    'ignore-unknown', message }` (git could not say whether it ignores the file), `{ kind:
 *    'malformed', begins, ends }` (dna's block lines unpaired), `{ kind: 'unresolved', stuck }`
 *    (#387: the path cannot be followed to a file, `walkPath`). Nothing else is read after.
 *  - `ignored` — git ignores the file (generated, or personal: `.git/info/exclude`). Asked of
 *    the file a write would land in (`realFile`), never through a symlink.
 *  - `exists`, `dirExists`, `text`; `block: { start, end, current, configPath }` (0-based
 *    line indexes of dna's block); `line: { index, configPath, guarded }` (dna's line written
 *    without the block, by hand); `copied: { index, configPath }` (dna's whole hook body
 *    pasted in: its marker and its check line). `present` is any of the three. Lines are
 *    compared without a trailing CR.
 *  - `shebang: { line, cr, interpreter, shell }` of a file git runs itself (null: no shebang,
 *    git runs it with sh; not read for a stub's file, which the runner runs with `sh -e`).
 *  - `stopsBefore: { line, text }` — a column-0 line before dna's that may end the script.
 *  - `notExecutable` — git runs this file itself and it lacks the execute bit, so git
 *    skips it (never reported on Windows, which has none).
 */
export function inspectPreCommit(target, spec = null) {
  const { file } = target
  const out = { exists: false, dirExists: false, ignored: false, text: null, block: null, line: null, copied: null, body: null, blocks: [], present: false, shebang: null, stopsBefore: null, notExecutable: false, problem: null }
  // #387 round 3 — the path (a link in it, or core.hooksPath) cannot be followed to a file
  if (target.stuck) return { ...out, problem: { kind: 'unresolved', stuck: target.stuck } }
  // #503 — under core.hooksPath, a chain longer than dna's cap is the ELOOP macOS gives at that
  // length, on every system: never left to the system's own limit (Linux follows 40 links).
  // #523: `git-dir` too — doctor and the installed-hook check read the file from here
  if (target.linkLoop) return { ...out, problem: { kind: 'unreadable', error: 'ELOOP' } }
  let st = null
  try { st = fs.statSync(file) } catch (e) { if (e.code !== 'ENOENT') return { ...out, problem: { kind: 'unreadable', error: e.code ?? e.message } } }
  if (st && !st.isFile()) return { ...out, problem: { kind: 'unreadable', error: 'not a file' } }
  try { out.dirExists = fs.statSync(path.dirname(file)).isDirectory() } catch { /* absent */ }
  // #418: git's own hooks directory (`git-dir`) is in the git directory, which git never tracks
  // nor ignores: nothing to ask (in a linked worktree it is not even in this work tree), nor when
  // it is a link to a directory outside the project (`hooksDirOutside`, refused by `linkRefusal`)
  if (!target.outside && !(target.mode === 'git-dir' && (isInside(target.gitDir, target.realFile) || target.hooksDirOutside))) {
    const ig = askIgnored(target)
    if (ig.message !== undefined) return { ...out, exists: !!st, problem: { kind: 'ignore-unknown', message: ig.message } }
    out.ignored = ig.ignored
  }
  if (!st) return out
  out.exists = true
  try { out.text = readRegularText(file) } catch (e) { return { ...out, problem: { kind: 'unreadable', error: e.code ?? e.message } } }
  if (!target.delegated) {
    out.shebang = shebangOf(out.text)
    if (process.platform !== 'win32') { try { fs.accessSync(file, fs.constants.X_OK) } catch { out.notExecutable = true } }
  }
  const lines = linesOf(out.text)
  if (spec) return inspectLabelled(out, lines, spec)
  const begins = [], ends = []
  lines.forEach((l, i) => { if (l.startsWith(BLOCK_BEGIN)) begins.push(i); if (l === BLOCK_END) ends.push(i) })
  if (begins.length || ends.length) {
    if (begins.length !== 1 || ends.length !== 1 || ends[0] < begins[0]) return { ...out, problem: { kind: 'malformed', begins: begins.map((i) => i + 1), ends: ends.map((i) => i + 1) } }
    const [start, end] = [begins[0], ends[0]]
    const configPath = parseHookConfigPath(lines.slice(start + 1, end).join('\n'))
    out.block = { start, end, configPath, current: currentLines(hookLine, configPath).some((l) => `${lines.slice(start, end + 1).join('\n')}\n` === hookBlock(configPath, { line: l })) }
  }
  const inBlock = (i) => out.block && i >= out.block.start && i <= out.block.end
  const lineIndex = lines.findIndex((l, i) => !inBlock(i) && isDnaLine(l))
  if (lineIndex >= 0) out.line = { index: lineIndex, ...dnaLineOf(lines[lineIndex]) }
  if (out.text.includes(HOOK_MARKER)) {
    const copiedIndex = lines.findIndex((l, i) => !inBlock(i) && copiedCheckOf(l))
    if (copiedIndex >= 0) out.copied = { index: copiedIndex, ...copiedCheckOf(lines[copiedIndex]) }
  }
  out.present = !!(out.block || out.line || out.copied)
  if (out.present) {
    const at = out.block?.start ?? out.line?.index ?? out.copied.index
    const stop = lines.slice(0, at).findIndex(mayEndScript)
    if (stop >= 0) out.stopsBefore = { line: stop + 1, text: lines[stop] }
  }
  return out
}

/**
 * #418 — `inspectPreCommit` for a block marked with a directory (`spec.label`; `spec.lineFor(cp)`
 * the line it holds, `spec.lineOf(line)` that line written by hand). `block` is that directory's
 * block, `blocks` every marked block in the file, `line` that directory's line written outside
 * every block. `topBody` is dna's whole-file hook at the start of the file: lines 0..its check
 * line, carrying HOOK_MARKER (`current` when the file without its marked blocks is exactly
 * `hookContent`) — a package's write turns it into the top's block (`installBlock`). With
 * `spec.body` (the top's own check in git's hooks directory), `body` is that same body, read as
 * the top's check. `problem: { kind: 'malformed', labelled: true, begins, ends, twice? }` —
 * marker lines that do not pair up (`{ line, label }`), or two blocks for this directory
 * (`twice`: their first lines); `blocks` still holds the blocks that do pair up.
 */
function inspectLabelled(out, lines, spec) {
  const { blocks, unpaired } = labelledBlocks(lines)
  out.blocks = blocks
  if (unpaired) return { ...out, problem: { kind: 'malformed', labelled: true, ...unpaired } }
  const own = blocks.filter((b) => b.label === spec.label)
  if (own.length > 1) return { ...out, problem: { kind: 'malformed', labelled: true, begins: [], ends: [], twice: own.map((b) => b.start + 1) } }
  const inBlock = (i) => blocks.some((b) => i >= b.start && i <= b.end)
  if (own.length) {
    // #418 — one ownership rule for every labelled block: dna rewrites a block only when what is
    // between its marker lines is EXACTLY something dna writes (`spec.dnaInterior`: the line, in any
    // form dna has printed, or dna's whole hook body). Anything else is the user's: never rewritten,
    // --force or not. `user.check` is a dna check line found in it (`spec.checkIn`): its 0-based
    // line, its --config, `current` (in the form dna writes now) and `want(cp)`, the exact line to
    // make it; null when there is none dna recognises.
    const { start, end } = own[0]
    const interior = lines.slice(start + 1, end)
    const mine = spec.dnaInterior(interior)
    if (mine) {
      const full = currentLines(spec.lineFor, mine.configPath).some((l) => `${lines.slice(start, end + 1).join('\n')}\n` === hookBlock(mine.configPath, { label: spec.label, line: l }))
      out.block = { start, end, configPath: mine.configPath, current: full || mine.equivalent === true }
    } else {
      const c = spec.checkIn(interior)
      out.block = { start, end, configPath: c?.configPath, current: false, user: { check: c ? { ...c, line: start + 1 + c.index } : null } }
    }
  }
  const lineIndex = lines.findIndex((l, i) => !inBlock(i) && spec.lineOf(l))
  if (lineIndex >= 0) out.line = { index: lineIndex, ...spec.lineOf(lines[lineIndex]) }
  const firstBlock = blocks.length ? Math.min(...blocks.map((b) => b.start)) : lines.length
  const check = lines.findIndex((l, i) => i < firstBlock && copiedCheckOf(l))
  if (check >= 0 && lines.slice(0, check).some((l) => l.includes(HOOK_MARKER))) {
    const { configPath } = copiedCheckOf(lines[check])
    out.topBody = { start: 0, end: check, configPath, current: isCurrentContent(lines.filter((_, i) => !inBlock(i)).join('\n'), configPath) }
    if (spec.body) out.body = out.topBody
  }
  out.present = !!(out.block || out.line || out.body)
  if (out.present) {
    const at = out.block?.start ?? out.line?.index ?? out.body.end
    const stop = lines.slice(0, at).findIndex(mayEndScript)
    if (stop >= 0) out.stopsBefore = { line: stop + 1, text: lines[stop] }
  }
  return out
}

/** The `--config` dna's line in the file carries (block, line or copied body, in that order). */
export const presentConfigPath = (s) => (s.block ? s.block.configPath : s.line ? s.line.configPath : s.copied ? s.copied.configPath : s.body?.configPath)

// Does this project already have a dna pre-commit hook where git runs it? Used by
// `dna start`'s closing hint (#161) so it only suggests `dna hook install` when there's
// genuinely nothing dna-managed there yet. #348: "there" is the directory git names —
// `core.hooksPath` honoured, a linked worktree's shared hooks directory found.
export function hasDnaPreCommitHook(root) {
  const t = hookTarget(root)
  if (t.status !== 'ok' || t.mode === 'no-hooks') return false
  if (t.mode === 'git-dir') {
    if (t.linkLoop) return false // #523: a chain over the cap is not read
    const text = readText(t.file)
    // #418: or the top's own marked block, beside the packages' blocks
    return (text?.includes(HOOK_MARKER) || labelledBlocks(linesOf(text ?? '')).blocks.some((b) => b.label === TOP_LABEL)) ?? false
  }
  return inspectPreCommit(t).present
}

/**
 * #499 — the version a project pins `@calibrate-ds/dna` to in its own package.json (dependencies,
 * then devDependencies), or null. Cheap, one file read; never throws.
 */
function pinnedDnaSpec(root) {
  try {
    const pkg = JSON.parse(packageJsonText(root))
    for (const k of ['dependencies', 'devDependencies']) {
      const v = pkg?.[k]?.['@calibrate-ds/dna']
      if (typeof v === 'string') return v.trim()
    }
  } catch { /* no package.json, or not one: nothing is pinned */ }
  return null
}
const triple = (v) => { const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v); return m ? [+m[1], +m[2], +m[3]] : null }
const atLeast = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return true }
/**
 * Does `running` satisfy the pin `spec`? true / false, or null when it cannot be told cheaply (a
 * tag, a range, `workspace:`, `file:`, a URL): only an exact version, `^x.y.z` and `~x.y.z` are read.
 */
export function satisfiesPin(spec, running) {
  const r = triple(running)
  const m = /^([\^~=v]?)\s*(\d+\.\d+\.\d+)(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.exec(spec)
  if (!r || !m) return null
  const b = triple(m[2])
  if (m[1] === '^') return atLeast(r, b) && (b[0] > 0 ? r[0] === b[0] : r[0] === 0 && r[1] === b[1] && (b[1] > 0 || r[2] === b[2]))
  if (m[1] === '~') return atLeast(r, b) && r[0] === b[0] && r[1] === b[1]
  return r[0] === b[0] && r[1] === b[1] && r[2] === b[2] && !/-/.test(running)
}
/**
 * #499 — the one warning line a hook run prints when package.json pins `@calibrate-ds/dna` to a
 * version the running dna is not. Never blocks and never changes an exit code; null when nothing is
 * pinned, the pin is not an exact version or a ^ / ~ range, or it is met.
 */
export function hookVersionNotice(root, running = RUNNING_VERSION) {
  const spec = pinnedDnaSpec(root)
  if (spec === null || satisfiesPin(spec, running) !== false) return null
  return `⚠ dna ${running} is running, but package.json pins @calibrate-ds/dna ${spec} — run npm install so the hook checks with the version the project pins (the commit is not blocked)`
}
const RUNNING_VERSION = (() => { try { return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version } catch { return '' } })()

// #686 — what the hook runs (dna's check, never npx): core/invocation.mjs leaves this text as it is
const runsNote = (configPath) => `runs \`dna check --only=lint,cn${configPath ? ` --config=${configPath}` : ''}\` with similar (${SIMILAR_ENV}=1) — render/manifest belong in CI, not every commit`
const SESSION_HABIT = '  Session-start habit: `dna inventory` — check what exists before building anything new.'
// #499 — what the hook just written does when dna is not installed, said at every write
const missingNote = () => (strictNow()
  ? `  --strict: when dna is not installed, a commit is blocked (\`${MISSING_BLOCKED}\`).`
  : `  When dna is not installed, a commit goes through with \`${MISSING_NOTICE}\`; \`dna hook install --strict\` blocks it instead.`)

/**
 * `dna hook install` (#121, #161, #215, #348). Returns the exit code; prints through
 * `log` (stdout) and `error` (stderr).
 *
 * #401: below the top of a repository nothing is written (exit 1): the top is named, and for a
 * dna project of its own there (a monorepo package) why no hook checks it, and what does: the
 * line to add to the top's pre-commit file (#416), and the CI commands.
 *
 * Git's own hooks directory (no `core.hooksPath`): writes `pre-commit` there, refusing a
 * file dna did not write unless `--force` — as before #348, except that a byte-identical
 * re-install is reported `already up to date` and not rewritten (ADR-0002). #387: when that
 * file is a symlink, the rule below applies too — never written through to a file outside the
 * project or one git ignores (`linkRefusal`), `--force` or not.
 *
 * `core.hooksPath` set: the pre-commit file there is not dna's. Without `--force` nothing
 * is written: the directory git runs hooks from, why a `.git/hooks` hook would not run,
 * and the exact line to add are printed, exit 1. With `--force` dna's line is appended as
 * a marked block (the file is created, executable, when absent); what was there is never
 * changed, so deleting the block gives back the original byte for byte. A block already
 * there is replaced in place, never added twice. Never written, `--force` or not: a file
 * outside the project (through a symlink too), one git ignores, one run by a program that
 * is not a shell, one with unpaired block lines — and nothing when git runs no hooks.
 */
export function runHookInstall(opts = {}) {
  // #499 — `strict`: the lines and bodies written (and compared against) block a commit when dna is not installed
  return withHookStrictness(opts.strict, () => installHook(opts))
}
function installHook({ root = process.cwd(), force = false, configPath, log = console.log, error = console.error, ask = null } = {}) {
  const t = hookTarget(root)
  if (t.status === 'not-git') { error('✗ not a git repository — nothing to hook'); return 1 }
  // #401 — below the top of a repository: nothing written from a subdirectory that is no project;
  // #418 — a dna project of its own there (a monorepo package) gets its own marked block
  if (t.status === 'subdir') {
    const a = subdirAdvice(t, configPath)
    if (!a.project) { error(`✗ ${a.sentence}`); return 1 }
    return installPackageBlock(t, a, { force, configPath, log, error, ask })
  }
  if (t.status === 'foreign-git') { error(`✗ ${t.message}.`); return 1 } // #653 review
  if (t.status === 'git-error') {
    error(`✗ could not ask git where it runs hooks from — nothing written: ${t.message}`)
    error('  Fix what git reports above, then run `dna hook install` again.')
    return 1
  }
  if (t.mode === 'no-hooks') {
    error(`✗ ${noHooksSentence(t)} — nothing written.`)
    error(`  ${NO_HOOKS_FIX}, then run \`dna hook install\` again.`)
    if (t.leftover) error(`  ${leftoverSentence(t)}`)
    return 1
  }
  const code = t.mode !== 'git-dir' ? installBlock(t, { force, configPath, log, error })
    // #418 — packages' blocks in the file: the top's check is a block of its own (`.`), the file
    // is never replaced whole. #461 — a package's line pasted by hand counts as such a block: replacing
    // the file whole would drop that package's check. With neither, the file is dna's whole, as before
    : !hasPackageChecks(readRegular(t.file)) ? installOwnFile(t, { force, configPath, log, error })
      : installBlock(t, { force, configPath, log, error, spec: { ...topSpec(t), refusal: linkRefusal(t, { native: true, configPath }) } })
  // #662 — a merge git commits itself (`git merge`, no conflict) runs pre-merge-commit, never
  // pre-commit: without it the merge commit was not checked. Next to the pre-commit file git runs,
  // dna's pre-merge-commit runs that same file — only once pre-commit holds dna's check, and never
  // through a link out of the project or into a hooks directory outside it
  if (code === 0 && !t.outside && !t.hooksDirOutside && !t.linkLoop && !linkRefusal(t, { native: true, configPath })) installMergeHook(t, { log, error })
  if (code === 0) { const note = similarSupportNote(root); if (note) log(note) }
  return code
}

// #662 — does the dna the hook will run (the local install first, then `dna` on PATH, as the hook
// resolves it) have the similar step? Read, never run: its package's `bin/dna.mjs` names SIMILAR_ENV
// when it does. A dna without it still checks every commit with lint and cn (it ignores the
// variable), so this is one line, never a refusal; a dna dna cannot read (a wrapper script) says nothing.
function similarSupportNote(root) {
  const local = path.join(root, 'node_modules', '.bin', 'dna')
  let bin = fs.existsSync(local) ? local : null
  let shown = './node_modules/.bin/dna'
  if (!bin) {
    for (const d of String(process.env.PATH ?? '').split(path.delimiter)) {
      if (!d) continue
      const c = path.join(d, 'dna')
      try { fs.accessSync(c, fs.constants.X_OK); if (fs.statSync(c).isFile()) { bin = c; shown = `dna on PATH (${escapeName(c)})`; break } } catch {}
    }
  }
  if (!bin) return null
  let dir
  try { dir = path.dirname(fs.realpathSync(bin)) } catch { return null }
  for (let i = 0; i < 4; i++, dir = path.dirname(dir)) {
    let pkg = null
    try { pkg = JSON.parse(readRegularText(path.join(dir, 'package.json'))) } catch {}
    if (pkg?.name !== '@calibrate-ds/dna') continue
    let main = null
    try { main = readRegularText(path.join(dir, 'bin', 'dna.mjs')) } catch { return null }
    if (main.includes(SIMILAR_ENV)) return null
    return `  ℹ the dna this hook runs (${shown}, ${escapeName(String(pkg.version ?? 'unknown version'))}) has no similar step: commits are checked by lint and cn until it is upgraded (the hook asks for similar with ${SIMILAR_ENV}=1, which it ignores — no commit fails for it)`
  }
  return null
}

// #662 — dna's pre-merge-commit hook: run the pre-commit hook beside it (git passes none of its
// arguments to pre-merge-commit, so nothing is forwarded). A conflicted merge is concluded with
// `git commit`, which runs pre-commit itself.
export const MERGE_HOOK_MARKER = '# installed by `dna hook install` (pre-merge-commit)'
export const MERGE_HOOK_CONTENT = `#!/bin/sh
${MERGE_HOOK_MARKER}
# git runs this hook, not pre-commit, for a merge it commits itself: run pre-commit's check on it too.
hook="$(dirname "$0")/pre-commit"
if [ -x "$hook" ]; then exec "$hook"; fi
`
export const MERGE_HOOK_LINE = '"$(dirname "$0")/pre-commit" || exit 1'
function installMergeHook(t, { log, error }) {
  const file = path.join(t.hooksDir, 'pre-merge-commit')
  const shown = shownPath(t, file, { native: true })
  let st = null
  try { st = fs.lstatSync(file) } catch {}
  const advise = (why) => {
    error(`  ⚠ ${shown} ${why}: a merge git commits itself runs that file, not pre-commit, so dna does not check merge commits.`)
    error(`    Add this line to it to run the same check: ${MERGE_HOOK_LINE}`)
    return 0
  }
  // a directory of generated stubs (husky's `_`): its pre-merge-commit stub runs the file of that
  // name beside the pre-commit file git's stub runs — that file is the team's to add
  if (t.delegated) {
    const own = shownPath(t, path.join(path.dirname(t.file), 'pre-merge-commit'), { native: true })
    error(`  ⚠ git runs the stubs in ${shownPath(t, t.hooksDir, { native: true })}, which run the files beside ${shownPath(t, t.file, { native: true })}: a merge git commits itself runs ${own} (if it exists), not pre-commit, so dna does not check merge commits.`)
    error(`    Create ${own} with this line to run the same check: ${MERGE_HOOK_LINE}`)
    return 0
  }
  if (st && !st.isFile()) return advise(st.isSymbolicLink() ? 'is a link (dna does not write through it)' : 'is not a file')
  if (st) {
    let text = null
    try { text = readRegularText(file) } catch (e) { return advise(`cannot be read (${e.code ?? e.message})`) }
    if (!text.includes(MERGE_HOOK_MARKER)) return text.includes('pre-commit') ? 0 : advise("already exists and wasn't installed by dna")
    if (text === MERGE_HOOK_CONTENT && isExecutable(file)) return 0
  }
  try { writeFileSafe(null, file, MERGE_HOOK_CONTENT, { chmod: 0o755 }) } catch (e) { return advise(`could not be written (${e.code ?? e.message})`) }
  log(`✓ pre-merge-commit hook ${st ? 'updated' : 'installed'} → ${shown} (runs the pre-commit check on a merge commit too)`)
  return 0
}

/** #418 — what a package does instead of writing to hooks other repositories share. */
export const PACKAGE_OWN_HOOKS = 'Give this repository its own hooks instead: `git config --local core.hooksPath .githooks`, then run `dna hook install --force` here (and at the top, for the top\'s own check).'

// a regular file's text (a link followed), or null: a directory, a missing or unreadable file
const readRegular = (p) => { try { return fs.statSync(p).isFile() ? readRegularText(p) : null } catch { return null } }

/** #387's refusal to write through a link, printed (shared by the whole file and the blocks). */
function refuseLink(t, refusal, { error, sameButNotExecutable = false, block = null }) {
  error(`✗ ${refusal.what} — dna does not write ${refusal.kind === 'hooks-dir' ? 'there' : 'through it'}, --force or not; nothing written.`)
  if (refusal.shared) error(`  ${refusal.shared[0].toUpperCase()}${refusal.shared.slice(1)}.`)
  if (sameButNotExecutable) error(`  ${shownPath(t, t.realFile, { native: true })} already holds dna's hook, but it is not executable, so git skips it: run \`chmod +x\` on it yourself (dna does not change a file it will not write).`)
  // #418 — from a package, a file other repositories run (`shared`): its line there would `cd`
  // into a directory they do not have and fail their commits, so no line is given to add — the
  // top's guarded line neither — only the per-repository alternative
  const shared = !!(block && refusal.shared)
  const lines = shared && refusal.kind === 'hooks-dir' ? [PACKAGE_OWN_HOOKS] : refusal.lines
  lines.forEach((l) => error(`  ${l}`))
  if (shared) {
    error(`  ${block.intro[0]}`)
    if (refusal.kind !== 'hooks-dir') error(`  ${PACKAGE_OWN_HOOKS}`)
    error('  dna gives no line to add to that file: it would run in each of those repositories, where this package\'s directory does not exist, and fail their commits.')
    block.extra.forEach((l) => error(`  ${l}`))
  } else if (block) {
    // the block that checks it, for when the file is one dna can write
    error(`  ${block.intro[0]}`)
    error('  The lines that check it, for the pre-commit file once dna can write it (or to add yourself):')
    block.lines.forEach((l) => error(`    ${l}`))
    block.extra.forEach((l) => error(`  ${l}`))
  }
  return 1
}

// The top's own block (#418), in git's hooks directory beside the packages' blocks: dna's line,
// with dna's whole-file hook body (to which a package's block was appended) read as the top's check
export function topSpec(t) {
  const others = (s) => s.blocks.filter((b) => b.label !== TOP_LABEL).map((b) => b.label)
  // #461 — the packages' checks in the file: their blocks, and their lines pasted by hand
  const holds = (s) => {
    const pasted = pastedPackageLines(s.text).map((p) => `dna's line for ${p.label} (line ${p.index + 1})`)
    const blocks = others(s)
    if (!pasted.length) return `dna's blocks for ${blocks.join(', ') || 'no package'}`
    return [...(blocks.length ? [`dna's blocks for ${blocks.join(', ')}`] : []), ...pasted].join(' and ')
  }
  return {
    label: TOP_LABEL,
    lineFor: hookLine,
    lineOf: dnaLineOf,
    body: true,
    name: TOP_NAME,
    holds,
    intro: (s) => [`${shownPath(t, t.file, { native: true })} holds ${holds(s)}, so dna never replaces it whole: the top's check ${s.body && !s.block ? `is dna's hook body at its start, ${bodyIsExact(s) ? `which becomes a block of its own (${TOP_LABEL}) when dna rewrites it` : 'which dna does not rewrite: lines in it are not dna\'s'}` : `is a block of its own (${TOP_LABEL})`}.`],
    extra: [],
    // what dna itself writes between the (.) markers: its line, or dna's whole-file hook body with
    // only its first two lines (the shebang, HOOK_MARKER's line) left out — the ⚠'s wrap, unedited
    dnaInterior: (interior) => {
      // (any form dna has written: whether it is the current one is the block's `current`, above)
      if (interior.length === 1 && dnaLineOf(interior[0]) && !dnaLineOf(interior[0]).guarded && interior[0] === interior[0].trim()) return { configPath: dnaLineOf(interior[0]).configPath }
      const last = interior.length ? copiedCheckOf(interior[interior.length - 1]) : null
      const body = `${interior.join('\n')}\n`
      if (last && contentTexts(last.configPath).some((c) => c.split('\n').slice(2).join('\n') === body)) return { configPath: last.configPath, equivalent: currentContents(last.configPath).some((c) => c.split('\n').slice(2).join('\n') === body) }
      return null
    },
    // a dna check line among lines of the user's own: dna's line, or dna's hook body's check line
    // with a `DNA=` assignment before it in the block (what that check line runs)
    checkIn: (interior) => {
      for (let i = 0; i < interior.length; i++) {
        const d = dnaLineOf(interior[i])
        if (d && !d.guarded) return { index: i, configPath: d.configPath, current: d.current, want: (cp) => hookLine(cp) }
        const c = copiedCheckOf(interior[i])
        if (c && interior.slice(0, i).some((l) => /^\s*DNA=/.test(l))) return { index: i, configPath: c.configPath, current: !c.legacy, want: (cp) => `${checkEnv(HOOK_STEPS)} "$DNA" check --only=lint,cn${configFlagOf(cp)} || exit 1` }
      }
      return null
    },
    // dna's own: its block, its whole-file body, or a file holding nothing but dna's blocks (and
    // the `#!/bin/sh` dna created it with) — anything else needs --force, and is kept
    owned: (s) => !!(s.block || s.body) || labelledRest(s) === '' || labelledRest(s) === '#!/bin/sh',
  }
}
// what a file holds outside its marked blocks, blank lines and the last newline left out
function labelledRest(s) {
  const lines = linesOf(s.text ?? '')
  return lines.filter((l, i) => l.trim() !== '' && !s.blocks.some((b) => i >= b.start && i <= b.end)).join('\n')
}

/**
 * #418 — every form of a package's line dna has printed, newest first: today's, the one before
 * #687 (no `PATH="…"` of the directories above), and #416's before its review (no `unset GIT_DIR
 * GIT_WORK_TREE`). `{ configPath, current }` for a line in one of them, else null.
 */
function packageFormOf(place, line) {
  const l = line.trim()
  if (!l.startsWith('(cd ')) return null
  const configPath = parseHookConfigPath(l)
  if (currentLines((cp) => subdirHookLine(place, cp), configPath).includes(l)) return { configPath, current: true }
  // every other form dna has printed: the other strictness, the 0.2.30 line, #416's first form, the one before #687
  const label = packageLabel(place)
  const q = shQuote(label)
  const inners = [hookLine(configPath, false), hookLine(configPath, true), hookLine(configPath, false, PREVIOUS_STEPS), hookLine(configPath, true, PREVIOUS_STEPS), legacyHookLine(configPath)]
  const heads = [`(cd ${q} && `, `(cd ${q} && unset GIT_DIR GIT_WORK_TREE && `, `(cd ${q} && unset GIT_DIR GIT_WORK_TREE && ${abovePath(label)} && `]
  if (inners.some((i) => heads.some((h) => l === `${h}${i}) || exit 1`))) return { configPath, current: false }
  return null
}

/**
 * #461 — a package's line (`subdirHookLine`, or #416's first form) for ANY package, read without
 * knowing the package: what the top's install sees. `{ label }` (the package's directory, named
 * from the top), or null. The directory must read back as dna quotes it, and the inner line must
 * be dna's line exactly.
 */
const PACKAGE_LINE = /^\(cd ('(?:[^']|'\\'')*') && (?:unset GIT_DIR GIT_WORK_TREE && (PATH="[^"]*" && )?)?(.*)\) \|\| exit 1$/
function anyPackageLineOf(line) {
  const m = PACKAGE_LINE.exec(line.trim())
  if (!m) return null
  const label = m[1].slice(1, -1).replace(/'\\''/g, "'")
  if (!label || label === TOP_LABEL || shQuote(label) !== m[1]) return null
  if (m[2] && m[2] !== `${abovePath(label)} && `) return null // #687: the directories above this package, exactly
  const d = dnaLineOf(m[3])
  return d && !d.guarded ? { label } : null
}
/** #461 — the packages' lines written by hand outside every marked block: `[{ index, label }]`. */
export function pastedPackageLines(text) {
  if (text == null) return []
  const lines = linesOf(text)
  const { blocks } = labelledBlocks(lines)
  const out = []
  lines.forEach((l, i) => {
    if (blocks.some((b) => i >= b.start && i <= b.end)) return
    const p = anyPackageLineOf(l)
    if (p) out.push({ index: i, label: p.label })
  })
  return out
}

/** #461 — does this text hold a package's check: a marked block, or a package's line pasted by hand? */
export const hasPackageChecks = (text) => hasLabelledBlocks(text) || pastedPackageLines(text).length > 0

/** #461 — is dna's whole-file hook body at the start (`s.body`) byte for byte the hook dna writes? */
export const bodyIsExact = (s) => !!s.body && isDnaContent(`${s.text.split('\n').slice(0, s.body.end + 1).join('\n')}\n`, s.body.configPath)

/** #461 — the edit by hand that makes dna's whole-file hook body at the start (`s.body`) the top's block. */
export function wrapBodyEdit(s) {
  const lines = linesOf(s.text)
  const marker = lines.findIndex((l) => l.includes(HOOK_MARKER))
  const begin = hookBlock(s.body.configPath, { label: TOP_LABEL }).split('\n')[0]
  return `replace line ${marker + 1} (\`${HOOK_MARKER}\`) with \`${begin}\` and add \`${blockEndOf(TOP_LABEL)}\` as a new line right after dna's check line (\`${lines[s.body.end].trim()}\`, line ${s.body.end + 1})`
}

/** #418 — the line dna's block for a package holds, written by hand outside a block. */
function packageLineOf(place) {
  return (line) => {
    const l = line.trim()
    if (!l.startsWith('(cd ')) return null
    // #461 — #416's first form too (as the top reads it): an older line, replaced by --force
    const f = packageFormOf(place, l)
    return f ? { configPath: f.configPath, guarded: false, current: f.current } : null
  }
}

/**
 * #418 — `dna hook install` in a dna project below the top of its repository (a monorepo package):
 * its own block, marked with its directory (named from the top), in the pre-commit file git runs
 * at the top, holding the line #416 printed. Every refusal of the top holds (#348, #387): the
 * target is the top's, asked of git. Written only with consent — `--force`, or a yes at the prompt
 * (`ask`, a terminal: ADR-0002); otherwise the block is printed and nothing written (exit 1). The
 * rest of the file is kept, byte for byte, and a re-run changes only this block.
 */
function installPackageBlock(place, a, { force, configPath, log, error, ask }) {
  const advise = (why) => {
    error(`✗ ${a.head} — nothing written: ${why}.`)
    error(`  To check this project on every commit, add this line yourself to ${a.where}; it runs dna's check in this directory, which checks the lines changed here:`)
    error(`    ${a.line}`)
    error(`  In CI, run \`${a.ci}\` here (the changed lines), or \`${a.audit}\` (a full scan).`)
    return 1
  }
  const p = packageBlockTarget(place, a, configPath)
  if (p.problem) return advise(p.problem)
  if (p.noHooks) {
    error(`✗ ${noHooksSentence(p.t)} — nothing written.`)
    error(`  ${NO_HOOKS_FIX}, then run \`dna hook install\` again.`)
    return 1
  }
  return installBlock(p.view, { force, configPath, log, error, ask, spec: p.spec })
}

/** #418 — a package's directory, named from the top, as its block's marker lines carry it. */
export const packageLabel = (place) => path.relative(place.top, place.here).split(path.sep).join('/')

/**
 * #418 — where a monorepo package's block goes, shared by `dna hook install` and doctor:
 * `{ problem }` (why dna keeps no block for it: a directory name with a line break, git that
 * cannot name the top's hooks), `{ noHooks, t }` (git runs no hooks), or
 * `{ t, view, spec }` — the top's target, the same target naming files from the package
 * (absolute), and the block's spec (`installBlock`, `inspectPreCommit`), whose `refusal` is
 * #387's for git's own hooks directory.
 */
export function packageBlockTarget(place, a, configPath) {
  const label = packageLabel(place)
  // a name the block's marker lines cannot carry: a line break would end them (a package below
  // the top is never `.`, the top's own label)
  if (/[\r\n]/.test(label)) return { problem: 'its directory name holds a line break, which dna\'s block markers cannot carry' }
  const t = hookTarget(place.top)
  if (t.status !== 'ok') return { problem: t.status === 'git-error' ? `could not ask git where it runs hooks from in ${place.top}: ${t.message}` : t.status === 'foreign-git' ? t.message : `git names no hooks directory for ${place.top}` }
  if (t.mode === 'no-hooks') return { noHooks: true, t }
  // named from the package: the top's files are shown as absolute paths
  const view = { ...t, showFrom: place.here }
  const shown = shownFile(view)
  const spec = {
    label,
    lineFor: (cp) => subdirHookLine(place, cp),
    lineOf: packageLineOf(place),
    // what dna itself writes between the package's markers: its line, in any form dna has printed
    dnaInterior: (interior) => (interior.length === 1 && packageFormOf(place, interior[0]) ? { configPath: packageFormOf(place, interior[0]).configPath } : null),
    // the package's line among lines of the user's own (an older form: `current` false)
    checkIn: (interior) => {
      const i = interior.findIndex((l) => packageFormOf(place, l))
      return i < 0 ? null : { index: i, ...packageFormOf(place, interior[i]), want: (cp) => subdirHookLine(place, cp) }
    },
    body: false,
    name: `dna's block for this project (${label})`,
    intro: () => [
      `${a.head}; it holds a dna project of its own (${a.markers}), and git runs the pre-commit hook in the top directory, so dna checks it from a block marked (${label}) in ${shown}.`,
      ...(t.mode === 'hooks-path' ? [hooksPathSentence(view)] : []),
    ],
    extra: [`In CI, run \`${a.ci}\` here (the changed lines), or \`${a.audit}\` (a full scan).`],
    owned: () => false,
    // #387 — a link git's hooks directory holds (or is) is refused as at the top, the block printed
    refusal: t.mode === 'git-dir' ? linkRefusal(view, { native: true, configPath }) : null,
  }
  return { t, view, spec }
}

const isExecutable = (file) => {
  if (process.platform === 'win32') return true
  try { fs.accessSync(file, fs.constants.X_OK); return true } catch { return false }
}

/** Why a path cannot be followed to a file (`walkPath`'s `stuck`), as one clause. */
export function stuckSentence(t, stuck, { native = false } = {}) {
  const at = shownPath(t, stuck.at, { native })
  if (stuck.kind === 'dotdot') return `a \`..\` comes after ${at}, which does not exist, so where it leads is not known`
  if (stuck.kind === 'not-dir') return `it goes on through ${at}, which is not a directory`
  if (stuck.kind === 'dir-name') return `it ends in \`/\` or \`.\` after ${at}, which does not exist, so it names a directory, not a file`
  return `${at} cannot be read (${stuck.code})`
}

/**
 * #387 — the plain layout's version of #348's rule "never write through a link to an outside
 * or git-ignored file". `null` when the pre-commit file of git's own hooks directory is a
 * regular file, or a symlink whose target is inside the project and not ignored (written
 * through, both named). Otherwise `{ kind, what, shared, fix, lines }`:
 *  - `kind`: `outside` (the file the link ends at is outside the project, the worktree in a
 *    linked one, the submodule in a submodule), `ignored`, `ignore-unknown` (git could not say),
 *    `loop` (more than 32 links), `unresolved` (the chain cannot be followed to a file:
 *    `walkPath`'s `stuck`), `hooks-dir` (`.git/hooks` is itself a link to a directory outside
 *    the project: judged like an outside `core.hooksPath`, with the guarded line);
 *  - `what` names the link and its target and why dna does not write there; `shared` (when
 *    other repositories run the file) says so; `fix` is one sentence (doctor); `lines` are the
 *    lines `dna hook install` prints after them.
 */
export function linkRefusal(t, { native = false, configPath } = {}) {
  if (t.mode !== 'git-dir') return null
  const scope = t.scope
  if (t.hooksDirOutside) {
    const dir = shownPath(t, t.hooksDir, { native })
    const file = shownPath(t, t.file, { native })
    const a = outsideAdvice({ ...t, linkTo: null, realFile: t.file }, configPath)
    return {
      kind: 'hooks-dir',
      what: `${shownPath(t, t.hooksLinkPath, { native })} is a link to ${dir}, outside ${scope}, and git runs hooks from there`,
      shared: `every repository whose hooks use ${dir} runs ${file}, so dna's line there would break each one without dna`,
      fix: `add this guarded line to ${file}, which does nothing where ./node_modules/.bin/dna is absent: ${a.guarded} — or give this repository its own hooks (\`git config --local core.hooksPath .githooks\`) and run \`dna hook install --force\``,
      lines: [a.how, `  ${a.guarded}`, a.alternative],
    }
  }
  if (!t.linkTo) return null
  const link = shownPath(t, t.file, { native })
  const target = shownPath(t, t.linkTo, { native })
  const replace = `replace the link with a regular file (delete ${link} — only the link, ${target} is kept — then run \`dna hook install\`)`
  const only = { fix: replace, lines: [`To fix this, ${replace}.`] }
  // a loop, or a chain that cannot be followed, has no target file to keep: only the link is named
  const replaceLink = `replace the link with a regular file (delete ${link}, then run \`dna hook install\`)`
  const linkOnly = { fix: replaceLink, lines: [`To fix this, ${replaceLink}.`] }
  if (t.linkLoop) return { kind: 'loop', what: `${link} is a chain of more than ${MAX_LINK_HOPS} links, or a loop (it was followed to ${target})`, shared: null, ...linkOnly }
  if (t.stuck) return { kind: 'unresolved', what: `${link} is a link dna cannot follow to a file: ${stuckSentence(t, t.stuck, { native })}`, shared: null, ...linkOnly }
  if (t.outside) {
    const another = `if ${target} belongs to another repository, run \`dna hook install\` there`
    return { kind: 'outside', what: `${link} is a link to ${target}, outside ${scope}`, shared: `every repository whose hooks use ${target} runs it, so a write there would change them too`, fix: `${replace}, or, ${another}`, lines: [`To fix this, ${replace}, or, ${another}.`] }
  }
  // the git directory itself is never tracked nor ignored: no question for git to answer
  const ig = isInside(t.gitDir, t.linkTo) ? { ignored: false } : askIgnored(t)
  if (ig.message !== undefined) return { kind: 'ignore-unknown', what: `could not ask git whether it ignores ${target} (${ig.message}); ${link} is a link to it`, shared: null, fix: `fix what git reports, then run \`dna hook install\` again, or ${replace}`, lines: [`Fix what git reports above, then run \`dna hook install\` again. Or ${replace}.`] }
  if (ig.ignored) return { kind: 'ignored', what: `${IGNORED_SENTENCE(target)}; ${link} is a link to it`, shared: null, ...only }
  return null
}

function installOwnFile(t, { force, configPath, log, error }) {
  const hookPath = t.file
  const shownFileName = shownPath(t, hookPath, { native: true })
  const shown = t.linkTo ? `${shownFileName} (a link to ${shownPath(t, t.linkTo, { native: true })})` : shownFileName
  const refusal = linkRefusal(t, { native: true, configPath })
  if (!refusal) fs.mkdirSync(path.dirname(hookPath), { recursive: true })
  const content = hookContent(configPath)
  let isOwnHook = false
  let existing = null
  let identical = false
  let notFile = false
  let unreadable = null
  let sameButNotExecutable = false
  if (fs.existsSync(hookPath)) {
    if (!fs.statSync(hookPath).isFile()) notFile = true // a directory, a link to one: nothing to read
    else {
      try { existing = readRegularText(hookPath) } catch (e) { unreadable = e.code ?? e.message }
    }
  }
  if (existing !== null) {
    isOwnHook = existing.includes(HOOK_MARKER)
    // ADR-0002 — a file that would be byte-identical (and already runs) is not written
    const executable = isExecutable(hookPath)
    identical = existing === content && executable
    sameButNotExecutable = existing === content && !executable
  }
  // #387 — a link to a file outside the project, or to one git ignores, or a hooks directory
  // that is a link outside the project: never written, --force or not (and `--force` is not
  // offered as the fix: it would be refused too)
  if (refusal && !identical) return refuseLink(t, refusal, { error, sameButNotExecutable })
  if (notFile) {
    error(`✗ ${shown} is not a file — nothing written.`)
    error('  Remove it (or the link to it) and run `dna hook install` again.')
    return 1
  }
  if (unreadable !== null) {
    error(`✗ cannot read ${shown} (${unreadable}) — nothing written.`)
    error('  Fix that, then run `dna hook install` again.')
    return 1
  }
  if (existing !== null && !isOwnHook && !force) {
    error(`✗ ${shown} already exists and wasn't installed by \`dna hook install\` — refusing to overwrite it.`)
    error('  Re-run with `dna hook install --force` to replace it (the original is first copied to `pre-commit.dna-backup-<timestamp>` beside it, and the path of the copy printed).')
    return 1
  }
  if (identical) {
    log(`✓ pre-commit hook already up to date → ${shown} (${runsNote(configPath)}) — nothing written`)
    if (refusal) log(`  ${refusal.what}: dna would not have rewritten it, --force or not.`)
    log(SESSION_HABIT)
    return 0
  }
  // #215 — thread `--config=<path>` (this command's own `--config`, not the checked
  // project's default ds-lint.config.json) into the hook body's `check` call, so a
  // project reading its config from a non-default location gets it honored on every
  // commit too. Omitted entirely → the body is byte-identical to before this change.
  if (t.linkTo) fs.mkdirSync(path.dirname(t.realFile), { recursive: true }) // a dangling link inside the project
  // #499 — a hook dna did not write is replaced only after its bytes are copied beside it, and the
  // copy's path is printed (the package law: the original stays byte for byte recoverable). Reached
  // only past every refusal above (a link outside the project, an ignored target, a chain too long)
  let backup = null
  if (existing !== null && !isOwnHook) {
    try { backup = backUpHook(hookPath) } catch (e) {
      error(`✗ could not back up ${shown} before replacing it (${e.code ?? e.message}) — nothing written.`)
      error('  Fix that (or move the hook away by hand), then run `dna hook install --force` again.')
      return 1
    }
    log(`  previous hook backed up → ${shownPath(t, backup, { native: true })} (byte for byte; to get it back, move it over ${shownFileName})`)
  }
  writeFileSafe(null, hookPath, content, { chmod: 0o755 }) // #653: at the real path the checks above judged, opened with O_NOFOLLOW, a regular file only; the mode set on the open file
  if (isOwnHook) log('  previous dna-installed pre-commit hook replaced (any hand-edits made directly to it are gone — this is the current hook body dna ships)')
  log(`✓ pre-commit hook installed → ${shown} (${runsNote(configPath)})`)
  log(missingNote())
  log(SESSION_HABIT)
  return 0
}

/**
 * #499 — copy the hook at `hookPath` to `pre-commit.dna-backup-<timestamp>` in the same directory
 * and return that path. Created exclusively (`COPYFILE_EXCL`): a name that exists, a link planted
 * under it included, is never written through; the next name is tried (a counter after the
 * timestamp). The mode is kept. Throws when no copy could be made.
 */
function backUpHook(hookPath) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  for (let n = 0; n < 100; n++) {
    const dest = path.join(path.dirname(hookPath), `${path.basename(hookPath)}.dna-backup-${stamp}${n ? `-${n}` : ''}`)
    try { fs.copyFileSync(hookPath, dest, fs.constants.COPYFILE_EXCL); return dest } catch (e) { if (e.code !== 'EEXIST') throw e }
  }
  throw Object.assign(new Error('every backup name is taken'), { code: 'EEXIST' })
}

/** The sentences that say where git runs hooks from, shared by install and doctor. */
export function hooksPathSentence(t) {
  const dir = shownPath(t, t.hooksDir)
  const own = shownPath(t, t.gitHooksDir)
  const stub = t.delegated ? ` Its pre-commit is a generated stub that runs ${shownPath(t, t.file)}, so dna's line goes there.` : ''
  return `git runs hooks from ${dir} (core.hooksPath), not ${own}, so a pre-commit hook in ${own} would not run.${stub}`
}
export const leftoverSentence = (t) => `The dna hook in ${shownPath(t, t.leftover)} is not run while core.hooksPath is set (dna leaves it alone; delete it if you like).`
export const noHooksSentence = (t) => `git runs no hooks: core.hooksPath is ${t.hooksPathValue == null ? 'set, but git did not say to what' : JSON.stringify(t.hooksPathValue)}${t.hooksPathValue === '' ? ' (empty)' : ', where no pre-commit file can be'}`
export const NO_HOOKS_FIX = 'Run `git config --show-origin core.hooksPath` to see where it is set, and unset it there or point it at a hooks directory'
export const IGNORED_SENTENCE = (shown) => `git ignores ${shown} (it may be generated, or personal: .git/info/exclude)`
/** For a file outside the project: who else runs it, and what to add instead of dna's line. */
export function outsideAdvice(t, configPath) {
  const dir = shownPath(t, path.dirname(t.realFile))
  const who = t.linkTo
    ? `${shownPath(t, t.file)} is a link to ${t.linkTo}, outside this project, and any repository whose hooks use that file runs it too`
    : `git runs ${shownPath(t, t.file)} in every repository whose core.hooksPath points at ${dir}`
  return {
    who,
    guarded: hookLineGuarded(configPath),
    how: 'To run dna only in repositories that install it locally, add this guarded line to that file (it does nothing where ./node_modules/.bin/dna is absent):',
    alternative: 'Or give this repository its own hooks: `git config --local core.hooksPath .githooks`, then `dna hook install --force` creates .githooks/pre-commit with dna\'s line (the hooks in that other directory then no longer run here; call them from the new file if you need them).',
  }
}
const nonShellAdvice = (s) => `call \`${HOOK_CALL}\` from that ${s.shebang.interpreter} script (for example with child_process or subprocess), failing the hook when it exits non-zero`

/**
 * dna's line as a marked block in a pre-commit file dna does not own whole (#348). `spec` (#418):
 * a block marked with a directory — a monorepo package's, or the top's beside them — with its
 * `label`, `lineFor(configPath)` (the line it holds), `lineOf` (that line written by hand), `name`
 * (how messages call it), `intro(s)` (the lines that say where it goes, in place of the
 * core.hooksPath sentence), `extra` (lines after a refusal), `owned(s)` (dna may write without
 * --force), `refusal` (#387's link refusal for git's own hooks directory). Without `spec`, #348's
 * block, every message as before. Returns the exit code, or a Promise of it when `ask` is asked.
 */
function installBlock(t, { force, configPath, log, error, ask = null, spec = null }) {
  const file = t.file
  const shown = shownFile(t)
  const label = spec?.label
  const line = spec ? spec.lineFor(configPath) : hookLine(configPath)
  const s = inspectPreCommit(t, spec)
  const blockLines = hookBlock(configPath, { label, line }).split('\n').slice(0, -1)
  const where = spec ? spec.intro(s) : [hooksPathSentence(t)]
  const name = spec ? spec.name : "dna's block"
  const extra = spec?.extra ?? []
  const lineName = spec ? `line for this project (${label})` : 'line'
  const tail = (out) => { if (t.leftover) out(`  ${leftoverSentence(t)}`) }
  // #418 — a package's block going into a file whose start is dna's whole-file hook: an older dna
  // re-installing at the top would replace that file whole (it carries HOOK_MARKER), and every
  // package's block with it. When those lines are byte for byte the hook dna ships (for the
  // `--config` they carry), the same write turns them into the top's own block (`.`, the same
  // check): no HOOK_MARKER is left, so an older dna refuses the file instead. When anything in them
  // is not dna's — a line the team added, a pasted line — nothing in them is touched, and the risk
  // is named with the edit that removes it: wrap those lines, theirs included, as the top's block
  // (its begin marker in place of HOOK_MARKER's line, its end marker after dna's check line), which
  // a later top install reports as present (the user's block, dna's check in it) and never rewrites,
  // and an older dna refuses.
  const bodyPlan = topBodyPlan(t, s, spec)
  // #461 — this package's line pasted by hand after dna's exact whole-file hook: present, but an
  // older dna's top install replaces that file whole and drops it. With --force (or a yes) the same
  // write turns both into blocks — what a fresh install writes; without, the risk is named
  const convertPasted = !!(bodyPlan?.convert && !s.block && s.line)
  const pastedRisk = () => `${pastedLineRisk(t, s, spec)} ${PASTED_FIX(name)}`
  // Present and running: nothing to write, `--force` or not.
  const sameConfig = (cp) => (cp || undefined) === (configPath || undefined)
  const userCheck = s.block?.user?.check
  const presentHere = (s.block?.current && sameConfig(s.block.configPath)) || (userCheck?.current && sameConfig(userCheck.configPath)) || (s.line && s.line.current !== false && sameConfig(s.line.configPath)) || (s.copied && sameConfig(s.copied.configPath)) || (s.body?.current && sameConfig(s.body.configPath))
  const ownLines = (b) => (b?.user?.check ? ` (dna's check on line ${b.user.check.line + 1}, beside lines of your own)` : '')
  // what is there, reported as present (exit 0) — also a no at the prompt to convert a pasted line
  const reportPresent = () => {
    const at = s.block ? `${name}, lines ${s.block.start + 1}–${s.block.end + 1}${ownLines(s.block)}`
      : s.line ? `dna's ${s.line.guarded ? 'guarded ' : ''}${lineName}, line ${s.line.index + 1}`
      : s.copied ? `a copy of dna's hook body (its check on line ${s.copied.index + 1})`
      : `dna's hook body, lines ${s.body.start + 1}–${s.body.end + 1}`
    const notRunning = runningProblems(s, shown, t)
    if (notRunning.length) {
      error(`✗ ${shown} has ${at}, but git would not run it — nothing written.`)
      notRunning.forEach((p) => error(`  ${p.why} — ${p.fix}.`))
      tail(error)
      return 1
    }
    log(`✓ ${shown} already has ${at} (${runsNote(configPath)}) — nothing written`)
    where.forEach((w) => log(`  ${w}`))
    if (s.ignored) log(`  ${IGNORED_SENTENCE(shownPath(t, t.realFile))}, so dna's line in it is not shared with the team.`)
    if (spec?.refusal) log(`  ${spec.refusal.what}: dna would not have rewritten it, --force or not.`)
    tail(log)
    // #461 — dna's line pasted after dna's whole-file hook: the risk, and what removes it
    if (convertPasted) error(`⚠ ${pastedRisk()}`)
    else if (bodyPlan && !bodyPlan.convert && s.line && !s.block) error(`⚠ ${bodyPlan.warnFor(s.text, `dna's ${lineName} on line ${s.line.index + 1}`)}`)
    log(SESSION_HABIT)
    return 0
  }
  if (!s.problem && presentHere && !(convertPasted && (force || ask))) return reportPresent()
  // #387 — git's own hooks directory, through a link dna does not write through: the block printed
  if (spec?.refusal) return refuseLink(t, spec.refusal, { error, block: { intro: where, lines: blockLines, extra } })
  // #418 — a labelled block holding lines dna did not write is the user's: dna never rewrites it
  // (that would delete those lines), --force or not. It prints the exact line to change, or to add
  if (!s.problem && s.block?.user) {
    const c = userCheck
    const state = !c ? ', and no dna check line dna recognises' : ` beside dna's check (line ${c.line + 1}), which ${!c.current ? 'is in an older form' : c.configPath ? `passes --config=${c.configPath}` : 'passes no --config'}`
    error(`✗ ${name} in ${shown} (lines ${s.block.start + 1}–${s.block.end + 1}) holds lines of your own${state} — dna does not rewrite a block holding lines it did not write, --force or not; nothing written.`)
    where.forEach((w) => error(`  ${w}`))
    error(c ? `  To update it, make line ${c.line + 1} this one:` : `  To have it check ${label === TOP_LABEL ? 'the top' : 'this project'}, add this line to it yourself:`)
    error(`    ${c ? c.want(configPath) : line}`)
    tail(error)
    return 1
  }
  const theLine = spec ? 'these lines' : 'this line'
  const dnaIs = spec ? "dna's lines are" : "dna's line is"
  const refuse = (first, how, lines = spec ? blockLines : [line], more = []) => {
    error(`✗ ${first} — nothing written.`)
    where.forEach((w) => error(`  ${w}`))
    error(`  ${how}`)
    lines.forEach((l) => error(`    ${l}`))
    ;[...more, ...extra].forEach((l) => error(`  ${l}`))
    tail(error)
    return 1
  }
  if (s.problem?.kind === 'unresolved') return refuse(`${shown} cannot be followed to a file: ${stuckSentence(t, s.problem.stuck)} — dna does not write or create anything for it, --force or not`, `Fix the link (or core.hooksPath) so it leads to a file, then run \`dna hook install\` again; ${dnaIs}:`)
  if (s.problem?.kind === 'unreadable') return refuse(`cannot read ${shown} (${s.problem.error})`, `Fix that, then add ${theLine} to ${shown} yourself:`)
  if (s.problem?.kind === 'ignore-unknown') return refuse(`could not ask git whether it ignores ${shown} (${s.problem.message})`, `Add ${theLine} to ${shown} yourself:`)
  if (s.problem?.kind === 'malformed') return refuse(`${shown} has ${malformedWhat(s.problem, label)} — dna does not edit it, --force or not`, `Fix or delete those lines by hand; ${dnaIs}:`)
  // #575 — the guarded line from before 0.2.31 (no DNA_HOOK=1), pasted by hand. In a file dna never
  // writes (outside the project, or one git ignores) the fix is the line to paste, --force or not;
  // in a file dna writes, it is an outdated line like any other (refused below, replaced with --force)
  const staleGuarded = !!(s.line?.guarded && s.line.current === false)
  const staleWhy = s.line?.stale === 'no-similar' ? GUARDED_NO_SIMILAR : `it has no ${HOOK_ENV}=1, so a commit through it checks the working tree, not the staged content`
  if (staleGuarded && (t.outside || s.ignored)) {
    return refuse(`dna's guarded line in ${shown} (line ${s.line.index + 1}) is outdated: ${staleWhy} — dna does not write ${t.outside ? 'a file outside this project' : 'a file git ignores'}, --force or not`, 'Make that line this one yourself:', [hookLineGuarded(s.line.configPath)], t.outside ? [outsideAdvice(t, configPath).alternative] : [])
  }
  if (t.outside) {
    const a = outsideAdvice(t, configPath)
    // #418 — a package's block there would run in every repository using the file, where its
    // directory is not: no line to print, only the per-repository alternative
    if (spec) return refuse(`${shown} is outside this repository — dna does not write it, --force or not`, `${a.who}; ${name} would run in each of them, where ${label} does not exist, so dna does not give a line for it there.`, [], [a.alternative])
    return refuse(`${shown} is outside this project — dna does not write it, --force or not`, `${a.who}. ${a.how}`, [a.guarded], [a.alternative])
  }
  if (s.ignored) return refuse(`${IGNORED_SENTENCE(shownPath(t, t.realFile))}${t.linkTo ? ` (${shownPath(t, t.file)} is a link to it)` : ''}; dna will not write it, --force or not`, `Add ${theLine} yourself — to ${shown} if it is yours, or to the hook script the tool that generates it runs:`)
  if (s.copied) return refuse(`${shown} has a copy of dna's hook body (its check on line ${s.copied.index + 1}) that ${s.copied.configPath ? `passes --config=${s.copied.configPath}` : 'passes no --config'} — dna does not add a second check, --force or not`, 'Edit that copy by hand, or replace it with this line:')
  if (s.shebang && !s.shebang.shell) return refuse(`${shown} is a ${s.shebang.interpreter} script (\`${s.shebang.line}\`), not a shell script — dna does not add shell code to it, --force or not`, `Instead, ${nonShellAdvice(s)}${spec && label !== TOP_LABEL ? ` in ${label}` : ''}; the shell line that does it is:`, [line])
  // #461 — the top's install where packages' checks are (their blocks, or their lines pasted by
  // hand): dna's whole-file hook at the start becomes the (.) block only when it is byte for byte the
  // hook dna writes. Otherwise it is refused, --force or not: rewriting it would drop the lines in it
  // that are not dna's, and replacing the file whole would drop the packages' checks
  if (label === TOP_LABEL && !s.block && !s.line && s.body && !bodyIsExact(s)) {
    return refuse(`${shown} starts with dna's whole-file hook (lines 1–${s.body.end + 1}), which is not byte for byte the hook dna writes (lines in it were added or changed), and holds ${spec.holds(s)} — dna does not rewrite that hook, which would drop the lines in it that are not dna's, nor replace the file whole, which would drop those packages' checks, --force or not`,
      `To have the top checked by ${TOP_NAME}, every line kept, ${wrapBodyEdit(s)}: dna's hook, your lines in it included, is then ${TOP_NAME}, which \`dna hook install\` here keeps as its own.`, [])
  }
  const consent = force || !!spec?.owned(s)
  // #418 — and dna's whole-file hook at its start would become the top's block in the same write
  const bodyNote = !bodyPlan ? [] : bodyPlan.convert ? [`With --force, dna's hook body at the start of ${shown} (lines 1–${s.topBody.end + 1}) also becomes ${TOP_NAME} — the same check, in a block an older dna refuses to replace instead of replacing the file, and these blocks with it, whole. Adding the lines yourself, make that change too.`] : [`⚠ ${bodyPlan.warnFor(s.text)}`]
  if (!consent && !ask) {
    if (s.block) return refuse(`${name} in ${shown} (lines ${s.block.start + 1}–${s.block.end + 1}) is not the one dna would write now`, 'Run `dna hook install --force` to have dna replace only that block, or make its middle line this one:', [line])
    if (s.line) return refuse(staleGuarded ? `dna's guarded ${lineName} in ${shown} (line ${s.line.index + 1}) is outdated: ${staleWhy}` : `dna's ${lineName} in ${shown} (line ${s.line.index + 1}) is not the one dna would write now`, 'Replace it with this line (or run `dna hook install --force` to have dna replace it with a marked block):', [line], spec ? bodyNote : [])
    const nor = s.dirExists ? '' : `, nor does ${shownPath(t, path.dirname(file))}`
    if (!s.exists) {
      if (spec) return refuse(`${shown} does not exist${nor}`, `Run \`dna hook install --force\` to have dna create it (executable) with ${name}, or create it yourself with:`, ['#!/bin/sh', ...blockLines])
      return refuse(`${shown} does not exist${nor}`, `Run \`dna hook install --force\` to have dna create it (executable) with its line, or create it yourself with:`)
    }
    if (spec) return refuse(`${name} is not in ${shown}`, 'Run `dna hook install --force` to have dna append it (what is in the file now is kept), or add these lines to it yourself:', blockLines, bodyNote)
    return refuse(`${shown} is not dna's file`, 'Run `dna hook install --force` to have dna append its line as a marked block (what is in the file now is kept), or add this line to it yourself:')
  }
  // the conversion (`bodyPlan` above): the body that is exactly dna's becomes the top's block
  let cur = s, converted = null
  if (bodyPlan?.convert === true) {
    const { raw, cp } = bodyPlan
    const top = hookBlock(cp, { label: TOP_LABEL, line: hookLine(cp) }).split('\n').slice(0, -1)
    const src = ['#!/bin/sh', ...top, ...raw.slice(s.topBody.end + 1)].join('\n')
    cur = inspectLabelled({ ...s, text: src, block: null, line: null, body: null, topBody: null, blocks: [], present: false, stopsBefore: null }, linesOf(src), spec)
    converted = { end: s.topBody.end, to: 1 + top.length }
  }
  let text, first, undo, summary, span
  // #461 — a line named as it was in the file before the conversion moved it (0-based in, 1-based out)
  const before = (i) => (converted && i >= converted.to ? i - converted.to + converted.end + 1 : i) + 1
  if (cur.block || cur.line || cur.body) {
    // replace only dna's own lines, in place; every other byte stays where it is
    const lines = cur.text.split('\n')
    if (cur.block || cur.line) {
      const [start, end] = cur.block ? [cur.block.start, cur.block.end] : [cur.line.index, cur.line.index]
      text = [...lines.slice(0, start), ...blockLines, ...lines.slice(end + 1)].join('\n')
      span = `${start + 1}–${start + blockLines.length}`
      first = cur.block
        ? `${name} in ${shown} replaced, lines ${span} (${runsNote(configPath)})`
        : `dna's ${lineName} in ${shown} (line ${before(start)}) replaced by ${name}, lines ${span} (${runsNote(configPath)})`
      undo = `The rest of the file is unchanged; to remove dna's line, delete lines ${span}.`
      summary = cur.block ? `replace ${name}, lines ${before(start)}–${before(cur.block.end)}` : `replace dna's ${lineName} (line ${before(start)}) by ${name}`
    } else {
      // #418 — the top's check was dna's whole-file hook body; a package's block followed it
      const { end } = cur.body
      text = ['#!/bin/sh', ...blockLines, ...lines.slice(end + 1)].join('\n')
      first = `dna's hook body in ${shown} (lines 1–${end + 1}) replaced by ${name}, lines 2–${1 + blockLines.length} (${runsNote(configPath)})`
      undo = 'The other blocks and the rest of the file are unchanged.'
      summary = `replace dna's hook body (lines 1–${end + 1}) by ${name}`
    }
  } else if (s.exists) {
    const sep = cur.text.length && !cur.text.endsWith('\n') ? '\n' : ''
    const startLine = (cur.text + sep).split('\n').length
    text = cur.text + sep + blockLines.join('\n') + '\n'
    span = `${startLine}–${startLine + blockLines.length - 1}`
    first = `${name} appended to ${shown}, lines ${span} (${runsNote(configPath)})`
    undo = `The ${Buffer.byteLength(cur.text)} bytes that were in the file are unchanged${sep ? ' (a newline was added after its last line)' : ''}; to undo, delete lines ${span}.`
    summary = `append ${name}, what is in the file kept`
  } else {
    text = `#!/bin/sh\n${blockLines.join('\n')}\n`
    first = `${shown} created with ${name} (${runsNote(configPath)})`
    undo = `To undo, delete ${shownPath(t, t.realFile)}.`
    summary = `create it, executable, with ${name}`
  }
  const converts = converted && `dna's hook body at the start of ${shown} (lines 1–${converted.end + 1}) became ${TOP_NAME}, lines 2–${converted.to}: the same check, in a block an older dna refuses to replace instead of replacing the file whole`
  if (converted) {
    undo = `The other lines of the file are unchanged; to remove ${name}, delete lines ${span}.`
    summary = `${summary}; dna's hook body at its start (lines 1–${converted.end + 1}) becomes ${TOP_NAME}`
  }
  const write = () => {
    fs.mkdirSync(path.dirname(t.realFile), { recursive: true }) // a link's target directory, when it is a link
    writeFileSafe(null, file, text, s.exists ? {} : { chmod: 0o755 }) // an existing file keeps its mode; #653: at its real path, O_NOFOLLOW, a regular file only, the mode set on the open file
    // what the file is now: the sentences that say where the check is are read after the write
    const after = inspectPreCommit(t, spec)
    const notRunning = runningProblems(after, shown, t)
    log(`✓ ${first}`)
    log(missingNote())
    if (converts) log(`  ${converts}.`)
    ;(spec ? spec.intro(after) : where).forEach((w) => log(`  ${w}`))
    log(`  ${undo}`)
    tail(log)
    // #418 — dna's whole-file hook left as it is (not exactly dna's): the risk, and its one-line fix
    if (bodyPlan && !bodyPlan.convert) error(`⚠ ${bodyPlan.warnFor(text)}`)
    if (notRunning.length) {
      notRunning.forEach((p) => error(`⚠ ${p.why}, so dna's line does not run yet — ${p.fix}.`))
      return 1
    }
    log(SESSION_HABIT)
    return 0
  }
  if (consent) return write()
  // #418 / ADR-0002 — a terminal: the change is shown and asked once, default No
  where.forEach((w) => log(`  ${w}`))
  log(`  ${shown} (${s.exists ? 'edit' : 'create'}) — ${summary}:`)
  for (const l of changedLines(s.text, text)) log(`      ${l}`)
  if (bodyPlan && !bodyPlan.convert) log(`  ⚠ ${bodyPlan.warnFor(text)} (lines as they would be after the write)`)
  return ask(`  Write it? [y/N] `).then((answer) => {
    // #461 — a no to converting a pasted line that is present and runs: what the run without
    // --force says (present, exit 0, the ⚠ with what removes the risk)
    if (!isYes(answer) && convertPasted && presentHere) return reportPresent()
    if (!isYes(answer)) {
      error(`✗ ${answer == null ? 'no answer' : 'not a yes'} — nothing written.`)
      error('  Run `dna hook install --force` to write it without asking, or add these lines yourself:')
      blockLines.forEach((l) => error(`    ${l}`))
      return 1
    }
    // the file may have changed while the question was open: never overwrite what was just typed
    if (readRegular(file) !== s.text) {
      error(`✗ ${shown} changed while dna was asking — nothing written. Run \`dna hook install\` again.`)
      return 1
    }
    return write()
  })
}

/**
 * #418 / #461 — dna's whole-file hook at the start of the top's file, seen by a package's block
 * (`spec`): null when there is none (or it is the top's own spec, or not git's own hooks directory);
 * `{ convert: true, cp, raw }` when it is byte for byte the hook dna writes (the same write turns it
 * into the top's block); otherwise `{ convert: false, warnFor, warnParts }` — the ⚠ that names the
 * risk and the edit by hand (`warnParts`: `{ risk, edit }`), shared by `dna hook install` and doctor.
 */
export function topBodyPlan(t, s, spec) {
  const label = spec?.label
  const name = spec?.name
  const shown = shownFile(t)
  if (!spec || label === TOP_LABEL || t.mode !== 'git-dir' || !s.topBody) return null
  const raw = s.text.split('\n')
  const { end, configPath: cp } = s.topBody
  const lineInside = !!(s.line && s.line.index <= end)
  if (!lineInside && isDnaContent(`${raw.slice(0, end + 1).join('\n')}\n`, cp)) return { convert: true, cp, raw }
  // the line numbers are those of the text the ⚠ is printed beside: the file as written, or as it is
  const warnParts = (text, what = name) => {
    const lines = linesOf(text)
    const marker = lines.findIndex((l) => l.includes(HOOK_MARKER))
    const check = lines.findIndex((l, i) => i > marker && copiedCheckOf(l))
    const inside = labelledBlocks(lines).blocks.filter((b) => b.start > marker && b.start < check)
    // the pasted line is a block once written: named as what the file now holds
    const mineInside = inside.find((b) => b.label === label)
    const why = !lineInside ? 'it is not byte for byte the hook dna writes (lines in it were added or changed)'
      : mineInside ? `${name} is inside it (lines ${mineInside.start + 1}–${mineInside.end + 1}), where dna's line for this project was pasted`
      : `dna's line for this project is pasted inside it (line ${s.line.index + 1})`
    const move = inside.length ? `first move ${inside.map((b) => `dna's block for ${b.label} (lines ${b.start + 1}–${b.end + 1})`).join(' and ')} below dna's check line (\`${lines[check].trim()}\`, line ${check + 1}); then ` : ''
    const begin = hookBlock(cp, { label: TOP_LABEL }).split('\n')[0]
    return {
      risk: `${shown} starts with dna's whole-file hook (lines 1–${check + 1}), which dna leaves as it is rather than turning it into ${TOP_NAME}: ${why}. The file still carries dna's whole-file marker (line ${marker + 1}: \`${HOOK_MARKER}\`), so an older dna's \`dna hook install\` at the top would replace the whole file, ${what} included.`,
      edit: `${move}replace line ${marker + 1} with \`${begin}\` and add \`${blockEndOf(TOP_LABEL)}\` as a new line right after dna's check line (\`${lines[check].trim()}\`${inside.length ? '' : `, line ${check + 1}`}): dna's hook, your lines in it included, is then ${TOP_NAME}, which a later \`dna hook install\` at the top keeps as its own and an older dna refuses to replace.`,
    }
  }
  const warnFor = (text, what = name) => { const w = warnParts(text, what); return `${w.risk} To remove that risk, ${w.edit}` }
  return { convert: false, warnFor, warnParts }
}

/**
 * #461 — a package's own line pasted by hand after dna's EXACT whole-file hook at the top (git's own
 * hooks directory): the risk as one sentence, shared by `dna hook install` (its ⚠) and doctor (its
 * warn); null when the file is not in that state. The same condition as installBlock's conversion.
 */
export function pastedLineRisk(t, s, spec) {
  if (!spec || spec.label === TOP_LABEL || t.mode !== 'git-dir' || s.problem || !s.topBody || !s.line || s.block) return null
  const { end, configPath: cp } = s.topBody
  if (s.line.index <= end || !isDnaContent(`${s.text.split('\n').slice(0, end + 1).join('\n')}\n`, cp)) return null
  const marker = linesOf(s.text).findIndex((l) => l.includes(HOOK_MARKER))
  return `${shownFile(t)} starts with dna's whole-file hook (lines 1–${end + 1}), and dna's line for this project (${spec.label}) was pasted after it (line ${s.line.index + 1}): the file still carries dna's whole-file marker (line ${marker + 1}: \`${HOOK_MARKER}\`), so an older dna's \`dna hook install\` at the top would replace the whole file and drop that line.`
}
/** #461 — what removes that risk, for the ⚠ of `dna hook install`. */
export const PASTED_FIX = (name) => `Run \`dna hook install --force\` here to have dna turn both into blocks in one write — the hook into ${TOP_NAME}, the line into ${name}: the same checks, which a later \`dna hook install\` at the top keeps and an older dna refuses to replace.`
export const PASTED_CONVERTS = (name) => `turns dna's hook body into ${TOP_NAME} and the pasted line into ${name} in one write — the same checks, which a later \`dna hook install\` at the top keeps and an older dna refuses to replace`

/** Marker lines that do not pair up, as a clause: #348's block, or the blocks marked with a directory (#418). */
export function malformedWhat(problem, label) {
  if (!problem.labelled) return `unpaired dna block lines (\`${BLOCK_BEGIN}\` on line ${problem.begins.join(', ') || 'none'}, \`${BLOCK_END}\` on line ${problem.ends.join(', ') || 'none'})`
  if (problem.twice) return `two dna blocks for ${label} (\`${blockBeginOf(label)}\` on lines ${problem.twice.join(' and ')})`
  // each unpaired marker line by its own text and line number
  const named = [...problem.begins.map((m) => ({ ...m, text: blockBeginOf(m.label) })), ...problem.ends.map((m) => ({ ...m, text: blockEndOf(m.label) }))].sort((x, y) => x.line - y.line)
  return `dna block lines marked with a directory that do not pair up (${named.map((m) => `\`${m.text}\` on line ${m.line}`).join(', ')})`
}

const localDna = (t) => {
  const bin = path.join(t.realRoot, 'node_modules', '.bin', 'dna')
  try { fs.accessSync(bin, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK); return true } catch { return false }
}

/** Why git would not run dna's line in this file: `[{ why, fix }]`, `[]` when it would. */
export function runningProblems(s, shown, t) {
  const out = []
  if (s.notExecutable) out.push({ why: `${shown} is not executable, so git skips it`, fix: `run \`chmod +x ${shownPath(t, t.realFile)}\` (dna does not change the mode of a file it did not create)` })
  if (s.shebang?.cr) out.push({ why: `${shown} has Windows line endings (a CR ends its first line, \`${s.shebang.line}\`), so the system cannot start it`, fix: `convert ${shownPath(t, t.realFile)} to LF line endings` })
  if (s.shebang && !s.shebang.shell) out.push({ why: `${shown} is a ${s.shebang.interpreter} script (\`${s.shebang.line}\`), so dna's shell line in it does not run`, fix: `remove dna's line and ${nonShellAdvice(s)}` })
  if (s.stopsBefore) out.push({ why: `${shown} has \`${s.stopsBefore.text}\` in column 0 on line ${s.stopsBefore.line}, which may end the script before dna's line`, fix: `if it does, move dna's line above line ${s.stopsBefore.line}` })
  if (s.line?.guarded && !localDna(t)) out.push({ why: `dna's line in ${shown} is the guarded form, which runs only ./node_modules/.bin/dna, and this project has none`, fix: 'install dna in this project (npm install --save-dev @calibrate-ds/dna)' })
  return out
}
