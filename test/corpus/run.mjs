#!/usr/bin/env node
/**
 * Issue #495 — the public-corpus regression runner (`npm run corpus`).
 *
 * Checks out each pinned repo of corpus.json (and of the optional, git-ignored
 * corpus.local.json), runs dna on it, writes one snapshot per repo OUTSIDE this repository,
 * and compares two snapshot sets. Not part of `npm test` and not run in CI: it uses the
 * network and takes a long time. test/corpus/README.md documents usage, the safety rules,
 * the snapshot format and the private-list format.
 *
 *   npm run corpus -- --only vercel__chatbot
 *   npm run corpus -- --category tw4-shadcn --jobs 2
 *   npm run corpus -- --compare 0.2.30-76faf4e 0.2.31-1a2b3c4
 *   npm run corpus -- --score 0.2.31-1a2b3c4    (the scorecard against the graded labels, #496)
 *   npm run corpus -- --replay --engine learned  (PR replay: dna check on the 30 commits after t0, #553)
 *   npm run corpus -- --score <old>-replay,<learned>-replay  (the replay scorecard, per engine)
 *
 * Safety, in the order it applies (no flag turns a rule off; --no-sandbox only allows a run
 * where the OS sandbox does not exist):
 *   - git: partial clone, checkout of the pinned sha, hooks at /dev/null, https only, no
 *     prompts, no system or user git config.
 *   - the tree: a link that leads out of the repo, a FIFO/socket/device, or a committed
 *     node_modules makes the repo `skipped-unsafe` (treeProblems).
 *   - a committed dna config that sends the ledger or cn.module out of the repo:
 *     `skipped-unsafe` (configProblems).
 *   - the screen: every config dna would import is read as TEXT; a match of SCREEN_PATTERNS,
 *     or an import the screen cannot follow, means dna may not import it. #604: when every
 *     finding is of that kind (EXEC_ONLY_SCREEN_IDS), dna runs with `--no-exec-config`, which
 *     imports no config; any other finding makes the repo `skipped-unsafe`. A heuristic, not a
 *     sandbox.
 *   - the install: lifecycle scripts off (`--ignore-scripts`, yarn berry's
 *     `enableScripts=false`), under a stripped environment (STRIPPED_ENV_KEYS); refused
 *     (`install-failed`) when a lockfile, package.json or package-manager setting would fetch
 *     from anywhere but the npm registry, or run repo code during the install
 *     (installRefusal). Never retried. #604: workspace lifecycle scripts are stripped from the
 *     scratch copy first, a corpus entry's `dropDependencies` are dropped from it, and bun runs
 *     (only when given one with `--bun <path>`, and only the pinned, reviewed bun BUN_PINNED,
 *     #623) with bunfig.toml and .env* set aside, .env loading off and npm's registry forced.
 *   - the OS sandbox (macOS `sandbox-exec`): the install and every dna step may write only
 *     inside the cache; dna steps get no network at all.
 *   - every child runs in its own process group with a time limit; the whole group is killed
 *     on timeout, after every step, and on Ctrl-C.
 *   - each repo's clone, node_modules and tmp dir are deleted after it, unless --keep.
 *
 * Every child process is started with an argument array (never a shell string, never
 * `shell: true`).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { THEME_CONFIG_FILE_RE } from '../../core/start-sources.mjs'
import { expandGlobs, splitGlob } from '../../core/model.mjs'
import { ledgerOutside, ledgerAllowsOutside } from '../../core/lint.mjs'
import { scoreSnapshots, formatScore, scoreReplay, formatReplayScore, validateReplayLabels, validateLabels, replayScore, scoreSlice, formatSlice, SLICES } from './score.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG_DIR = path.resolve(HERE, '..', '..')
export const DEFAULT_CORPUS = path.join(HERE, 'corpus.json')
export const DEFAULT_LOCAL = path.join(HERE, 'corpus.local.json')
export const DEFAULT_CACHE = path.join(os.homedir(), '.cache', 'dna-corpus')
export const DEFAULT_DNA = path.join(PKG_DIR, 'bin', 'dna.mjs')

export const STATUSES = Object.freeze(['ok', 'skipped-unsafe', 'skipped-unsupported', 'install-failed', 'clone-failed', 'timeout'])
/** Statuses that are not a failure of the run. `skipped-unsupported` (#516: a bun repo) is kept
 *  apart from `install-failed`, so it never counts against the install target. */
const NOT_FAILURES = Object.freeze(['ok', 'skipped-unsafe', 'skipped-unsupported', 'install-failed'])

// ── reading files ─────────────────────────────────────────────────────────────────────────
/** The text of `file` when it is a regular file (not a link, FIFO, device or directory) of at
 *  most `max` bytes; null otherwise. Every file this runner reads goes through here. */
export function readRegular(file, max = 4 * 1024 * 1024, encoding = 'utf8') {
  let st
  try { st = fs.lstatSync(file) } catch { return null }
  if (!st.isFile() || st.size > max) return null
  try { return fs.readFileSync(file, encoding) } catch { return null }
}
const readJson = (file, max) => { const t = readRegular(file, max); if (t == null) return null; try { return JSON.parse(t) } catch { return null } }

const isInside = (dir, p) => { const r = path.relative(dir, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)) }
const realOr = (p) => { try { return fs.realpathSync(p) } catch { return path.resolve(p) } }

// ── the tree ──────────────────────────────────────────────────────────────────────────────
const TREE_MAX_ENTRIES = 1_000_000

/**
 * Walk the whole checkout (lstat only, links never followed) before anything reads it.
 * `[{ file, id, why }]`: a link that leads out of the repo (`link-outside-repo`), an entry
 * that is not a file, directory or link (`special-file`: FIFO, socket, device), a committed
 * `node_modules` (`committed-node-modules`: dna imports the project's typescript and
 * tailwindcss from there). The `.git` directory itself is not entered.
 */
export function treeProblems(repoRoot, { installed = false } = {}) {
  const out = []
  const realRoot = realOr(repoRoot)
  let entries = 0
  const stack = [repoRoot]
  while (stack.length) {
    const dir = stack.pop()
    let list
    try { list = fs.readdirSync(dir, { withFileTypes: true }) } catch (e) { out.push({ file: rel(repoRoot, dir), id: 'unreadable', why: `directory not readable (${e.code})` }); continue }
    for (const d of list) {
      if (++entries > TREE_MAX_ENTRIES) { out.push({ file: '.', id: 'too-many-files', why: `more than ${TREE_MAX_ENTRIES} entries` }); return out }
      const p = path.join(dir, d.name)
      // #553 — a replayed commit is walked after the install: the node_modules the install made
      // (a directory, or a link a workspace install put there) is not entered, as the second screen
      // never enters it either; a committed one is found from git's own list (trackedNodeModules)
      if (installed && d.name === 'node_modules') continue
      if (d.isSymbolicLink()) {
        let target
        try { target = fs.readlinkSync(p) } catch { out.push({ file: rel(repoRoot, p), id: 'unreadable', why: 'link not readable' }); continue }
        const lexical = path.resolve(dir, target)
        let real = null
        try { real = fs.realpathSync(p) } catch { /* dangling */ }
        if (!isInside(repoRoot, lexical) && !isInside(realRoot, lexical)) out.push({ file: rel(repoRoot, p), id: 'link-outside-repo', why: `a link to ${target}, outside the repo` })
        else if (real && !isInside(realRoot, real)) out.push({ file: rel(repoRoot, p), id: 'link-outside-repo', why: `a link that resolves to ${real}, outside the repo` })
      } else if (d.isDirectory()) {
        if (d.name === 'node_modules') { out.push({ file: rel(repoRoot, p), id: 'committed-node-modules', why: 'a node_modules directory is part of the checkout' }); continue }
        if (d.name === '.git' && dir === repoRoot) continue
        stack.push(p)
      } else if (!d.isFile()) {
        out.push({ file: rel(repoRoot, p), id: 'special-file', why: 'neither a regular file, a directory nor a link (FIFO, socket or device)' })
      }
    }
  }
  return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
}
const rel = (root, f) => path.relative(root, f) || '.'

// ── a committed dna config ────────────────────────────────────────────────────────────────
/** A `ds-lint.config.json` in runDir that would make dna write, or import, outside the repo:
 *  `[{ file, id, why }]`. Uses dna's own `ledgerOutside` (the same path rules dna applies) and
 *  dna's `path.join(root, cn.module)`. */
export function configProblems(runDir, repoRoot) {
  const file = path.join(runDir, 'ds-lint.config.json')
  if (!fs.existsSync(file) && !isLink(file)) return []
  const cfg = readJson(file, 1024 * 1024)
  const where = rel(repoRoot, file)
  if (!cfg || typeof cfg !== 'object') return [{ file: where, id: 'config-unreadable', why: 'ds-lint.config.json is not a regular JSON file' }]
  const out = []
  if (ledgerAllowsOutside(cfg) || cfg?.ledger?.allowOutside !== undefined) out.push({ file: where, id: 'ledger-allow-outside', why: 'sets ledger.allowOutside' })
  for (const f of ledgerOutside(runDir, cfg)) out.push({ file: where, id: 'ledger-outside', why: `"${f.key}" resolves to ${f.resolved}, outside the run directory` })
  for (const f of ledgerOutside(repoRoot, cfg)) out.push({ file: where, id: 'ledger-outside', why: `"${f.key}" resolves outside the repo` })
  if (cfg?.cn?.module !== undefined) {
    const m = cfg.cn.module
    if (typeof m !== 'string' || !isInside(runDir, path.join(runDir, m))) out.push({ file: where, id: 'cn-module-outside', why: `cn.module ${JSON.stringify(m)} is outside the run directory` })
  }
  return dedupe(out)
}
const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink() } catch { return false } }
const dedupe = (arr) => { const seen = new Set(); return arr.filter((x) => { const k = JSON.stringify(x); if (seen.has(k)) return false; seen.add(k); return true }) }

// ── the static screen ─────────────────────────────────────────────────────────────────────
// The ONE list of what makes a config unsafe to import (the README's "Safety" section lists
// the same ids; test/corpus-runner.test.mjs fails when the two disagree). Each pattern runs
// on the raw text of the file, comments included: a match is a reason not to run dna, so a
// false positive costs one skipped repo. This is a heuristic: a determined author can write
// code no pattern matches. The tree, config and install refusals, and the OS sandbox, are the
// hard lines.
export const SCREEN_PATTERNS = Object.freeze([
  { id: 'child-process', re: /\bchild_process\b/, why: 'child_process' },
  { id: 'exec-call', re: /\bexec(?:Sync|File|FileSync)?\s*\(/, why: 'exec( call' },
  { id: 'spawn-call', re: /\b(?:spawn|spawnSync|fork)\s*\(/, why: 'spawn( or fork( call' },
  { id: 'fetch-call', re: /\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b/, why: 'fetch( / XMLHttpRequest / WebSocket' },
  { id: 'network-module', re: /(?:\brequire\s*\(|\bfrom|\bimport\s*\(|\bimport)\s*['"`](?:node:)?(?:https?|http2|net|tls|dgram|dns|undici|node-fetch|axios)['"`]/, why: 'an http/https/net/tls/dns import' },
  { id: 'dangerous-module', re: /(?:\brequire\s*\(|\bfrom|\bimport\s*\(|\bimport)\s*['"`](?:node:)?(?:vm|worker_threads|cluster|inspector|fs\/promises)['"`]/, why: 'a vm/worker_threads/cluster/inspector/fs/promises import' },
  { id: 'module-loader', re: /\bcreateRequire\b|\bgetBuiltinModule\b|\bmodule\s*\.\s*require\b|\brequire\s*\.\s*(?:call|apply|bind)\b|\bReflect\s*\.\s*(?:apply|construct)\b|\bimport\s*\.\s*meta\s*\.\s*resolve\b/, why: 'createRequire / getBuiltinModule / module.require / Reflect.apply' },
  { id: 'global-index', re: /\b(?:globalThis|global|process|self|window)\s*\[/, why: 'globalThis[…] / process[…] (a computed global)' },
  { id: 'fs-write', re: /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|mkdir|mkdirSync|mkdtemp|mkdtempSync|rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync|cp|cpSync|symlink|symlinkSync|link|linkSync|chmod|chmodSync|chown|chownSync|truncate|truncateSync|utimes|utimesSync|outputFile|outputFileSync|openSync|writeSync|writev|writevSync)\s*\(/, why: 'an fs write call' },
  { id: 'eval-call', re: /\beval\s*\(/, why: 'eval(' },
  { id: 'new-function', re: /\bnew\s+Function\s*\(|\bFunction\s*\(\s*['"`]/, why: 'new Function(' },
  { id: 'dynamic-import', re: /\b(?:require|import)\s*\(\s*(?!['"][^'"]*['"]\s*\))[^)\s]/, why: 'require( or import( of a computed name' },
  { id: 'process-internals', re: /\bprocess\s*\.\s*(?:binding|_linkedBinding|dlopen|mainModule)\b|\bmodule\s*\.\s*constructor\b/, why: 'process.binding / dlopen / module.constructor' },
  { id: 'env-read', re: /\bprocess\s*\.\s*env\b(?!\s*\.\s*NODE_ENV\b)(?!\s*\[\s*['"]NODE_ENV['"]\s*\])|\b(?:Bun|Deno)\s*\.\s*env\b|\bloadEnv\s*\(/, why: 'a process.env read other than NODE_ENV' },
  { id: 'base64-blob', re: /[A-Za-z0-9+/]{200,}={0,2}|\batob\s*\(|['"]base64['"]/, why: 'a long base64 blob or base64 decoding' },
  { id: 'hex-blob', re: /(?:[0-9a-fA-F]{2}){100,}|(?:\\x[0-9a-fA-F]{2}){16,}|(?:\\u[0-9a-fA-F]{4}){16,}|\bfromCharCode\s*\(/, why: 'a long hex / escape blob or fromCharCode' },
  { id: 'minified', re: /^[^\n]{1500,}$/m, why: 'a line over 1500 characters (minified or obfuscated)' },
])

/** Config files the screen reads by name: dna's own theme-config test (THEME_CONFIG_FILE_RE,
 *  core/start-sources.mjs, so a name with a prefix before the theme-config suffix counts as dna counts it) plus the
 *  PostCSS and Vite configs. */
const OTHER_CONFIG_NAME = /^(?:postcss|vite)\.config\.[cm]?[jt]s$|^\.postcssrc\.[cm]?[jt]s$/
export const isScreenedConfigName = (name) => THEME_CONFIG_FILE_RE.test(name) || OTHER_CONFIG_NAME.test(name)
/** Files the screen reads as code. A config may also import `.json` (data, not read); any
 *  other target (`.node`, `.wasm`, …) is a finding. */
const CODE_EXT = /\.[cm]?[jt]sx?$/
const DATA_EXT = /\.json$/
const SCREEN_MAX_FILE = 512 * 1024
const SCREEN_MAX_ENTRIES = 300_000
const SKIP_DIRS = new Set(['node_modules', '.git'])

/** Patterns of `text` that match: `[{ id, why, line, excerpt }]`, in SCREEN_PATTERNS order. */
export function screenText(text) {
  const hits = []
  for (const p of SCREEN_PATTERNS) {
    const m = p.re.exec(text)
    if (!m) continue
    const line = text.slice(0, m.index).split('\n').length
    hits.push({ id: p.id, why: p.why, line, excerpt: m[0].slice(0, 80) })
  }
  return hits
}

/** The string specifiers a JS/TS file imports or requires; for a stylesheet, its
 *  @plugin/@config targets (`code`) and its @import targets (`css`). */
export function specifiersOf(text, file) {
  if (/\.css$/i.test(file)) {
    const code = [...text.matchAll(/@(?:plugin|config)\s+["']([^"']+)["']/g)].map((m) => m[1])
    const css = [...text.matchAll(/@import\s+(?:url\(\s*)?["']([^"']+)["']/g)].map((m) => m[1])
    return { code: [...new Set(code)], css: [...new Set(css)] }
  }
  const out = []
  for (const re of [/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g, /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g, /\b(?:import|export)\s[^'";]*?\bfrom\s*['"]([^'"]+)['"]/g, /\bimport\s*['"]([^'"]+)['"]/g]) for (const m of text.matchAll(re)) out.push(m[1])
  return { code: [...new Set(out)], css: [] }
}

const EXTS = ['.js', '.cjs', '.mjs', '.ts', '.cts', '.mts', '.jsx', '.tsx', '.json']

/** The file a relative import names, as Node would find it: the file, the file plus an
 *  extension, a directory's package.json `exports`/`main`, or its index file. null when none. */
export function resolveRelative(spec, fromFile) {
  const base = path.resolve(path.dirname(fromFile), spec)
  const isFile = (p) => { try { const st = fs.lstatSync(p); return st.isFile() || st.isSymbolicLink() } catch { return false } }
  for (const t of [base, ...EXTS.map((e) => base + e)]) if (isFile(t)) return t
  let st
  try { st = fs.statSync(base) } catch { return null }
  if (!st.isDirectory()) return null
  const pj = readJson(path.join(base, 'package.json'), 1024 * 1024)
  if (pj) {
    const entry = exportsEntry(pj.exports) ?? (typeof pj.main === 'string' ? pj.main : null)
    if (entry) {
      const p = path.resolve(base, entry)
      for (const t of [p, ...EXTS.map((e) => p + e), ...['index.js', 'index.cjs', 'index.mjs'].map((i) => path.join(p, i))]) if (isFile(t)) return t
      return null
    }
  }
  for (const i of ['index.js', 'index.cjs', 'index.mjs', 'index.ts', 'index.json']) if (isFile(path.join(base, i))) return path.join(base, i)
  return null
}
function exportsEntry(x, depth = 0) {
  if (depth > 5 || x == null) return null
  if (typeof x === 'string') return x
  if (Array.isArray(x)) { for (const v of x) { const r = exportsEntry(v, depth + 1); if (r) return r } return null }
  if (typeof x === 'object') {
    if ('.' in x) return exportsEntry(x['.'], depth + 1)
    for (const k of ['require', 'node', 'import', 'default']) if (k in x) { const r = exportsEntry(x[k], depth + 1); if (r) return r }
  }
  return null
}
function resolveCss(spec, fromFile) {
  const base = path.resolve(path.dirname(fromFile), spec)
  for (const t of [base, `${base}.css`]) { try { if (fs.lstatSync(t).isFile()) return t } catch { /* next */ } }
  return null
}

/**
 * Screen `runDir` (inside `repoRoot`) before dna runs on it. Reads files as text only — it
 * never imports, requires or evaluates anything. Returns `{ safe, findings, screened }`:
 * `findings` is `[{ file, id, why, line, excerpt }]` (file relative to repoRoot), `screened`
 * the files read.
 *
 * What is read (test/corpus/README.md "The static screen"):
 *   - every file under runDir whose name is a screened config name (node_modules and .git
 *     skipped, links to directories not followed), and those in each directory from runDir
 *     up to repoRoot;
 *   - the theme configs a committed ds-lint.config.json's `tokenSources` names (expanded by
 *     dna's own `expandGlobs`), and its `cn.module`;
 *   - recursively, every file those import or require, and every @plugin/@config target of a
 *     stylesheet under runDir or reached from one by @import;
 *   - with `resolveBare` (after the install), a bare specifier that resolves to a file inside
 *     the repo outside any node_modules (a workspace package).
 * A relative import that does not resolve, one that leaves the repo, one of a file that is not
 * code or JSON, a screened file that is a link, too large or unreadable: each is a finding.
 */
export function screenRepo(runDir, repoRoot, { resolveBare = false } = {}) {
  const findings = []
  const screened = []
  const seen = new Set()
  const queue = []
  const add = (f) => { if (!seen.has(f)) { seen.add(f); queue.push(f) } }
  const flag = (file, id, why) => findings.push({ file: rel(repoRoot, file), id, why, line: null, excerpt: null })
  // #516 (k): lstat plus inside-root. Before the screen lists a directory or reads a file, the
  // path with every link on the way resolved (realpath reads link targets, never a file's
  // contents) must stay inside the repo; otherwise it is a finding and nothing is read. The
  // install can add links after the tree walk, so the second screen meets links the first did not.
  const realRoot = realOr(repoRoot)
  const staysInside = (p) => isInside(realRoot, realPlace(p))
  const outside = (p, what) => { flag(p, 'link-outside-repo', `${what} through a link that leads out of the repo; not read`) }

  // 1. config files under runDir, and the stylesheets
  let entries = 0
  const cssQueue = []
  const cssSeen = new Set()
  const addCss = (f) => { if (!cssSeen.has(f)) { cssSeen.add(f); cssQueue.push(f) } }
  const walk = (dir) => {
    if (!staysInside(dir)) { outside(dir, 'a directory reached'); return }
    let list
    try { list = fs.readdirSync(dir, { withFileTypes: true }) } catch (e) { flag(dir, 'unreadable', `directory not readable (${e.code})`); return }
    list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const d of list) {
      if (++entries > SCREEN_MAX_ENTRIES) return
      const p = path.join(dir, d.name)
      if (d.isDirectory()) { if (!SKIP_DIRS.has(d.name)) walk(p) }
      else if (isScreenedConfigName(d.name)) add(p) // a link too: the read below flags it
      else if (d.isFile() && /\.css$/i.test(d.name)) addCss(p)
    }
  }
  walk(runDir)
  if (entries > SCREEN_MAX_ENTRIES) flag(runDir, 'too-many-files', `more than ${SCREEN_MAX_ENTRIES} entries; the screen could not read the whole tree`)
  // 2. configs in the directories above runDir, up to the repo root
  for (let d = path.dirname(runDir); isInside(repoRoot, d) && d !== runDir; d = path.dirname(d)) {
    if (!staysInside(d)) { outside(d, 'a directory reached'); break }
    let names = []
    try { names = fs.readdirSync(d) } catch { /* flagged when read */ }
    for (const n of names.sort()) if (isScreenedConfigName(n)) add(path.join(d, n))
    if (d === repoRoot) break
  }
  // 3. a committed lint config: its theme-config token sources and its cn module
  const cfgFile = path.join(runDir, 'ds-lint.config.json')
  const cfgInside = staysInside(cfgFile)
  if (!cfgInside) outside(cfgFile, 'ds-lint.config.json is reached')
  const cfg = cfgInside ? readJson(cfgFile, 1024 * 1024) : null
  if (cfg && Array.isArray(cfg.tokenSources)) {
    // the literal directory a pattern starts from is checked before expandGlobs lists it
    const sources = cfg.tokenSources.filter((s) => typeof s === 'string').filter((s) => {
      const start = path.join(runDir, splitGlob(s)[0]) // the exact directory expandGlobs lists
      if (staysInside(start)) return true
      outside(cfgFile, `tokenSources ${JSON.stringify(s)} is reached`)
      return false
    })
    let files = []
    try { files = expandGlobs(sources, runDir) } catch (e) { flag(runDir, 'unreadable', `tokenSources could not be expanded (${e.message})`) }
    for (const f of files) {
      if (!THEME_CONFIG_FILE_RE.test(f)) continue
      if (!isInside(repoRoot, path.resolve(f))) flag(cfgFile, 'import-outside-repo', `tokenSources names ${f}, outside the repo`)
      else add(path.resolve(f))
    }
  }
  if (cfg && typeof cfg?.cn?.module === 'string') add(path.join(runDir, cfg.cn.module))

  function followCode(spec, fromFile) {
    if (spec.startsWith('.') || spec.startsWith('/')) {
      const base = path.resolve(path.dirname(fromFile), spec)
      if (!isInside(repoRoot, base)) { flag(fromFile, 'import-outside-repo', `imports ${spec}, outside the repo`); return }
      if (!staysInside(base)) { outside(fromFile, `imports ${spec}, reached`); return } // resolveRelative would stat it and read its package.json
      const target = resolveRelative(spec, fromFile)
      if (!target) { flag(fromFile, 'unresolved-import', `imports ${spec}, which the screen cannot find`); return }
      if (!isInside(repoRoot, path.resolve(target))) { flag(fromFile, 'import-outside-repo', `imports ${spec}, outside the repo`); return }
      if (CODE_EXT.test(target)) add(path.resolve(target))
      else if (!DATA_EXT.test(target)) flag(fromFile, 'non-code-import', `imports ${spec} (${path.extname(target) || 'no extension'}), not JS/TS or JSON`)
      return
    }
    if (!resolveBare || spec.startsWith('node:')) return
    // Node's resolver reads package.json files on its way and, when nothing is found in the
    // repo, searches the directories above it and the global folders: it is called only when
    // the package it will land on is inside the repo (bareInRepo)
    if (!bareInRepo(spec, fromFile)) return
    let target
    try { target = createRequire(fromFile).resolve(spec) } catch { return }
    if (!path.isAbsolute(target)) return // a Node builtin
    let real
    try { real = fs.realpathSync(target) } catch { return }
    if (!isInside(realRoot, real) || path.relative(realRoot, real).split(path.sep).includes('node_modules')) return
    if (CODE_EXT.test(real)) add(real)
    else if (!DATA_EXT.test(real)) flag(fromFile, 'non-code-import', `imports ${spec} (${path.extname(real) || 'no extension'}), not JS/TS or JSON`)
  }

  /** Whether Node's resolution of the bare `spec` from `fromFile` stays inside the repo: the
   *  package scope (the nearest package.json, read for `imports` and self-reference) is in the
   *  repo, and for a package name, the nearest `node_modules/<name>` from fromFile up to the
   *  repo root exists, resolves (through its links) inside the repo, and either has `exports`
   *  (Node stops there) or holds the subpath asked for (otherwise Node searches upwards). */
  function bareInRepo(spec, fromFile) {
    const dirs = []
    for (let d = path.dirname(fromFile); isInside(repoRoot, d); d = path.dirname(d)) { dirs.push(d); if (d === repoRoot) break }
    const exists = (p) => { try { fs.lstatSync(p); return true } catch { return false } }
    const scope = dirs.find((d) => exists(path.join(d, 'package.json')))
    if (!scope || !staysInside(path.join(scope, 'package.json'))) return false
    if (spec.startsWith('#')) return true
    const parts = spec.split('/')
    const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
    const sub = parts.slice(spec.startsWith('@') ? 2 : 1).join('/')
    for (const d of dirs) {
      const pkg = path.join(d, 'node_modules', name)
      const asFile = !sub && EXTS.some((e) => exists(pkg + e))
      if (!exists(pkg) && !asFile) continue
      if (asFile) return EXTS.some((e) => exists(pkg + e) && staysInside(pkg + e))
      if (!staysInside(pkg)) return false
      if (!sub) return true
      const pj = readJson(path.join(pkg, 'package.json'), 4 * 1024 * 1024)
      if (pj && pj.exports != null) return true
      const full = path.join(pkg, sub)
      return [full, ...EXTS.map((e) => full + e)].some((p) => exists(p) && staysInside(p))
    }
    return false
  }

  // 4. stylesheets: @plugin/@config targets; @import followed to the stylesheets it names
  while (cssQueue.length) {
    const css = cssQueue.shift()
    if (!staysInside(path.dirname(css))) { outside(css, 'a stylesheet reached'); continue }
    const text = readRegular(css, SCREEN_MAX_FILE * 4)
    if (text == null) continue
    const { code, css: imports } = specifiersOf(text, css)
    for (const spec of code) followCode(spec, css)
    for (const spec of imports) {
      if (!(spec.startsWith('.') || spec.startsWith('/'))) continue // a package stylesheet
      const target = path.resolve(path.dirname(css), spec)
      if (!isInside(repoRoot, target)) { flag(css, 'import-outside-repo', `@import ${spec}, outside the repo`); continue }
      const f = resolveCss(spec, css)
      if (f) addCss(f)
    }
  }

  // 5. read every queued file as text, follow its imports
  while (queue.length) {
    const f = queue.shift()
    if (!staysInside(path.dirname(f))) { outside(f, 'a file reached'); continue }
    let st
    try { st = fs.lstatSync(f) } catch (e) { flag(f, 'unreadable', `not readable (${e.code})`); continue }
    if (st.isSymbolicLink()) { flag(f, 'linked-config', 'is a symbolic link; dna would import whatever it points at'); continue }
    if (!st.isFile()) { flag(f, 'unreadable', 'not a regular file'); continue }
    if (st.size > SCREEN_MAX_FILE) { flag(f, 'oversize', `${st.size} bytes, over the ${SCREEN_MAX_FILE}-byte screen limit`); continue }
    const text = readRegular(f, SCREEN_MAX_FILE)
    if (text == null) { flag(f, 'unreadable', 'not readable'); continue }
    screened.push(rel(repoRoot, f))
    for (const h of screenText(text)) findings.push({ file: rel(repoRoot, f), ...h })
    for (const spec of specifiersOf(text, f).code) followCode(spec, f)
  }

  // 6. #604 review — the packages dna itself imports from the project (DNA_PROJECT_PACKAGES):
  // `typescript` on every run, with or without --no-exec-config. One the install linked to the
  // repo's own code (a workspace package or a `file:` dependency of that name) would run that
  // code inside dna, so it is a finding no setting turns off (`repo-package`).
  if (resolveBare) {
    for (const name of DNA_PROJECT_PACKAGES) {
      for (let d = runDir; isInside(repoRoot, d); d = path.dirname(d)) {
        for (const p of ['', '.js', '.mjs', '.cjs', '.json', '.node'].map((e) => path.join(d, 'node_modules', name + e))) {
          if (!lexists(p)) continue
          if (!staysInside(p)) { outside(p, `the ${name} dna imports is reached`); continue }
          const r = path.relative(realRoot, realOr(p))
          if (!r.split(path.sep).includes('node_modules')) flag(p, 'repo-package', `resolves to ${r || '.'}, the repo's own code, not an installed package; dna imports ${name} from the project on every run, with or without --no-exec-config`)
        }
        if (d === repoRoot) break
      }
    }
  }
  return { safe: findings.length === 0, findings, screened: screened.sort() }
}

/** #604 review — the packages dna imports from the project it checks, found as Node finds them
 *  from the project root: `typescript` (core/ts-capability.mjs, on every run, config execution
 *  on or off), `tailwindcss` and `tailwind-merge` (core/utility-classes.mjs, with it on). */
export const DNA_PROJECT_PACKAGES = Object.freeze(['typescript', 'tailwindcss', 'tailwind-merge'])

/**
 * #604 — the screen findings that only matter when dna runs the project's config code: the
 * SCREEN_PATTERNS ids (what a config's text holds) and the import-following ones
 * (`unresolved-import`, `non-code-import`, `import-outside-repo`, `oversize`). dna run with
 * `--no-exec-config` imports no config at all (core/exec-config.mjs: not the Tailwind config, its
 * plugins, nor the cn helper, in no thread, worker or child), so a repo whose screen found only
 * these is run that way instead of being skipped. Everything else (a link that leads out of the
 * repo, a linked or unreadable config, a tree too large to screen) still makes it skipped-unsafe,
 * as do the tree and committed-config refusals, which come before the screen.
 */
export const EXEC_ONLY_SCREEN_IDS = Object.freeze([...SCREEN_PATTERNS.map((p) => p.id), 'unresolved-import', 'non-code-import', 'import-outside-repo', 'oversize'])
/** Whether every finding of a screen is EXEC_ONLY_SCREEN_IDS (and there is at least one). */
export const execOnlyScreen = (findings) => findings.length > 0 && findings.every((f) => EXEC_ONLY_SCREEN_IDS.includes(f.id))

// ── the install ───────────────────────────────────────────────────────────────────────────
/** The only variables a child sees. Every child gets the BASE keys; an install may add the
 *  per-package-manager keys named in `installCommand`, git the GIT_ENV_KEYS. Nothing is
 *  inherited from the shell. HOME is the repo's own, created empty (`repoContext`); the package
 *  managers' download stores are runner-owned directories OUTSIDE every HOME, named here, so a
 *  file planted in a HOME is never read by the next repo. */
export const STRIPPED_ENV_KEYS = Object.freeze(['PATH', 'HOME', 'TMPDIR', 'npm_config_ignore_scripts', 'npm_config_cache', 'COREPACK_HOME', 'COREPACK_ENABLE_DOWNLOAD_PROMPT'])
export const INSTALL_ENV_KEYS = Object.freeze(['YARN_ENABLE_SCRIPTS', 'YARN_IGNORE_PATH', 'YARN_ENABLE_TELEMETRY', 'YARN_CACHE_FOLDER', 'YARN_GLOBAL_FOLDER', 'XDG_RUNTIME_DIR', 'DO_NOT_TRACK', 'BUN_INSTALL'])
const GIT_ENV_KEYS = Object.freeze(['GIT_TERMINAL_PROMPT', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_GLOBAL', 'GIT_LFS_SKIP_SMUDGE'])

/** The runner-owned download stores (`<cache>/stores/…`): written by an install, never read as
 *  configuration, never writable by a dna step. */
export const storesOf = (cache) => ({ root: path.join(cache, 'stores'), npm: path.join(cache, 'stores', 'npm'), pnpm: path.join(cache, 'stores', 'pnpm'), yarn: path.join(cache, 'stores', 'yarn'), yarnGlobal: path.join(cache, 'stores', 'yarn-global'), bun: path.join(cache, 'stores', 'bun'), bunHome: path.join(cache, 'stores', 'bun-home') })

/** The environment every child runs under. `ctx.bin` is the cache's own bin directory (links
 *  to this node, npm and corepack; never bun, which a bun install runs by its absolute path,
 *  #604), so no directory of the user's PATH is visible. */
export function strippedEnv(ctx, tmp, extra = {}) {
  const env = {
    PATH: [ctx.bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(path.delimiter),
    HOME: ctx.home,
    TMPDIR: tmp,
    npm_config_ignore_scripts: 'true',
    npm_config_cache: storesOf(ctx.cache).npm,
    COREPACK_HOME: ctx.corepackHome,
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
  }
  for (const [k, v] of Object.entries(extra)) {
    if (!INSTALL_ENV_KEYS.includes(k) && !GIT_ENV_KEYS.includes(k)) throw new Error(`strippedEnv: ${k} is not an allowed variable`)
    env[k] = v
  }
  return env
}

/** The top-level entries of `dir`, read without following any link: `name`, `name/` for a
 *  directory, `name (link)` for a link; one note when `dir` itself is a link or not a
 *  directory. [] when it does not exist. */
export function listNoFollow(dir) {
  let st
  try { st = fs.lstatSync(dir) } catch { return [] }
  if (st.isSymbolicLink()) return ['(the directory itself was a link)']
  if (!st.isDirectory()) return ['(the directory itself was not a directory)']
  return fs.readdirSync(dir, { withFileTypes: true }).map((d) => (d.isSymbolicLink() ? `${d.name} (link)` : d.isDirectory() ? `${d.name}/` : d.name)).sort()
}

/**
 * Replace the repo's HOME with an empty directory, before every step: a second line behind the
 * per-repo HOME, so nothing one step left there (a `.npmrc`, a `.gitconfig`, …) is read by the
 * next. The whole directory is removed — `fs.rmSync` unlinks a link where it meets one and
 * never follows it, so a step that made `HOME/.config`, or HOME itself, a link to a directory
 * elsewhere gets the link removed and that directory untouched. Returns what was there
 * (`listNoFollow`), for the snapshot.
 */
export function resetHome(home) {
  const was = listNoFollow(home)
  fs.rmSync(home, { recursive: true, force: true })
  fs.mkdirSync(home, { recursive: true })
  return was
}

/** The text of `base/rel` when NO component of it, `base` included, is a link and the last is
 *  a regular file (readRegular); null otherwise. For files the runner reads, unsandboxed, from
 *  a directory a sandboxed step could write. */
export function readNoFollow(base, rel, max) {
  let p = base
  for (const part of ['', ...rel.split(/[\\/]/).filter(Boolean)]) {
    p = part ? path.join(p, part) : p
    let st
    try { st = fs.lstatSync(p) } catch { return null }
    if (st.isSymbolicLink()) return null
  }
  return readRegular(p, max)
}

/** Issue #541 — write `text` to `base/rel` without following a link: every part of the path from
 *  `base` down must exist and not be a link, and the file itself must be a regular file or absent.
 *  The text goes to a new file beside it (opened exclusively, so a link planted under that name
 *  fails the open) that is then renamed over it. true when written. */
export function writeNoFollow(base, rel, text) {
  const parts = rel.split(/[\\/]/).filter(Boolean)
  let p = base
  for (const part of ['', ...parts.slice(0, -1)]) {
    p = part ? path.join(p, part) : p
    let st
    try { st = fs.lstatSync(p) } catch { return false }
    if (st.isSymbolicLink() || !st.isDirectory()) return false
  }
  const file = path.join(p, parts[parts.length - 1])
  try { const st = fs.lstatSync(file); if (!st.isFile()) return false } catch (e) { if (e.code !== 'ENOENT') return false }
  const tmpFile = `${file}.dna-sweep-${process.pid}`
  try {
    const fd = fs.openSync(tmpFile, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o644)
    try { fs.writeSync(fd, text) } finally { fs.closeSync(fd) }
    fs.renameSync(tmpFile, file)
    return true
  } catch { try { if (!fs.lstatSync(tmpFile).isSymbolicLink()) fs.rmSync(tmpFile) } catch { /* none */ } return false }
}

/** Issue #541 — the config a sweep set's check reads: the config `dna start` wrote (`baseText`, null
 *  when there is none) with the set's `learn` and `nearMatch` keys merged over its own. null when
 *  the config is not one JSON object. */
export function sweepConfigText(baseText, set) {
  let base = {}
  if (baseText != null) { try { base = JSON.parse(baseText) } catch { return null } }
  if (!base || typeof base !== 'object' || Array.isArray(base)) return null
  const merged = { ...base }
  const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {})
  if (set.learn) merged.learn = { ...obj(base.learn), ...set.learn }
  if (set.nearMatch) merged.nearMatch = { ...obj(base.nearMatch), ...set.nearMatch }
  return JSON.stringify(merged, null, 2) + '\n'
}

/** Issue #541 — the sets of a `--sweep` file: `{ "sets": [{ "name", "learn"?, "nearMatch"?, "dna"? }] }`.
 *  `name` names the snapshot set `<label>+<name>`; `learn` and `nearMatch` are merged into the
 *  ds-lint config; `dna` is another bin/dna.mjs to run that set's check with (relative to the
 *  file). Throws on the first problem. */
export function readSweep(file) {
  const doc = readJson(file, 1024 * 1024)
  if (!doc || !Array.isArray(doc.sets) || !doc.sets.length) throw new Error(`--sweep ${file}: not a JSON object with a non-empty "sets" list`)
  const names = new Set()
  return doc.sets.map((s, i) => {
    const where = `--sweep ${file}: set ${i + 1}`
    if (!s || typeof s !== 'object' || typeof s.name !== 'string' || !/^[A-Za-z0-9._-]+$/.test(s.name)) throw new Error(`${where}: "name" must hold only letters, digits and . _ -`)
    if (names.has(s.name)) throw new Error(`${where}: the name ${s.name} is used twice`)
    names.add(s.name)
    for (const k of Object.keys(s)) if (!['name', 'learn', 'nearMatch', 'dna'].includes(k)) throw new Error(`${where}: unknown key "${k}"`)
    for (const k of ['learn', 'nearMatch']) if (s[k] != null && (typeof s[k] !== 'object' || Array.isArray(s[k]))) throw new Error(`${where}: "${k}" must be an object`)
    let dna = null
    if (s.dna != null) {
      if (typeof s.dna !== 'string') throw new Error(`${where}: "dna" must be a path`)
      dna = path.resolve(path.dirname(file), s.dna)
      if (!fs.existsSync(dna)) throw new Error(`${where}: "dna" ${dna} does not exist`)
    }
    return { name: s.name, ...(s.learn ? { learn: s.learn } : {}), ...(s.nearMatch ? { nearMatch: s.nearMatch } : {}), ...(dna ? { dna } : {}) }
  })
}

/** Hosts a lockfile may download a package from. */
export const REGISTRY_HOSTS = Object.freeze(['registry.npmjs.org', 'registry.yarnpkg.com'])
const LOCKFILES = Object.freeze([
  ['bun.lock', 'bun'], ['bun.lockb', 'bun'], ['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['package-lock.json', 'npm'], ['npm-shrinkwrap.json', 'npm'],
])
/** The only `packageManager` values corepack is allowed to act on: a name and an exact version
 *  (a URL or a range is refused before corepack runs). */
export const PACKAGE_MANAGER_RE = /^(npm|pnpm|yarn|bun)@\d+\.\d+\.\d+(-[\w.]+)?(\+sha\d+\.[0-9a-f]+)?$/
/** Scripts a package manager may run during an install or while building a local package. */
export const LIFECYCLE_SCRIPTS = Object.freeze(['preinstall', 'install', 'postinstall', 'prepare', 'preprepare', 'postprepare', 'prepack', 'postpack'])
const DEP_FIELDS = Object.freeze(['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'])

/** Where to install (the nearest directory from runDir up to repoRoot holding a lockfile, else
 *  one holding a package.json) and with what. `{ dir, pm, lockfile, berry, packageManager } | null`. */
export function detectInstall(runDir, repoRoot) {
  let pkgDir = null
  for (let d = runDir; ; d = path.dirname(d)) {
    const lock = LOCKFILES.find(([f]) => fs.existsSync(path.join(d, f)))
    if (lock) return describe(d, lock[0], lock[1], repoRoot)
    if (!pkgDir && fs.existsSync(path.join(d, 'package.json'))) pkgDir = d
    if (d === repoRoot || !isInside(repoRoot, path.dirname(d))) break
  }
  return pkgDir ? describe(pkgDir, null, 'npm') : null
}

function describe(dir, lockfile, pmFromLock, repoRoot = dir) {
  const pj = readJson(path.join(dir, 'package.json'), 4 * 1024 * 1024)
  const packageManager = typeof pj?.packageManager === 'string' ? pj.packageManager : pj?.packageManager != null ? String(pj.packageManager) : null
  let pm = pmFromLock
  const named = packageManager ? /^(npm|pnpm|yarn|bun)@/.exec(packageManager)?.[1] : null
  if (named) pm = named
  let berry = false
  if (pm === 'yarn') {
    const v = packageManager ? Number(/^yarn@(\d+)/.exec(packageManager)?.[1]) : NaN
    berry = Number.isFinite(v) ? v >= 2 : (fs.existsSync(path.join(dir, '.yarnrc.yml')) || /^__metadata:/m.test(safeRead(path.join(dir, 'yarn.lock'))))
  }
  // #516: with no packageManager, corepack would pick its newest pnpm; the runner picks the
  // pnpm major that wrote the lockfile instead (PNPM_FOR_LOCKFILE)
  let pnpm = null
  if (pm === 'pnpm' && packageManager == null && lockfile === 'pnpm-lock.yaml') {
    const lockfileVersion = pnpmLockfileVersion(readHead(path.join(dir, lockfile), repoRoot) ?? '')
    pnpm = { lockfileVersion, version: pnpmVersionFor(lockfileVersion) }
  }
  return { dir, pm, lockfile, berry, packageManager, pnpm }
}

function safeRead(f, max = 64 * 1024 * 1024) { return readRegular(f, max, 'latin1') ?? '' }

/** #516 — the first `bytes` of `file` (latin1), whatever the file's size: only when it is a
 *  regular file (lstat, not a link), its real path is inside `root`, and it opens without
 *  following a link (O_NOFOLLOW); null otherwise. pnpm writes `lockfileVersion` on the first
 *  line, so the head is enough, and a lockfile of any size is read the same way. */
export function readHead(file, root, bytes = 4096) {
  let st
  try { st = fs.lstatSync(file) } catch { return null }
  if (!st.isFile() || !isInside(realOr(root), realOr(file))) return null
  let fd
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
    const buf = Buffer.alloc(bytes)
    const n = fs.readSync(fd, buf, 0, bytes, 0)
    return buf.subarray(0, n).toString('latin1')
  } catch { return null } finally { if (fd !== undefined) fs.closeSync(fd) }
}

/**
 * #516 — the pnpm the runner runs for a `pnpm-lock.yaml` when package.json names no
 * `packageManager`: an exact version of the major that writes that lockfile version, so the
 * pick never depends on what corepack thinks is newest. `9.0` is written by pnpm 9 and every
 * later major; the runner reads it with pnpm 10 (which reads pnpm 9's lockfiles, and the
 * settings pnpm 10 repos keep in pnpm-workspace.yaml). A version not listed is an
 * `install-failed` (`pnpm-lockfile-version`), never a guess.
 */
export const PNPM_FOR_LOCKFILE = Object.freeze({ '5.3': '6.35.1', '5.4': '7.33.7', '6.0': '8.15.9', '9.0': '10.34.9' })
/** The `lockfileVersion` of a pnpm-lock.yaml's text (`'9.0'`, `5.4`, `6`) as a string, or null. */
export function pnpmLockfileVersion(text) {
  const m = /^lockfileVersion\s*:\s*['"]?([0-9][0-9.]*)['"]?\s*$/m.exec(String(text))
  if (!m) return null
  return /^\d+$/.test(m[1]) ? `${m[1]}.0` : m[1]
}
/** The exact pnpm version PNPM_FOR_LOCKFILE gives a lockfile version, or null. */
export const pnpmVersionFor = (lockfileVersion) => (lockfileVersion != null && Object.hasOwn(PNPM_FOR_LOCKFILE, lockfileVersion) ? PNPM_FOR_LOCKFILE[lockfileVersion] : null)

/** #516 — pnpm 12.0.0 to 12.8.1 (and the prereleases of 12.8.2) take their store operation
 *  locks in `/tmp/pnpm-store-operation-locks-<uid>` whatever XDG_RUNTIME_DIR and TMPDIR say, and
 *  the sandbox never lets an install write `/tmp`. For a requested pnpm in that range the runner
 *  runs this exact pnpm instead (it reads XDG_RUNTIME_DIR), recorded in the install step as
 *  `pmSubstituted`. Every other version runs as requested. */
export const PNPM_12_STORE_LOCK_FIX = '12.15.0'
/** `{ requested, used, reason: 'pnpm-12-store-lock' }` when `version` (`12.6.0`,
 *  `12.6.0+sha512.…`) is in 12.0.0–12.8.1 or a 12.8.2 prerelease; null otherwise. */
export function pnpmSubstitution(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)(-[\w.]+)?(?:\+.*)?$/.exec(String(version ?? ''))
  if (!m || Number(m[1]) !== 12) return null
  const minor = Number(m[2]), patch = Number(m[3])
  const below = minor < 8 || (minor === 8 && patch <= 1) || (minor === 8 && patch === 2 && !!m[4])
  return below ? { requested: String(version).replace(/\+.*$/, ''), used: PNPM_12_STORE_LOCK_FIX, reason: 'pnpm-12-store-lock' } : null
}

/** #516 — pnpm 12.8.2 and later take their store operation locks in `$XDG_RUNTIME_DIR` when that is a
 *  directory only the user may write, else in `/tmp`, which the sandbox does not let it write.
 *  The runner gives it this directory inside the repo's own tmp dir, created mode 0700 by
 *  runInstall. */
export const pnpmRuntimeDir = (tmp) => path.join(tmp, 'xdg-runtime')
/** #516 — the repo's own pnpm store, `<cache>/stores/pnpm/<slug>`: kept between runs, never
 *  shared with another repo. */
export const pnpmStoreOf = (ctx) => {
  const st = storesOf(ctx.cache ?? '/nonexistent')
  return ctx.slug ? path.join(st.pnpm, ctx.slug) : st.pnpm
}

/** #604 — the repo's own bun cache, `<cache>/stores/bun/<slug>`: kept between runs, never shared. */
export const bunStoreOf = (ctx) => {
  const st = storesOf(ctx.cache ?? '/nonexistent')
  return ctx.slug ? path.join(st.bun, ctx.slug) : st.bun
}
/** #623 — the repo's own BUN_INSTALL, `<cache>/stores/bun-home/<slug>`: anything bun would write
 *  to its global directory (~/.bun) lands inside the cache, never in a real HOME. */
export const bunHomeOf = (ctx) => {
  const st = storesOf(ctx.cache ?? '/nonexistent')
  return ctx.slug ? path.join(st.bunHome, ctx.slug) : st.bunHome
}

/** #623 — the one bun the runner runs: reviewed with this exact version (issue #623, a real
 *  bun 1.4.4 from Homebrew core). A different bun needs its own review pass before this moves. */
export const BUN_PINNED = '1.4.4'
/** #623 — the registry a bun install is told to use (`--registry`), over .npmrc, bunfig.toml and
 *  the environment: npm's, whatever the repo says. */
export const BUN_REGISTRY = 'https://registry.npmjs.org/'
/** #623 — the `bun.lock` lockfileVersion values and `bun.lockb` format versions the pinned bun
 *  writes or reads. bun 1.4.4 installs from a bun.lock of an unknown lockfileVersion without a
 *  word (observed, #623), so a higher one is refused [bun-upgrade-needed] before bun runs. */
export const BUN_LOCK_VERSIONS = Object.freeze([0, 1, 2])
export const BUN_LOCKB_FORMATS = Object.freeze([0, 1, 2, 3])

/** The argv and extra env of the install, scripts always off. `{ argv, env }`. `tmp` is the
 *  repo's tmp dir (its TMPDIR); pnpm's lock directory goes in it. bun (#604) is run by the
 *  absolute path the runner was given (`ctx.tools.bun`), never from a PATH; null without one. */
export function installCommand(plan, ctx, { tmp = null } = {}) {
  const frozen = !!plan.lockfile
  const st = storesOf(ctx.cache ?? '/nonexistent')
  switch (plan.pm) {
    case 'npm': return { argv: [ctx.tools.npm, frozen ? 'ci' : 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier', ...(frozen ? [] : ['--no-package-lock'])], env: {} }
    case 'pnpm': {
      const requested = plan.packageManager == null ? plan.pnpm?.version ?? null : /^pnpm@(.+)$/.exec(plan.packageManager)?.[1] ?? null
      const substituted = pnpmSubstitution(requested)
      const pnpm = substituted ? `pnpm@${substituted.used}` : plan.packageManager == null && plan.pnpm?.version ? `pnpm@${plan.pnpm.version}` : 'pnpm'
      // a substituted pnpm would otherwise refuse to run against the packageManager it is not (ERR_PNPM_BAD_PM_VERSION)
      return { argv: [ctx.tools.corepack, pnpm, 'install', ...(frozen ? ['--frozen-lockfile'] : []), '--ignore-scripts', '--ignore-pnpmfile', '--config.confirmModulesPurge=false', `--store-dir=${pnpmStoreOf(ctx)}`, ...(substituted ? ['--pm-on-fail=ignore'] : [])], env: tmp ? { XDG_RUNTIME_DIR: pnpmRuntimeDir(tmp) } : {}, ...(substituted ? { substituted } : {}) }
    }
    case 'yarn': return plan.berry
      ? { argv: [ctx.tools.corepack, 'yarn', 'install', ...(frozen ? ['--immutable'] : []), '--mode=skip-build'], env: { YARN_ENABLE_SCRIPTS: 'false', YARN_IGNORE_PATH: '1', YARN_ENABLE_TELEMETRY: '0', YARN_CACHE_FOLDER: st.yarn, YARN_GLOBAL_FOLDER: st.yarnGlobal } }
      : { argv: [ctx.tools.corepack, 'yarn', 'install', ...(frozen ? ['--frozen-lockfile'] : []), '--ignore-scripts', '--non-interactive'], env: { YARN_IGNORE_PATH: '1', YARN_CACHE_FOLDER: st.yarn } }
    // #604 — bun, scripts off, its own cache; runInstall sets every bunfig.toml and .env* file aside first.
    // #623 — reviewed with the real bun 1.4.4: --ignore-scripts stops every lifecycle script (the
    // project's, workspaces', file: dependencies' and trustedDependencies'), whatever .npmrc or
    // bunfig.toml say; --frozen-lockfile refuses a lockfile that does not match; no .env is loaded;
    // npm's registry over every setting; BUN_INSTALL inside the cache. Only `install`: never `x`/`run`.
    case 'bun': return ctx.tools?.bun
      ? { argv: [ctx.tools.bun, 'install', ...(frozen ? ['--frozen-lockfile'] : ['--no-save']), '--ignore-scripts', '--no-progress', '--no-env-file', `--registry=${BUN_REGISTRY}`, `--cache-dir=${bunStoreOf(ctx)}`], env: { DO_NOT_TRACK: '1', BUN_INSTALL: bunHomeOf(ctx) } }
      : null
    default: return null
  }
}

const unquote = (v) => String(v).trim().replace(/^["']|["']$/g, '')
const registryCheck = (m) => !isRegistryUrl(unquote(m[1]))
const registryWhy = (m) => `sets a registry other than npm's (${unquote(m[1])})`

/** Package-manager settings that would fetch from elsewhere, change how it trusts what it
 *  fetches, or run repo code during the install: one entry per rule. */
export const INSTALL_SCREEN = Object.freeze([
  { file: '.npmrc', re: /^\s*(?:@[^:\s]+:)?registry\s*=\s*(.+)$/gim, check: registryCheck, why: registryWhy, id: 'custom-registry' },
  { file: '.npmrc', re: /^\s*(node-options|script-shell|onload-script|git|shell|globalconfig|userconfig|prefix|global-pnpmfile|pnpmfile|init-module|proxy|https-proxy|http-proxy|noproxy|no-proxy|strict-ssl|cafile|ca|cert|key|replace-registry-host)\s*=/gim, check: () => true, why: (m) => `sets ${m[1]}`, id: 'pm-setting' },
  { file: '.yarnrc', re: /^\s*(?:"?@[^"\s]+:)?registry"?\s+(\S+)/gim, check: registryCheck, why: registryWhy, id: 'custom-registry' },
  { file: '.yarnrc', re: /^\s*"?(proxy|https-proxy|strict-ssl|cafile|ca|cert|key|yarn-path)"?\s/gim, check: (m) => m[1].toLowerCase() !== 'yarn-path', why: (m) => `sets ${m[1]}`, id: 'pm-setting' },
  { file: '.yarnrc.yml', re: /^\s*npmRegistryServer\s*:\s*(.+)$/gm, check: registryCheck, why: registryWhy, id: 'custom-registry' },
  { file: '.yarnrc.yml', re: /^\s*(plugins|unsafeHttpWhitelist|httpProxy|httpsProxy|enableStrictSsl|caFilePath|httpsCaFilePath|httpsCertFilePath|httpsKeyFilePath|networkSettings)\s*:/gm, check: () => true, why: (m) => `sets ${m[1]}`, id: 'pm-setting' },
  { file: '.yarnrc.yml', re: /^\s*(enableScripts)\s*:\s*["']?true\b/gm, check: () => true, why: (m) => `sets ${m[1]}: true`, id: 'pm-setting' },
  // #623 — a bunfig.toml key in any TOML form: bare, quoted, dotted (`install.registry =`), a table
  // (`[install.scopes]`, `[install.registry]`) or an inline table (`install = { registry = … }`).
  // Commented-out keys match too: refused, never guessed at
  { file: 'bunfig.toml', re: /(?:^|[\s.[{,"'])(registry|preload|scopes|cafile|ca)["']?\s*(?:=|\]|\.)/gm, check: () => true, why: (m) => `sets ${m[1]}`, id: 'pm-setting' },
  // #623 review: a quoted key may spell a name with \u / \U escapes ("\U00000073copes"), which bun
  // honours and no text screen can see through: any escape of that kind refuses the file
  { file: 'bunfig.toml', re: /\\[uU]/g, check: () => true, why: () => 'holds a \\u or \\U escape, which can spell any key', id: 'pm-setting' },
])

/**
 * #516 — every `install-failed` reason names why, as `[id]` before each part of it
 * (`refused: [git-dependency] pnpm-lock.yaml has a git dependency`), and the install step
 * carries the ids (`reasonIds`). The README's "The install" section lists the same ids.
 */
export const INSTALL_FAILURE_IDS = Object.freeze({
  'package-manager-spec': 'packageManager is not a name and an exact version',
  'custom-registry': 'a settings file names a registry other than npm\'s',
  'pm-setting': 'a settings file changes what is fetched, from where, how it is trusted, or runs repo code',
  'settings-unreadable': 'a settings file is not a regular file',
  'workspace-lifecycle-script': 'a workspace package declares a lifecycle script',
  'local-dependency-lifecycle-script': 'a file:/link:/portal: directory dependency declares a lifecycle script',
  'package-outside-repo': 'a workspace package or local dependency lies outside the repo',
  'package-unreadable': 'a workspace package or local dependency has a package.json the runner cannot read as plain JSON (a link, not a regular file, too large)',
  'git-dependency': 'a git dependency',
  'non-registry-host': 'a package from a host other than the npm registry (a CDN tarball)',
  'local-tarball': 'a local tarball',
  'exec-dependency': 'an exec: dependency',
  'patch-dependency': 'a patch: of a non-registry package',
  'lockfile-unreadable': 'the lockfile is not a regular file, or too large',
  'pnpm-lockfile-version': 'pnpm-lock.yaml has a lockfileVersion the runner knows no pnpm for',
  'bun-missing': 'the install needs bun, and the runner was given none (--bun <path>; never looked up on the PATH, #606) (status skipped-unsupported)',
  'bun-upgrade-needed': 'the repo needs a newer bun than the pinned one: packageManager names a newer bun, or the lockfile has a version the pinned bun does not know (the runner never upgrades bun, #623) (status skipped-unsupported)',
  'bun-lockfile': 'bun.lockb does not start with the bun lockfile header, or the pinned bun could not print it as text, or its print was cut at the output cap (#623)',
  'dependency-spec': 'a bun install\'s package.json spec is not on the allowlist (a plain range or tag, npm:<name>@<range>, workspace:, catalog:, file:/link: inside the repo) (#623)',
  'lockfile-spec': 'a bun lockfile entry is not on the allowlist (a plain version from npm\'s registry, npm:<name>@<version>, workspace: of a screened workspace, file:/link: inside the repo, root:) (#623)',
  'workspace-glob': 'a bun install\'s workspace pattern has a character the runner\'s expansion does not read the way bun does (braces, classes, extglobs), or workspaces is not a list of patterns (#623)',
  'workspace-unscreened': 'the bun lockfile lists a workspace the runner\'s screen never reached (#623)',
  'duplicate-key': 'a package.json of a bun install has the same key twice in one object (bun reads the first, the screen the last) (#623)',
  'bun-no-lockfile': 'packageManager names bun, and there is no bun.lock or bun.lockb to install from (#623)',
  'drop-dependency': 'a dependency corpus.json names in dropDependencies could not be dropped from the scratch copy',
  'corepack-missing': 'corepack is not available with this node',
  'no-install-command': 'no install command for this package manager',
  'install-error': 'the package manager exited with an error',
})
/** `[id] text`; throws on an id INSTALL_FAILURE_IDS does not list. */
export function namedReason(id, text) {
  if (!Object.hasOwn(INSTALL_FAILURE_IDS, id)) throw new Error(`namedReason: unknown id ${id}`)
  return `[${id}] ${text}`
}
/** The ids a reason string names, in order, once each. */
export const reasonIdsOf = (reason) => [...new Set([...String(reason ?? '').matchAll(/\[([a-z-]+)\]/g)].map((m) => m[1]).filter((id) => Object.hasOwn(INSTALL_FAILURE_IDS, id)))]
/** The id of a specProblem / lockfileSources text. */
const sourceId = (why) => (/allowlist does not take/.test(why) ? 'dependency-spec'
  : /git dependency|GitHub shorthand/.test(why) ? 'git-dependency'
  : /^an exec:/.test(why) ? 'exec-dependency'
    : /^a patch:/.test(why) ? 'patch-dependency'
      : /tarball/.test(why) ? 'local-tarball'
        : 'non-registry-host')

function isRegistryUrl(u) {
  try { const url = new URL(u); return url.protocol === 'https:' && REGISTRY_HOSTS.includes(url.hostname) } catch { return false }
}
const hostOf = (u) => { try { return new URL(u).host } catch { return String(u).slice(0, 60) } }
const TARBALL = /\.(?:tgz|tar\.gz|tar)$/i

/** Why one dependency spec (`1.2.3`, `npm:x@1`, `github:a/b`, `https://…`, `file:x.tgz`, …)
 *  is not from the npm registry, or null when it is (or is a local directory or workspace,
 *  whose scripts `lifecycleProblems` checks). */
export function specProblem(spec, { shorthand = false } = {}) {
  const s = String(spec).trim()
  if (/^(?:npm:|workspace:)/.test(s)) return null
  if (/^exec:/.test(s)) return 'an exec: dependency (yarn runs it to build the package)'
  if (/^(?:git\+|git:|github:|gitlab:|bitbucket:|gist:|ssh:)|\.git(?:#|$)|^git@/.test(s)) return 'a git dependency'
  if (/^https?:\/\//.test(s)) return isRegistryUrl(s) ? null : `a package from ${hostOf(s)}`
  if (/^(?:file:|link:|portal:)/.test(s)) return TARBALL.test(s.replace(/[#?].*$/, '')) ? `a local tarball (${s})` : null
  if (/^patch:/.test(s)) {
    let d = s
    try { d = decodeURIComponent(s) } catch { /* keep it encoded */ }
    return /exec:|https?:|git[+:@]|\.git\b/.test(d) ? `a patch: of a non-registry package (${s.slice(0, 80)})` : null
  }
  if (shorthand && /^[\w.-]+\/[\w.-]+(?:#.*)?$/.test(s)) return `a GitHub shorthand (${s})`
  if (TARBALL.test(s)) return `a tarball path (${s})`
  return null
}

/** Non-registry sources in a lockfile's text: git dependencies, tarballs from any host but
 *  REGISTRY_HOSTS, local tarballs, exec: packages. `[why]`. */
export function lockfileSources(text) {
  const out = new Set()
  const spec = (s, opts) => { const p = specProblem(s, opts); if (p) out.add(p) }
  if (/\bgit\+(?:ssh|https?|file):\/\/|\bgit:\/\/|\bgit@[\w.-]+:|["'\s]github:[\w-]+\//.test(text)) out.add('a git dependency')
  if (/\btype\s*:\s*['"]?git\b/.test(text)) out.add('a git dependency') // pnpm {repo, type: git}
  // npm: "resolved": "…"
  for (const m of text.matchAll(/"resolved"\s*:\s*"([^"]+)"/g)) { if (/^https?:/.test(m[1]) || /^(?:file:|git)/.test(m[1]) || TARBALL.test(m[1])) spec(m[1]) }
  // yarn classic: resolved "…"
  for (const m of text.matchAll(/\bresolved\s+"([^"]+)"/g)) spec(m[1])
  // pnpm: tarball: …
  for (const m of text.matchAll(/\btarball\s*:\s*['"]?([^\s'",}]+)/g)) spec(m[1])
  // yarn berry: resolution: "<name>@<spec>" (scoped names too)
  for (const m of text.matchAll(/\bresolution\s*:\s*"((?:@[^/"]+\/)?[^"@]+)@([^"]+)"/g)) spec(m[2])
  // bun.lock: "<key>": ["<name>@<spec>", …]
  for (const m of text.matchAll(/:\s*\[\s*"((?:@[^/"]+\/)?[^"@]+)@([^"]+)"/g)) spec(m[2])
  // #604 — bun.lock: the second element of a package entry is the registry it came from ("" = npm's)
  for (const m of text.matchAll(/:\s*\[\s*"(?:@[^/"]+\/)?[^"@]+@[^"]*"\s*,\s*"([^"]+)"/g)) { if (/^[a-z][a-z0-9+.-]*:/i.test(m[1]) && !isRegistryUrl(m[1])) out.add(`a package from ${hostOf(m[1])}`) }
  // yarn berry: exec: in a descriptor anywhere
  if (/["'@\s]exec:\S/.test(text)) out.add('an exec: dependency (yarn runs it to build the package)')
  return [...out].sort()
}

/** The globs of a repo's workspaces (package.json `workspaces`, pnpm-workspace.yaml). */
function workspaceGlobs(dir) {
  const pj = readJson(path.join(dir, 'package.json'), 4 * 1024 * 1024)
  const out = []
  const ws = Array.isArray(pj?.workspaces) ? pj.workspaces : Array.isArray(pj?.workspaces?.packages) ? pj.workspaces.packages : []
  out.push(...ws.filter((x) => typeof x === 'string'))
  const yaml = readRegular(path.join(dir, 'pnpm-workspace.yaml'), 1024 * 1024)
  if (yaml) {
    let inPackages = false
    for (const line of yaml.split('\n')) {
      if (/^packages\s*:/.test(line)) { inPackages = true; continue }
      if (inPackages && /^\S/.test(line)) inPackages = false
      const m = inPackages && /^\s*-\s*['"]?([^'"#]+?)['"]?\s*(?:#.*)?$/.exec(line)
      if (m) out.push(m[1].trim())
    }
  }
  return out.filter((g) => !g.startsWith('!'))
}

/** The directories a workspace glob names (`*` one level, `**` any depth, node_modules never).
 *  #604 review: as npm does, a link to a directory matches too (the walk then judges it by its
 *  real path, and the strip never writes through it), and a `..` or `.` part, or an absolute
 *  glob, is followed as written (the walk then finds it outside the repo): neither is passed
 *  over. `**` descends real directories only, so a cycle of links cannot loop. */
function expandWorkspace(root, glob) {
  const norm = glob.replace(/\\/g, '/')
  const segs = norm.replace(/^\.\//, '').split('/').filter(Boolean)
  const out = []
  const step = (dir, i) => {
    if (out.length > 5000) return
    if (i === segs.length) { out.push(dir); return }
    const seg = segs[i]
    if (seg === '**') {
      step(dir, i + 1)
      for (const d of subdirs(dir)) step(d, i)
      return
    }
    if (seg === '..' || seg === '.') { step(path.join(dir, seg), i + 1); return }
    if (!/[*?]/.test(seg)) { const p = path.join(dir, seg); if (subdirs(dir, { links: true }).includes(p)) step(p, i + 1); return }
    const re = new RegExp(`^${seg.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')}$`)
    for (const d of subdirs(dir, { links: true })) if (re.test(path.basename(d))) step(d, i + 1)
  }
  step(norm.startsWith('/') ? '/' : root, 0)
  return [...new Set(out)]
}
/** The subdirectories of `dir`, node_modules and .git never; with `links`, links to a directory too. */
function subdirs(dir, { links = false } = {}) {
  const isDir = (d) => d.isDirectory() || (links && d.isSymbolicLink() && (() => { try { return fs.statSync(path.join(dir, d.name)).isDirectory() } catch { return false } })())
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.name !== 'node_modules' && d.name !== '.git' && isDir(d)).map((d) => path.join(dir, d.name)) } catch { return [] }
}
const lexists = (p) => { try { fs.lstatSync(p); return true } catch { return false } }

/**
 * Packages whose lifecycle scripts a package manager runs even with scripts off (npm runs
 * `prepare` for workspace packages and for `file:` directory dependencies): every workspace
 * package, and every `file:`/`link:`/`portal:` directory dependency (in a package.json, or a
 * `"link": true` entry of package-lock.json), recursively. `[why]` for each that declares a
 * LIFECYCLE_SCRIPTS script or that lies outside the repo; also every non-registry dependency
 * spec they (and the install directory's package.json) declare, including `overrides` and
 * `resolutions`.
 */
export function packageProblems(plan, repoRoot, { strip = false } = {}) {
  const out = []
  const bun = needsBun(plan)
  // #623 review — for bun, an npm: alias whose version is not a plain registry range is refused too
  const specOf = bun ? bunSpecProblem : specProblem
  const screened = new Set()
  // the whole screened set first, so a file:/link: anywhere is judged against all of it (the invariant)
  const screenedAll = bun ? screenedPackageDirs(plan, repoRoot) : null
  walkPackages(plan, repoRoot, ({ dir, why, outside, unreadable, pj }) => {
    const where = rel(repoRoot, dir)
    if (!outside && !unreadable) screened.add(realOr(dir))
    if (outside) { out.push(namedReason('package-outside-repo', `${why ?? 'package'} ${where} is outside the repo`)); return }
    if (unreadable) { out.push(namedReason('package-unreadable', `${why ?? 'package'} ${where || '.'}: its package.json is a link, not a regular file, over 4 MB or not plain JSON, so the runner cannot read its scripts and dependencies`)); return }
    // #623 review — bun resolves the FIRST of two duplicate keys, JSON.parse (and so this screen)
    // keeps the last: for a bun install a package.json with a duplicate key anywhere is refused
    if (bun) {
      const dups = duplicateJsonKeys(readRegular(path.join(dir, 'package.json'), 4 * 1024 * 1024) ?? '')
      const bad = dups.find((d) => d.unparsed)
      if (bad) out.push(namedReason('duplicate-key', `${rel(repoRoot, path.join(dir, 'package.json'))} could not be scanned for duplicate keys (${bad.why}), so it is refused`))
      else if (dups.length) out.push(namedReason('duplicate-key', `${rel(repoRoot, path.join(dir, 'package.json'))} has a duplicate key (${dups.slice(0, 3).map((d) => `${d.path ? `${d.path}.` : ''}${d.key}`).join(', ')}${dups.length > 3 ? `, … ${dups.length} in all` : ''}): bun reads the first, the screen the last`))
    }
    if (why) {
      const scripts = lifecycleScriptsOf(pj)
      // #604 — with `strip`, a script the runner strips from the scratch copy before the install
      // (stripLifecycleScripts) is not a reason; runInstall re-checks without `strip` afterwards
      if (scripts.length && !(strip && strippable(repoRoot, dir))) out.push(namedReason(why === 'workspace package' ? 'workspace-lifecycle-script' : 'local-dependency-lifecycle-script', `${why} ${where} declares ${scripts.join(', ')} (npm 10 runs it during the install even with scripts off)`))
    }
    for (const field of DEP_FIELDS) {
      const deps = pj[field]
      if (!deps || typeof deps !== 'object') continue
      for (const [name, spec] of Object.entries(deps)) {
        if (typeof spec !== 'string') { if (bun && !Array.isArray(deps)) out.push(namedReason('non-registry-host', `${rel(repoRoot, path.join(dir, 'package.json'))} ${field}.${name} is not a string spec, which the runner cannot screen`)); continue }
        const p = specOf(spec, { shorthand: true, dir, repoRoot, screened: screenedAll })
        if (p) out.push(namedReason(sourceId(p), `${rel(repoRoot, path.join(dir, 'package.json'))} ${field}.${name} is ${p}`))
      }
    }
    for (const field of ['overrides', 'resolutions', 'pnpm']) {
      const walk = (x, keyPath) => {
        if (typeof x === 'string') { const p = specOf(x, { shorthand: true, dir, repoRoot, screened: screenedAll }); if (p) out.push(namedReason(sourceId(p), `${rel(repoRoot, path.join(dir, 'package.json'))} ${keyPath} is ${p}`)) }
        else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) walk(v, `${keyPath}.${k}`)
      }
      if (field === 'pnpm') walk(pj.pnpm?.overrides, 'pnpm.overrides')
      else walk(pj[field], field)
    }
    // #623 review — catalogs (bun, and npm-style `catalog:` specs): a `"catalog:"` dependency takes
    // its spec from here, and bun resolves and fetches a package.json dependency the lockfile lacks
    // before it fails --frozen-lockfile, so every catalog spec is screened like a dependency's
    for (const [obj, keyPath] of [[pj.catalog, 'catalog'], [pj.catalogs, 'catalogs'], [isPlainObj(pj.workspaces) ? pj.workspaces.catalog : null, 'workspaces.catalog'], [isPlainObj(pj.workspaces) ? pj.workspaces.catalogs : null, 'workspaces.catalogs']]) {
      const walk = (x, kp) => {
        if (typeof x === 'string') { const p = specOf(x, { shorthand: true, dir, repoRoot, screened: screenedAll }); if (p) out.push(namedReason(sourceId(p), `${rel(repoRoot, path.join(dir, 'package.json'))} ${kp} is ${p}`)) }
        else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) walk(v, `${kp}.${k}`)
      }
      walk(obj, keyPath)
    }
    // #623 review — bun expands braces, classes and extglobs in workspace patterns, which
    // expandWorkspace does not: a pattern it might mis-expand hides a package from every screen
    if (bun && why === null) out.push(...bunWorkspacePatternProblems(pj, rel(repoRoot, path.join(dir, 'package.json'))))
  })
  // #623 review — and a belt to those braces: every workspace a text bun.lock lists must be a
  // package the walk above screened (a bun.lockb's are checked from its print, bunLockbPrinted)
  if (bun && plan.lockfile === 'bun.lock') {
    const lf = path.join(plan.dir, plan.lockfile)
    const text = readRegular(lf, 256 * 1024 * 1024) ?? ''
    const ws = bunLockWorkspaces(text)
    if (ws == null) out.push(namedReason('lockfile-unreadable', `${rel(repoRoot, lf)} could not be read for its workspaces (not JSON with trailing commas), so it is refused`))
    else {
      out.push(...unscreenedWorkspaces(ws, plan, repoRoot, screened, rel(repoRoot, lf)))
      out.push(...bunLockEntryProblems(text, plan, repoRoot, screened, rel(repoRoot, lf)))
    }
  }
  return out
}

/**
 * #623 review — the ALLOWLIST for a text bun.lock's `"packages"` entries. Each entry must be a list
 * whose first element is `<name>@<spec>`, and the spec one of
 *   - a plain semver version (BUN_LOCK_VERSION_RE), with a registry element (the second) of `""`
 *     or npm's registry over https;
 *   - `npm:<name>@<plain version>`, under the same registry rule;
 *   - `workspace:<path>`, a workspace the screen read;
 *   - `file:<path>` / `link:<path>`, a directory inside the repo (not a tarball);
 *   - `root:`.
 * Anything else (a GitHub shorthand `owner/repo`, `host/owner/repo#ref`, a git or tarball url, a
 * local tarball, a shape the runner does not know) is `lockfile-spec`. The dependency maps inside an
 * entry's metadata and the workspaces' own maps get the package.json allowlist (bunSpecProblem).
 * `[reason]`; a text that is not JSON with trailing commas gives none (the caller refuses it).
 */
export const BUN_LOCK_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
export function bunLockEntryProblems(text, plan, repoRoot, screened, where) {
  let doc
  try { doc = JSON.parse(stripTrailingCommas(String(text))) } catch { return [] }
  const out = []
  const bad = (key, why) => out.push(namedReason('lockfile-spec', `${where} packages.${key} ${why}`))
  const packages = doc?.packages ?? {}
  if (!isPlainObj(packages)) return [namedReason('lockfile-spec', `${where} "packages" is not an object`)]
  const depMaps = (obj, kp) => {
    for (const f of DEP_FIELDS) {
      const m = obj?.[f]
      if (m == null) continue
      if (!isPlainObj(m)) { out.push(namedReason('lockfile-spec', `${where} ${kp}.${f} is not an object`)); continue }
      for (const [n, v] of Object.entries(m)) { const p = typeof v === 'string' ? bunSpecProblem(v, { shorthand: true, dir: plan.dir, repoRoot, screened }) : 'not a string spec'; if (p) out.push(namedReason('lockfile-spec', `${where} ${kp}.${f}.${n} is ${p}`)) }
    }
  }
  const registryOk = (r) => r === '' || (typeof r === 'string' && isRegistryUrl(r))
  for (const [key, e] of Object.entries(packages)) {
    if (!Array.isArray(e) || typeof e[0] !== 'string') { bad(key, 'is not a list starting with "<name>@<spec>"'); continue }
    const m = /^((?:@[^/@]+\/)?[^@/]+)@(.*)$/.exec(e[0])
    if (!m) { bad(key, `names ${JSON.stringify(e[0])}, not "<name>@<spec>"`); continue }
    const spec = m[2]
    let ok = false
    if (BUN_LOCK_VERSION_RE.test(spec)) ok = registryOk(e[1])
    else if (/^npm:(?:@[A-Za-z0-9._-]+\/)?[A-Za-z0-9._-]+@[^@]+$/.test(spec)) ok = BUN_LOCK_VERSION_RE.test(/@([^@]+)$/.exec(spec)[1]) && registryOk(e[1])
    else if (spec.startsWith('workspace:')) ok = screened.has(realOr(path.resolve(plan.dir, spec.slice('workspace:'.length))))
    else if (/^(?:file|link):/.test(spec)) ok = screenedLocalTarget(spec.replace(/^(?:file|link):/, ''), plan.dir, screened)
    else if (spec === 'root:') ok = true
    if (!ok) { bad(key, `is ${JSON.stringify(e[0])}${typeof e[1] === 'string' && e[1] ? ` from ${JSON.stringify(e[1])}` : ''}: not on bun's lockfile allowlist (a plain version from npm's registry, npm:<name>@<version>, workspace: of a screened workspace, file:/link: inside the repo, root:)`); continue }
    const meta = e.find((x, i) => i > 0 && isPlainObj(x))
    if (meta) depMaps(meta, `packages.${key}`)
  }
  if (isPlainObj(doc.workspaces)) for (const [w, obj] of Object.entries(doc.workspaces)) if (isPlainObj(obj)) depMaps(obj, `workspaces.${JSON.stringify(w)}`)
  return out
}

/** #623 review — the package directories the screen reads for `plan` (walkPackages), by real path. */
export function screenedPackageDirs(plan, repoRoot) {
  const out = new Set()
  walkPackages(plan, repoRoot, ({ dir, outside, unreadable }) => { if (!outside && !unreadable) out.add(realOr(dir)) })
  return out
}
/** #623 review — `[reason]` for each workspace path (relative to the install directory) that is not
 *  a package the screen read: `workspace-unscreened`. `""` is the install directory itself. */
export function unscreenedWorkspaces(paths, plan, repoRoot, screened, where) {
  const out = []
  for (const w of paths) {
    if (w === '' || w === '.') continue
    const d = path.resolve(plan.dir, w)
    if (!screened.has(realOr(d))) out.push(namedReason('workspace-unscreened', `${where} lists the workspace ${w}, which the runner's own workspace expansion did not reach, so its package.json was never screened`))
  }
  return out
}
/** #623 review — workspace patterns bun may expand differently from expandWorkspace: after an
 *  optional leading `!`, any character outside [A-Za-z0-9._@/*?-] (braces, classes, extglobs,
 *  backslashes) is refused, fail closed; so is a `workspaces` that is neither a list of strings
 *  nor an object whose `packages` is one. */
export function bunWorkspacePatternProblems(pj, where) {
  const ws = pj?.workspaces
  if (ws === undefined) return []
  const list = Array.isArray(ws) ? ws : isPlainObj(ws) ? (ws.packages === undefined ? [] : ws.packages) : null
  if (!Array.isArray(list) || list.some((g) => typeof g !== 'string')) return [namedReason('workspace-glob', `${where} workspaces is not a list of patterns the runner can read`)]
  return list.filter((g) => /[^A-Za-z0-9._@/*?-]/.test(g.replace(/^!/, ''))).map((g) => namedReason('workspace-glob', `${where} workspaces has the pattern ${JSON.stringify(g)}: bun expands braces, classes and extglobs the runner does not, so the packages it names cannot be screened`))
}
/** #623 review — the workspace paths of a text bun.lock (the keys of its "workspaces" object), or
 *  null when the text is not JSON once its trailing commas are dropped. */
export function bunLockWorkspaces(text) {
  let doc
  try { doc = JSON.parse(stripTrailingCommas(String(text))) } catch { return null }
  if (!isPlainObj(doc)) return null
  if (doc.workspaces === undefined) return []
  return isPlainObj(doc.workspaces) ? Object.keys(doc.workspaces) : null
}
/** A JSON-with-trailing-commas text as JSON: a `,` followed (past white space) by `}` or `]`,
 *  outside strings, is dropped. */
function stripTrailingCommas(t) {
  let o = ''
  for (let i = 0; i < t.length; i++) {
    const c = t[i]
    if (c === '"') { let j = i + 1; while (j < t.length && t[j] !== '"') j += t[j] === '\\' ? 2 : 1; o += t.slice(i, j + 1); i = j; continue }
    if (c === ',') { let j = i + 1; while (j < t.length && /\s/.test(t[j])) j++; if (t[j] === '}' || t[j] === ']') continue }
    o += c
  }
  return o
}
/**
 * #623 review — the bun path's ALLOWLIST for a package.json spec (dependencies of every kind,
 * overrides, resolutions, catalogs): `null` when the spec is one of
 *   - a plain semver range or dist-tag (BUN_RANGE_RE: no `/`, `:`, `#` or `@`; "" is `*`);
 *   - `npm:<name>` or `npm:<name>@<plain range>`;
 *   - `workspace:<range, *, ^ or ~>`;
 *   - `catalog:` or `catalog:<name>` (the catalogs' own entries pass through this same check);
 *   - `file:<path>` / `link:<path>` to a directory inside the repo (not a tarball);
 * else the reason it is refused. specProblem's reasons come first, so their ids stay as they were;
 * anything else is `dependency-spec`.
 */
export const BUN_RANGE_RE = /^[0-9A-Za-z.^~<>=|*+ \t-]*$/
/** #623 review — a plain range or tag bun cannot read as a path: BUN_RANGE_RE, and it starts with
 *  [0-9A-Za-z^<>=*] or with `~` then a digit, `v` or a space (bun 1.4.4 reads a spec starting with
 *  `.`, `/` or `~/` as a local path), or it is empty. */
export const bunRangeOk = (r) => BUN_RANGE_RE.test(r) && (r === '' || /^[0-9A-Za-z^<>=*]/.test(r) || /^~[0-9v ]/.test(r))
/** #623 review — THE INVARIANT: any package directory bun can read is in the screened set (the
 *  directories walkPackages read, by real path), or the install is refused. A `file:`/`link:` target
 *  passes only when it is one of `screened`; a `\` (bun reads it as a separator, path.resolve does
 *  not) or a control character never passes. */
export function screenedLocalTarget(target, dir, screened) {
  const t = String(target)
  if (t === '' || /[\\\u0000-\u001f\u007f]/.test(t) || TARBALL.test(t) || !screened) return false
  return screened.has(realOr(path.resolve(dir, t)))
}
export function bunSpecProblem(spec, opts = {}) {
  const s = String(spec).trim()
  const p = specProblem(s, opts)
  if (p) return p
  if (bunRangeOk(s)) return null
  const alias = /^npm:((?:@[A-Za-z0-9._-]+\/)?[A-Za-z0-9._-]+)(?:@(.*))?$/.exec(s)
  if (alias) return alias[2] == null || bunRangeOk(alias[2].trim()) ? null : `an npm: alias to a non-registry version (${s.slice(0, 80)})`
  if (/^workspace:[0-9A-Za-z.^~<>=|*+ -]*$/.test(s)) return null
  if (/^catalog:[A-Za-z0-9._-]*$/.test(s)) return null
  const local = /^(?:file|link):(.+)$/.exec(s)
  if (local && opts.dir && screenedLocalTarget(local[1], opts.dir, opts.screened)) return null
  return `a spec bun's allowlist does not take (${s.slice(0, 80)}): only a plain range or tag, npm:<name>@<range>, workspace:, catalog: and file:/link: to a package the screen read`
}

/** The packages a package manager installs from the repo itself, each once: the install
 *  directory (`why` null), every workspace package, every `file:`/`link:`/`portal:` directory
 *  dependency (recursively) and every `"link": true` entry of package-lock.json. `visit` gets
 *  `{ dir, why, outside: true }` for one outside the repo, `{ dir, why, unreadable: true }` for one
 *  whose package.json is there but cannot be read as plain JSON (#604 review), else
 *  `{ dir, why, pj }` (a directory with no package.json at all is passed over). */
function walkPackages(plan, repoRoot, visit) {
  const seen = new Set()
  const queue = [{ dir: plan.dir, why: null }]
  for (const g of workspaceGlobs(plan.dir)) for (const d of expandWorkspace(plan.dir, g)) queue.push({ dir: d, why: 'workspace package' })
  const lock = plan.lockfile ? safeRead(path.join(plan.dir, plan.lockfile)) : ''
  for (const m of lock.matchAll(/"resolved"\s*:\s*"([^"]+)"\s*,\s*"link"\s*:\s*true/g)) queue.push({ dir: path.resolve(plan.dir, m[1]), why: 'linked package (package-lock.json)' })
  while (queue.length) {
    const { dir, why } = queue.shift()
    const real = realOr(dir)
    if (seen.has(real)) continue
    seen.add(real)
    if (!isInside(realOr(repoRoot), real)) { visit({ dir, why, outside: true }); continue }
    const pj = readJson(path.join(dir, 'package.json'), 4 * 1024 * 1024)
    // #604 review: a package.json that is there but not readable here (a link, not a regular file,
    // over 4 MB, a BOM or not JSON) is one a package manager may still read and run scripts from:
    // it is named, never passed over. No package.json at all: no package manager installs it.
    if (!pj) { if (lexists(path.join(dir, 'package.json'))) visit({ dir, why, unreadable: true }); continue }
    visit({ dir, why, pj })
    for (const field of DEP_FIELDS) {
      const deps = pj[field]
      if (!deps || typeof deps !== 'object') continue
      for (const spec of Object.values(deps)) {
        if (typeof spec !== 'string' || specProblem(spec, { shorthand: true })) continue
        if (/^(?:file:|link:|portal:)/.test(spec)) queue.push({ dir: path.resolve(dir, spec.replace(/^(?:file:|link:|portal:)/, '')), why: `${spec.split(':')[0]}: dependency` })
      }
    }
  }
}

/**
 * #623 review — the keys that appear twice in one object of a JSON text, at any depth:
 * `[{ key, path }]` (`path` the dotted keys of the object holding it; keys compared decoded, so
 * `"a"` and `"\u0061"` are one key). A scan over the raw text that tracks strings and escapes. Fail
 * closed: a text it cannot follow gives `[{ unparsed: true, why }]`, which the caller refuses.
 */
export function duplicateJsonKeys(text) {
  const out = []
  const stack = [] // { obj: true, keys: Set, expectKey, path, lastKey } | { obj: false, path }
  const t = String(text)
  for (let i = 0; i < t.length; i++) {
    const c = t[i]
    const top = stack[stack.length - 1]
    if (c === '"') {
      let j = i + 1
      while (j < t.length && t[j] !== '"') j += t[j] === '\\' ? 2 : 1
      if (j >= t.length) return [{ unparsed: true, why: 'a string never ends' }]
      let str
      try { str = JSON.parse(t.slice(i, j + 1)) } catch { return [{ unparsed: true, why: 'a string is not valid JSON' }] }
      if (top?.obj && top.expectKey) {
        if (top.keys.has(str)) out.push({ key: str, path: top.path })
        top.keys.add(str)
        top.lastKey = str
        top.expectKey = false
      }
      i = j
    } else if (c === '{' || c === '[') {
      const path = top ? (top.obj ? (top.path ? `${top.path}.${top.lastKey}` : top.lastKey) : top.path) : ''
      stack.push(c === '{' ? { obj: true, keys: new Set(), expectKey: true, path, lastKey: null } : { obj: false, path })
    } else if (c === '}' || c === ']') { if (!stack.length || stack.pop().obj !== (c === '}')) return [{ unparsed: true, why: `an unmatched ${c}` }] }
    else if (c === ',' && top?.obj) top.expectKey = true
  }
  if (stack.length) return [{ unparsed: true, why: 'an object or list never ends' }]
  return out
}

const isPlainObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x)
const lifecycleScriptsOf = (pj) => (pj?.scripts && typeof pj.scripts === 'object' && !Array.isArray(pj.scripts) ? LIFECYCLE_SCRIPTS.filter((s) => Object.hasOwn(pj.scripts, s)) : [])
const relPosix = (root, p) => path.relative(root, p).split(path.sep).join('/')
/** Whether `dir`'s package.json can be rewritten without following a link: every part of the path
 *  from the repo root down is a real directory, and the file a regular one (readNoFollow). */
const strippable = (repoRoot, dir) => isInside(repoRoot, dir) && readNoFollow(repoRoot, relPosix(repoRoot, path.join(dir, 'package.json')), 4 * 1024 * 1024) != null

/** #604 — the workspace packages and local directory dependencies whose lifecycle scripts the
 *  runner strips from the scratch copy before the install: `[{ dir, why, scripts }]`. The install
 *  directory's own package.json is not among them (no package manager runs its scripts with
 *  scripts off, and no earlier rule refused it). */
export function lifecycleStrips(plan, repoRoot) {
  const out = []
  walkPackages(plan, repoRoot, ({ dir, why, outside, unreadable, pj }) => {
    if (outside || unreadable || !why) return
    const scripts = lifecycleScriptsOf(pj)
    if (scripts.length && strippable(repoRoot, dir)) out.push({ dir, why, scripts })
  })
  return out
}

/** The indentation of a JSON text (its first indented line), else two spaces. */
const jsonIndent = (text) => /^([ \t]+)"/m.exec(text)?.[1] ?? '  '
/** `value` as JSON in the layout of `text`: its indentation, and its final newline when it had one. */
const asJsonLike = (text, value) => JSON.stringify(value, null, jsonIndent(text)) + (/\r?\n$/.test(text) ? (text.endsWith('\r\n') ? '\r\n' : '\n') : '')

/** #604 — remove each listed package's lifecycle scripts (`scripts.<name>` for every
 *  LIFECYCLE_SCRIPTS name it declares) from its package.json in the scratch copy, read and written
 *  without following a link (readNoFollow, writeNoFollow). Nothing else in the file changes but its
 *  layout (re-serialised with its own indentation). `[{ file, scripts, ok }]`; a file not written
 *  keeps its scripts, so the strict re-check refuses the install. */
export function stripLifecycleScripts(list, repoRoot) {
  return list.map(({ dir, scripts }) => {
    const file = relPosix(repoRoot, path.join(dir, 'package.json'))
    const text = readNoFollow(repoRoot, file, 4 * 1024 * 1024)
    let pj = null
    try { pj = text == null ? null : JSON.parse(text) } catch { pj = null }
    if (!pj || !pj.scripts || typeof pj.scripts !== 'object') return { file, scripts, ok: false }
    for (const s of scripts) delete pj.scripts[s]
    return { file, scripts, ok: writeNoFollow(repoRoot, file, asJsonLike(text, pj)) }
  })
}

/** #604 — drop the dependencies `drops` (`[{ name, why }]`, from the corpus.json entry's
 *  `dropDependencies`) from the scratch copy before an npm install: from the install directory's
 *  package.json and from package-lock.json (v2 or v3: the root's entry, `node_modules/<name>`, and
 *  the v2 `dependencies` mirror). Refused, named (`drop-dependency`), when the install is not npm,
 *  the package.json does not declare it, another locked package depends on it or holds a nested
 *  copy of it, or a file cannot be read or written without following a link: dropping must never
 *  leave an install that fetches something else instead. Removing a dependency adds nothing to
 *  fetch, and installRefusal reads both files again afterwards.
 *  `{ dropped: [{ name, spec, why, files }], problems: ['[drop-dependency] …'] }`. */
export function dropDependencies(plan, repoRoot, drops) {
  const dropped = [], problems = []
  const bad = (text) => problems.push(namedReason('drop-dependency', text))
  if (!drops?.length) return { dropped, problems }
  const lockName = plan.lockfile
  if (plan.pm !== 'npm' || (lockName && !['package-lock.json', 'npm-shrinkwrap.json'].includes(lockName))) { bad(`dropDependencies is supported for npm installs only (this install is ${plan.pm}${lockName ? `, ${lockName}` : ''})`); return { dropped, problems } }
  const pjFile = relPosix(repoRoot, path.join(plan.dir, 'package.json'))
  const pjText = readNoFollow(repoRoot, pjFile, 4 * 1024 * 1024)
  let pj = null
  try { pj = pjText == null ? null : JSON.parse(pjText) } catch { pj = null }
  if (!pj || typeof pj !== 'object') { bad(`${pjFile} cannot be read without following a link, or is not JSON`); return { dropped, problems } }
  const lockFile = lockName ? relPosix(repoRoot, path.join(plan.dir, lockName)) : null
  const lockText = lockFile ? readNoFollow(repoRoot, lockFile, 256 * 1024 * 1024) : null
  let lock = null
  if (lockFile) {
    try { lock = lockText == null ? null : JSON.parse(lockText) } catch { lock = null }
    if (!lock || typeof lock !== 'object' || !lock.packages || typeof lock.packages !== 'object') { bad(`${lockFile} cannot be read without following a link, or has no "packages" map (lockfileVersion 2 or 3 is needed)`); return { dropped, problems } }
  }
  for (const { name, why } of drops) {
    const spec = DEP_FIELDS.map((f) => pj[f]?.[name]).find((x) => typeof x === 'string') ?? null
    if (spec == null) { bad(`${pjFile} declares no dependency ${name}`); continue }
    if (lock) {
      const key = `node_modules/${name}`
      const needs = Object.entries(lock.packages).filter(([k, e]) => k !== '' && k !== key && e && DEP_FIELDS.some((f) => e[f] && typeof e[f] === 'object' && Object.hasOwn(e[f], name))).map(([k]) => k || '(root)')
      const nested = Object.keys(lock.packages).filter((k) => k !== key && (k.endsWith(`/node_modules/${name}`)))
      if (needs.length) { bad(`${lockFile}: ${needs.slice(0, 3).join(', ')} depend${needs.length === 1 ? 's' : ''} on ${name}`); continue }
      if (nested.length) { bad(`${lockFile} holds another copy of ${name} (${nested.slice(0, 3).join(', ')})`); continue }
      for (const f of DEP_FIELDS) { if (lock.packages['']?.[f] && Object.hasOwn(lock.packages[''][f], name)) delete lock.packages[''][f][name] }
      delete lock.packages[key]
      if (lock.dependencies && typeof lock.dependencies === 'object') {
        if (Object.values(lock.dependencies).some((e) => e?.requires && Object.hasOwn(e.requires, name))) { bad(`${lockFile}: a package of its "dependencies" requires ${name}`); continue }
        delete lock.dependencies[name]
      }
    }
    for (const f of DEP_FIELDS) { if (pj[f] && typeof pj[f] === 'object' && Object.hasOwn(pj[f], name)) delete pj[f][name] }
    dropped.push({ name, spec, why, files: [pjFile, ...(lockFile ? [lockFile] : [])] })
  }
  if (problems.length) return { dropped: [], problems }
  if (!writeNoFollow(repoRoot, pjFile, asJsonLike(pjText, pj))) { bad(`${pjFile} could not be written without following a link`); return { dropped: [], problems } }
  if (lockFile && !writeNoFollow(repoRoot, lockFile, asJsonLike(lockText, lock))) { bad(`${lockFile} could not be written without following a link`); return { dropped: [], problems } }
  return { dropped, problems }
}

/** Why the install of `plan` is refused, or null: `['[id] why', …]` (INSTALL_FAILURE_IDS).
 *  Reads the settings files of the install directory and of the repo root, the packages
 *  (packageProblems) and the lockfile. */
export function installRefusal(plan, repoRoot, { strip = false } = {}) {
  const reasons = []
  if (plan.packageManager != null && !PACKAGE_MANAGER_RE.test(plan.packageManager)) reasons.push(namedReason('package-manager-spec', `packageManager ${JSON.stringify(plan.packageManager)} is not a name and an exact version`))
  for (const dir of needsBun(plan) ? settingsDirs(plan, repoRoot) : [...new Set([plan.dir, repoRoot])]) {
    for (const s of INSTALL_SCREEN) {
      const f = path.join(dir, s.file)
      if (!fs.existsSync(f) && !isLink(f)) continue
      const text = readRegular(f, 1024 * 1024)
      if (text == null) { reasons.push(namedReason('settings-unreadable', `${rel(repoRoot, f)} is not a regular file`)); continue }
      for (const m of text.matchAll(s.re)) if (s.check(m)) reasons.push(namedReason(s.id, `${rel(repoRoot, f)} ${s.why(m)}`))
    }
  }
  reasons.push(...packageProblems(plan, repoRoot, { strip }))
  if (plan.lockfile) {
    const lf = path.join(plan.dir, plan.lockfile)
    // #604 — a binary bun.lockb is read as bytes (bunLockbSources), never run
    const text = readRegular(lf, 256 * 1024 * 1024, plan.lockfile === 'bun.lockb' ? null : 'latin1')
    if (text == null) reasons.push(namedReason('lockfile-unreadable', `${rel(repoRoot, lf)} is not a regular file, or too large`))
    else if (plan.lockfile === 'bun.lockb') reasons.push(...bunLockbSources(text).map(({ id, why }) => namedReason(id, `${rel(repoRoot, lf)} ${why}`)))
    else for (const why of lockfileSources(text)) reasons.push(namedReason(sourceId(why), `${rel(repoRoot, lf)} has ${why}`))
  }
  return reasons.length ? [...new Set(reasons)] : null
}

/** #623 — the directories from the install directory up to the repo root, each once: for a bun
 *  install every settings file of each is screened (setAsideForBun moves the same ones' bunfig.toml
 *  and .env*). */
function settingsDirs(plan, repoRoot) {
  const out = []
  for (let d = plan.dir; isInside(repoRoot, d); d = path.dirname(d)) { out.push(d); if (d === repoRoot) break }
  return [...new Set([...out, repoRoot])]
}

/** #623 — why the pinned bun is too old for `plan`, or null: a `packageManager` naming a newer bun,
 *  a bun.lock whose lockfileVersion is missing or not in BUN_LOCK_VERSIONS, a bun.lockb whose
 *  format version (the 32-bit number after its header) is not in BUN_LOCKB_FORMATS. The runner
 *  never upgrades bun. */
export function bunUpgradeNeeded(plan, repoRoot, pinned = BUN_PINNED) {
  const m = /^bun@(\d+)\.(\d+)\.(\d+)/.exec(plan.packageManager ?? '')
  if (m && compareVersions(m.slice(1, 4).map(Number), pinned.split('.').map(Number)) > 0) return `packageManager ${plan.packageManager} names a newer bun than the pinned ${pinned}`
  if (plan.lockfile === 'bun.lock') {
    const head = readHead(path.join(plan.dir, plan.lockfile), repoRoot) ?? ''
    const v = /"lockfileVersion"\s*:\s*(\d+)/.exec(head)?.[1]
    if (v == null) return `${rel(repoRoot, path.join(plan.dir, plan.lockfile))} names no lockfileVersion in its first 4 KB`
    if (!BUN_LOCK_VERSIONS.includes(Number(v))) return `${rel(repoRoot, path.join(plan.dir, plan.lockfile))} has lockfileVersion ${v}, which bun ${pinned} does not know (it knows ${BUN_LOCK_VERSIONS.join(', ')})`
  }
  if (plan.lockfile === 'bun.lockb') {
    const head = readHead(path.join(plan.dir, plan.lockfile), repoRoot, BUN_LOCKB_HEADER.length + 4)
    if (head != null && head.length === BUN_LOCKB_HEADER.length + 4 && head.startsWith(BUN_LOCKB_HEADER)) {
      const f = Buffer.from(head.slice(BUN_LOCKB_HEADER.length), 'latin1').readUInt32LE(0)
      if (!BUN_LOCKB_FORMATS.includes(f)) return `${rel(repoRoot, path.join(plan.dir, plan.lockfile))} has format version ${f}, which bun ${pinned} does not know (it knows ${BUN_LOCKB_FORMATS.join(', ')})`
    }
  }
  return null
}
const compareVersions = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return 0 }

/** #604 — the header every binary bun.lockb starts with. */
export const BUN_LOCKB_HEADER = '#!/usr/bin/env bun\nbun-lockfile-format-v0\n'
/**
 * #604 — the sources a binary `bun.lockb` names, read as bytes (latin1), never run: `[{ id, why }]`.
 * A file without BUN_LOCKB_HEADER is `bun-lockfile`. Then, over the whole byte string (bun keeps
 * its strings in one buffer, end to end): every `http(s)://<host>` whose host is not one of
 * REGISTRY_HOSTS over https (`non-registry-host`), a git url or `github:`/`gitlab:`/`bitbucket:`
 * spec (`git-dependency`), a `file:`/`link:` tarball (`local-tarball`). A heuristic over bytes:
 * bun keeps a short string (8 bytes or less) inside the record that uses it, so a GitHub
 * dependency stored only as a short owner/repo pair has no url to find (README, "Not covered");
 * the package.json screen still sees a direct one.
 */
export function bunLockbSources(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'latin1')
  if (!b.subarray(0, BUN_LOCKB_HEADER.length).equals(Buffer.from(BUN_LOCKB_HEADER, 'latin1'))) return [{ id: 'bun-lockfile', why: 'does not start with the bun lockfile header' }]
  const text = b.toString('latin1')
  const out = new Map()
  for (const m of text.matchAll(/(https?):\/\/([A-Za-z0-9.-]*)/gi)) {
    const host = m[2].toLowerCase()
    if (m[1].toLowerCase() !== 'https' || !REGISTRY_HOSTS.includes(host)) out.set(`h:${host}`, { id: 'non-registry-host', why: `has a package from ${m[1].toLowerCase()}://${host || '(no host)'}` })
  }
  if (/git\+(?:ssh|https?|file):\/\/|git:\/\/|git@[\w.-]+:|github:|gitlab:|bitbucket:/i.test(text)) out.set('git', { id: 'git-dependency', why: 'has a git dependency' })
  if (/(?:file|link):[^\x00-\x20"]*?\.(?:tgz|tar\.gz|tar)\b/i.test(text)) out.set('tar', { id: 'local-tarball', why: 'has a local tarball' })
  return [...out.values()]
}

/**
 * #623 — the binary bun.lockb as the pinned bun prints it (yarn v1 text, `bun ./bun.lockb`), screened
 * with lockfileSources: the byte screen (bunLockbSources) cannot see a short string bun keeps inside
 * a record (a GitHub owner/repo of 8 bytes or less), the printed text names every resolution. Only a
 * copy of the lockfile is printed, alone in `<tmp>/bun-lockb-print` (no package.json, bunfig.toml,
 * .npmrc or .env beside it), under the repo's `bunPrint` sandbox profile: no network, writes inside
 * the repo's tmp dir only. `[reason]` ([] = nothing to refuse); a print that fails or is not a yarn
 * v1 lockfile is `bun-lockfile`.
 */
export async function bunLockbPrinted(plan, repoRoot, ctx, { tmp, timeoutMs = 60000 }) {
  const lf = path.join(plan.dir, plan.lockfile)
  const where = rel(repoRoot, lf)
  const bytes = readRegular(lf, 256 * 1024 * 1024, null)
  if (bytes == null) return [namedReason('lockfile-unreadable', `${where} is not a regular file, or too large`)]
  const box = path.join(tmp, 'bun-lockb-print')
  fs.rmSync(box, { recursive: true, force: true })
  fs.mkdirSync(box, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(box, 'bun.lockb'), bytes)
  let r
  try { r = await runProcess(ctx.tools.bun, ['./bun.lockb'], { cwd: box, env: strippedEnv(ctx, tmp, { DO_NOT_TRACK: '1', BUN_INSTALL: bunHomeOf(ctx) }), timeoutMs: Math.min(timeoutMs, 120000), sandbox: ctx.profiles?.bunPrint }) } finally { fs.rmSync(box, { recursive: true, force: true }) }
  if (r.truncated) return [namedReason('bun-lockfile', `bun ${BUN_PINNED} printed more of ${where} than the runner keeps (${OUTPUT_CAP / 1024 / 1024} MB): the print was cut, so it cannot be screened whole`)]
  if (r.timedOut || r.code !== 0 || !/^# yarn lockfile v1$/m.test(r.stdout)) return [namedReason('bun-lockfile', `bun ${BUN_PINNED} could not print ${where} as text (${r.timedOut ? 'timed out' : `exit ${r.code}`}${r.stderr || r.error ? `: ${lastLines(r.stderr || r.error, 1)}` : ''})`)]
  const reasons = lockfileSources(r.stdout).map((why) => namedReason(sourceId(why), `${where} (as bun prints it) has ${why}`))
  // #623 review — the ALLOWLIST for the print's `resolved` and `version` fields: npm's registry over
  // https, a plain version, `workspace:<path>` (checked below), `link:<path>` or a bare path to a
  // directory inside the repo (not a tarball); anything else is `lockfile-spec`
  // a bare path must be a directory that exists inside the repo (by its real path), so an
  // `owner/repo#ref` that only looks like a path is never taken for one
  const screenedPrint = screenedPackageDirs(plan, repoRoot)
  const local = (d) => !/[#:]/.test(d) && screenedLocalTarget(d, plan.dir, screenedPrint)
  for (const m of r.stdout.matchAll(/^\s+(resolved|version)\s+"([^"]*)"/gm)) {
    const v = m[2]
    const ok = isRegistryUrl(v) || (m[1] === 'version' && BUN_LOCK_VERSION_RE.test(v)) || /^workspace:/.test(v) || (/^link:/.test(v) && local(v.slice(5).replace(/^\.\//, ''))) || local(v)
    if (!ok) reasons.push(namedReason('lockfile-spec', `${where} (as bun prints it) has ${m[1]} ${JSON.stringify(v.slice(0, 120))}, not on bun's lockfile allowlist`))
  }
  // #623 review — every workspace the print names must be a package the screen read
  const ws = [...new Set([...r.stdout.matchAll(/^\s*resolved\s+"workspace:([^"]*)"/gm)].map((m) => m[1]))]
  reasons.push(...unscreenedWorkspaces(ws, plan, repoRoot, screenedPrint, `${where} (as bun prints it)`))
  return reasons
}

/** #516 — whether installing `plan` would need bun: a `bun.lock` / `bun.lockb`, or a
 *  `packageManager` naming bun. #604: bun installs it when the runner has a bun (#623: only an
 *  explicit `--bun <path>` to the pinned bun); without one the repo is `skipped-unsupported` [bun-missing]. */
export const needsBun = (plan) => plan.pm === 'bun' || /^bun\.lockb?$/.test(plan.lockfile ?? '')

/** #604 — the files bun reads as configuration by itself, set aside for the length of a bun
 *  install: `bunfig.toml` (its keys can be quoted, dotted or set in a table, so no text screen
 *  is reliable) and every `.env` / `.env.*` (bun loads them, and `BUN_CONFIG_REGISTRY`,
 *  `NPM_CONFIG_REGISTRY` and the proxy variables there change where it fetches from). */
export const BUN_SET_ASIDE_RE = /^(?:bunfig\.toml|\.env(?:\..*)?)$/

/** #604 — move every BUN_SET_ASIDE_RE entry of each directory from `plan.dir` up to the repo root
 *  into `<tmp>/bun-set-aside/<n>` (a rename moves a link itself, never what it points at).
 *  `[{ from, to, name }]` (from: root-relative). restoreSetAside puts them back. */
export function setAsideForBun(plan, repoRoot, tmp) {
  const out = []
  const box = path.join(tmp, 'bun-set-aside')
  for (let d = plan.dir; isInside(repoRoot, d); d = path.dirname(d)) {
    let names = []
    try { names = fs.readdirSync(d) } catch { names = [] }
    for (const n of names.filter((x) => BUN_SET_ASIDE_RE.test(x)).sort()) {
      const from = path.join(d, n)
      const to = path.join(box, String(out.length))
      fs.mkdirSync(box, { recursive: true, mode: 0o700 })
      fs.renameSync(from, to)
      out.push({ from, to, name: relPosix(repoRoot, from) })
    }
    if (d === repoRoot) break
  }
  return out
}
/** Put back what setAsideForBun moved, over anything the install left at that name (removed
 *  without following a link). The root-relative names that could not be put back. */
export function restoreSetAside(list) {
  const lost = []
  for (const { from, to, name } of list) {
    try {
      try { fs.lstatSync(from); fs.rmSync(from, { recursive: true, force: true }) } catch { /* nothing there */ }
      fs.renameSync(to, from)
    } catch { lost.push(name) }
  }
  return lost
}

/**
 * Install the dependencies of `runDir`, scripts off. Never retried, never retried with
 * scripts. `{ status: 'ok'|'none'|'failed'|'unsupported'|'timeout', reason?, reasonIds?, pm?, dir?, exit?, ms }`;
 * a `failed` reason names every cause (`[id] …`, INSTALL_FAILURE_IDS).
 *
 * #604, in this order, each recorded in the result:
 *   - `drop` (the corpus.json entry's `dropDependencies`): those dependencies are dropped from the
 *     scratch copy first (dropDependencies; `droppedDependencies`);
 *   - the refusal is read with the lifecycle scripts of workspace packages and local directory
 *     dependencies left out, since they are stripped next (lifecycleStrips, stripLifecycleScripts;
 *     `strippedScripts`); nothing is stripped when another reason refuses the install, and the
 *     refusal is read again in full after the strip (a script left in place still refuses it);
 *   - bun runs only when the runner has one (`ctx.tools.bun`), with every bunfig.toml and .env*
 *     file set aside while it runs (`setAside`).
 *   - #623: a repo that needs a newer bun than BUN_PINNED is `unsupported` [bun-upgrade-needed];
 *     a bun.lockb is also screened as the pinned bun prints it (bunLockbPrinted) before the install.
 */
export async function runInstall(runDir, repoRoot, ctx, { tmp, timeoutMs, drop = [] }) {
  const plan = detectInstall(runDir, repoRoot)
  if (!plan) return { status: 'none', reason: 'no package.json' }
  const where = rel(repoRoot, plan.dir)
  const base = { pm: plan.berry ? 'yarn-berry' : plan.pm, dir: where, lockfile: plan.lockfile, packageManager: plan.packageManager, ...(plan.pnpm ? { pnpm: plan.pnpm } : {}) }
  const failed = (id, text, extra = {}) => ({ status: 'failed', ...base, ...extra, reasonIds: [id], reason: namedReason(id, text) })
  const refusedWith = (list) => ({ status: 'failed', ...base, reasonIds: reasonIdsOf(list.join(' ')), reason: `refused: ${list.join('; ')}` })
  if (needsBun(plan)) {
    if (!ctx.tools?.bun) return { status: 'unsupported', ...base, reasonIds: ['bun-missing'], reason: namedReason('bun-missing', `the install needs bun (${plan.lockfile ?? `packageManager ${plan.packageManager}`}), and the runner has none: give one with --bun <path>, the pinned bun ${BUN_PINNED} (#606: bun is never looked up on the PATH)`) }
    if (plan.pm !== 'bun') return failed('no-install-command', `the lockfile is bun's (${plan.lockfile}) but packageManager names ${plan.packageManager}; the runner does not guess which to run`)
    // #623 review: with no lockfile bun resolves and fetches every dependency from the specs alone,
    // and even with one it fetches what package.json names before --frozen-lockfile fails
    if (!/^bun\.lockb?$/.test(plan.lockfile ?? '')) return failed('bun-no-lockfile', `packageManager ${plan.packageManager} names bun, and ${plan.dir === repoRoot ? 'the repo' : rel(repoRoot, plan.dir)} has no bun.lock or bun.lockb${plan.lockfile ? ` (only ${plan.lockfile})` : ''}: the runner installs with bun from a bun lockfile only`)
    const upgrade = bunUpgradeNeeded(plan, repoRoot)
    if (upgrade) return { status: 'unsupported', ...base, reasonIds: ['bun-upgrade-needed'], reason: namedReason('bun-upgrade-needed', `${upgrade}; the runner never upgrades or downloads bun (#623)`) }
  }
  if ((plan.pm === 'pnpm' || plan.pm === 'yarn') && !ctx.tools.corepack) return failed('corepack-missing', 'corepack is not available with this node')
  if (drop.length) {
    const d = dropDependencies(plan, repoRoot, drop)
    if (d.problems.length) return refusedWith(d.problems)
    base.droppedDependencies = d.dropped
    console.log(`ℹ ${ctx.slug ?? where}: dropped from the scratch copy before the install: ${d.dropped.map((x) => `${x.name} (${x.spec}; ${x.why})`).join(', ')}`)
  }
  const preview = installRefusal(plan, repoRoot, { strip: true })
  if (preview) return refusedWith(preview)
  const strips = lifecycleStrips(plan, repoRoot)
  if (strips.length) base.strippedScripts = stripLifecycleScripts(strips, repoRoot).map(({ file, scripts, ok }) => ({ file, scripts, ...(ok ? {} : { notWritten: true }) }))
  const refused = installRefusal(plan, repoRoot)
  if (refused) return refusedWith(refused)
  if (plan.pm === 'bun' && plan.lockfile === 'bun.lockb') {
    const printed = await bunLockbPrinted(plan, repoRoot, ctx, { tmp, timeoutMs })
    if (printed.length) return refusedWith(printed)
  }
  if (plan.pm === 'pnpm' && plan.pnpm && !plan.pnpm.version) return failed('pnpm-lockfile-version', `pnpm-lock.yaml lockfileVersion ${plan.pnpm.lockfileVersion ?? '(none)'} is not one the runner knows a pnpm for, and package.json names no packageManager`)
  const cmd = installCommand(plan, ctx, { tmp })
  if (!cmd) return failed('no-install-command', `no install command for ${plan.pm}`)
  if (cmd.substituted) {
    base.pmSubstituted = cmd.substituted
    console.log(`ℹ ${ctx.slug ?? where}: pnpm ${cmd.substituted.requested} runs as pnpm ${cmd.substituted.used} (${cmd.substituted.reason}: pnpm 12.0.0–12.8.1 locks its store in /tmp, which the sandbox does not let it write)`)
  }
  if (cmd.env.XDG_RUNTIME_DIR) { fs.mkdirSync(cmd.env.XDG_RUNTIME_DIR, { recursive: true, mode: 0o700 }); fs.chmodSync(cmd.env.XDG_RUNTIME_DIR, 0o700) }
  if (cmd.env.BUN_INSTALL) fs.mkdirSync(cmd.env.BUN_INSTALL, { recursive: true, mode: 0o700 })
  const aside = plan.pm === 'bun' ? setAsideForBun(plan, repoRoot, tmp) : []
  if (aside.length) base.setAside = aside.map((x) => x.name)
  let r
  try { r = await runProcess(cmd.argv[0], cmd.argv.slice(1), { cwd: plan.dir, env: strippedEnv(ctx, tmp, cmd.env), timeoutMs, sandbox: ctx.profiles?.install }) } finally {
    const lost = restoreSetAside(aside)
    if (lost.length) base.setAsideNotRestored = lost
  }
  if (r.timedOut) return { status: 'timeout', ...base, ms: r.ms, reason: `install did not finish within ${timeoutMs / 1000}s` }
  if (r.code !== 0) return failed('install-error', `${base.pm} install exited ${r.code}: ${lastLines(r.stderr || r.stdout || r.error || '', 3)}`, { exit: r.code, ms: r.ms })
  return { status: 'ok', ...base, exit: 0, ms: r.ms }
}

// ── the OS sandbox (macOS) ────────────────────────────────────────────────────────────────
export const SANDBOX_EXEC = '/usr/bin/sandbox-exec'

/** The sandbox profile text: reads allowed, writes only under `writable` (and the few device
 *  files a process needs), network denied unless `network`. */
export function sandboxProfile(writable, { network }) {
  for (const w of writable) if (/["\\\n]/.test(w)) throw new Error(`a sandbox path may not hold a quote, backslash or newline: ${w}`)
  const paths = [...new Set(writable.flatMap((w) => [w, realOr(w)]))]
  return [
    '(version 1)',
    '(allow default)',
    `(deny file-write* (require-not (require-any ${paths.map((p) => `(subpath "${p}")`).join(' ')} (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper") (literal "/dev/stdout") (literal "/dev/stderr") (regex #"^/dev/fd/"))))`,
    ...(network ? [] : ['(deny network*)']),
    '',
  ].join('\n')
}

/** Prove the sandbox works here: `{ kind }`, or `{ error }`. Nothing is written: every profile
 *  is passed inline (`sandbox-exec -p <text>`), so no profile file exists that a sandboxed
 *  step could rewrite for the next one. */
export function prepareSandbox(cache) {
  if (process.platform !== 'darwin') return { error: `no OS sandbox on ${process.platform} (the runner knows macOS sandbox-exec only)` }
  if (!fs.existsSync(SANDBOX_EXEC)) return { error: `${SANDBOX_EXEC} not found` }
  fs.mkdirSync(cache, { recursive: true })
  const probe = spawnSync(SANDBOX_EXEC, ['-p', sandboxProfile([cache], { network: false }), '/usr/bin/true'], { stdio: 'ignore', timeout: 10000 })
  if (probe.status !== 0) return { error: `sandbox-exec does not run here (exit ${probe.status}${probe.error ? `, ${probe.error.message}` : ''})` }
  return { kind: 'sandbox-exec' }
}

/**
 * One repo's directories, HOME and sandbox profiles. The writable set is the repo's own only:
 *   - git:     work/<slug>, tmp/<slug>                         (network: the clone)
 *   - install: work/<slug>, tmp/<slug>, home/<slug>, stores, corepack   (network: the registry)
 *   - dna:     work/<slug>, tmp/<slug>, home/<slug>             (no network)
 *   - bunPrint: tmp/<slug>                                     (no network; #623, bunLockbPrinted)
 * so `<cache>/bin`, `<cache>/snapshots`, the git HOME, other repos' directories, and (for dna)
 * the stores and corepack's package managers are read-only to every sandboxed step.
 */
export function repoContext(ctx, slug) {
  const work = path.join(ctx.cache, 'work', slug), tmp = path.join(ctx.cache, 'tmp', slug), home = path.join(ctx.cache, 'home', slug)
  const st = storesOf(ctx.cache)
  const profiles = ctx.sandbox ? {
    git: sandboxProfile([work, tmp], { network: true }),
    install: sandboxProfile([work, tmp, home, st.root, ctx.corepackHome], { network: true }),
    dna: sandboxProfile([work, tmp, home], { network: false }),
    bunPrint: sandboxProfile([tmp], { network: false }),
  } : null
  return { ...ctx, slug, work, tmp, home, profiles }
}

// ── processes ─────────────────────────────────────────────────────────────────────────────
const live = new Set() // process-group ids started and not yet reaped
const inFlight = new Set() // work and tmp dirs of the repos being run
let keepOnSignal = false
const OUTPUT_CAP = 64 * 1024 * 1024

/** Kill a whole process group. Returns true when something in it was still alive. */
export function killGroup(pgid, signal = 'SIGKILL') {
  try { process.kill(-pgid, 0) } catch { return false }
  try { process.kill(-pgid, signal) } catch { /* gone meanwhile */ }
  return true
}

/**
 * Run one command in its own process group, stdin closed, output captured; under the sandbox
 * profile `sandbox` when one is given. On timeout the group gets SIGTERM, then SIGKILL 2 s
 * later. After the command exits, whatever is left in its group is killed (`leftover: true`
 * says something was). `{ code, signal, stdout, stderr, ms, timedOut, leftover, error? }`.
 */
export function runProcess(cmd, args, { cwd, env, timeoutMs, sandbox = null, outputCap = OUTPUT_CAP }) {
  const cap = outputCap
  if (sandbox) { args = ['-p', sandbox, cmd, ...args]; cmd = SANDBOX_EXEC }
  return new Promise((done) => {
    let settled = false
    const resolve = (v) => { if (!settled) { settled = true; done(v) } }
    const t0 = Date.now()
    let child
    try { child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true, shell: false }) }
    catch (e) { resolve({ code: null, signal: null, stdout: '', stderr: '', ms: 0, timedOut: false, leftover: false, error: e.message }); return }
    const pgid = child.pid
    if (pgid) live.add(pgid)
    const out = [], err = []
    let outLen = 0, errLen = 0, timedOut = false, error = null, killTimer = null, truncated = false
    // #623 review: output past the cap is dropped, and the result says so (`truncated`)
    const keep = (list, len, b) => { if (len >= cap) { truncated = true; return 0 } const part = len + b.length > cap ? (truncated = true, b.subarray(0, cap - len)) : b; list.push(part); return part.length }
    child.stdout.on('data', (b) => { outLen += keep(out, outLen, b) })
    child.stderr.on('data', (b) => { errLen += keep(err, errLen, b) })
    const timer = setTimeout(() => {
      timedOut = true
      killGroup(pgid, 'SIGTERM')
      killTimer = setTimeout(() => killGroup(pgid, 'SIGKILL'), 2000)
    }, timeoutMs)
    child.on('error', (e) => {
      error = e.message
      if (!pgid) { clearTimeout(timer); resolve({ code: null, signal: null, stdout: '', stderr: '', ms: Date.now() - t0, timedOut: false, leftover: false, error }) }
    })
    child.on('close', (code, signal) => {
      clearTimeout(timer); clearTimeout(killTimer)
      const leftover = pgid ? killGroup(pgid, 'SIGKILL') : false
      if (pgid) live.delete(pgid)
      resolve({ code, signal, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), ms: Date.now() - t0, timedOut, leftover, ...(truncated ? { truncated: true } : {}), ...(error ? { error } : {}) })
    })
  })
}

/** Process groups this runner started that still have a live member (killed on the way). */
export function leftoverGroups() {
  const left = []
  for (const pgid of live) if (killGroup(pgid, 'SIGKILL')) left.push(pgid)
  return left
}

function onSignal(sig) {
  for (const pgid of live) killGroup(pgid, 'SIGKILL')
  if (!keepOnSignal) for (const d of inFlight) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* best effort */ } }
  process.exit(sig === 'SIGINT' ? 130 : 143)
}

const lastLines = (s, n) => String(s).trim().split('\n').slice(-n).join(' | ').slice(0, 600)

// ── git ───────────────────────────────────────────────────────────────────────────────────
const GIT_CFG = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.attributesFile=/dev/null', '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'submodule.recurse=false', '-c', 'advice.detachedHead=false', '-c', 'credential.helper=']

/** git's environment: a runner-owned HOME (`<cache>/git-home`, writable by no sandboxed step),
 *  no global or system config at all. */
export function gitEnv(ctx, tmp) {
  return { ...strippedEnv(ctx, tmp, { GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_LFS_SKIP_SMUDGE: '1' }), HOME: ctx.gitHome }
}

/** Run git for a repo (`rctx` from repoContext): hardened config, git HOME, under the repo's
 *  git sandbox profile when there is one. */
export function runGit(rctx, args, { cwd, timeoutMs }) {
  return runProcess(rctx.tools.git, [...GIT_CFG, ...args], { cwd: cwd ?? rctx.work, env: gitEnv(rctx, rctx.tmp), timeoutMs, sandbox: rctx.profiles?.git })
}

async function cloneAt(entry, dir, ctx, { timeoutMs }) {
  const git = (args, cwd) => runGit(ctx, args, { cwd, timeoutMs })
  let r
  for (let attempt = 1; attempt <= 2; attempt++) { // the network is flaky: the clone is tried twice
    fs.rmSync(dir, { recursive: true, force: true })
    // `ctx.unsafeLocalGit` (test/corpus-runner.test.mjs only, never the CLI or the environment)
    // lets the clone read a local fixture repo, so the git hardening is tested end to end offline
    r = await git([...(ctx.unsafeLocalGit ? ['-c', 'protocol.file.allow=always'] : []), 'clone', '--filter=blob:none', '--no-checkout', '--quiet', '--', entry.url, dir])
    if (r.code === 0 && !r.timedOut) break
  }
  if (r.timedOut) return { ok: false, timeout: true, reason: `clone did not finish within ${timeoutMs / 1000}s` }
  if (r.code !== 0) return { ok: false, reason: `git clone failed: ${lastLines(r.stderr || r.error || '', 2)}` }
  r = await git(['-C', dir, 'checkout', '--quiet', '--detach', entry.sha])
  if (r.code !== 0 && !r.timedOut) {
    await git(['-C', dir, 'fetch', '--quiet', '--filter=blob:none', 'origin', entry.sha])
    r = await git(['-C', dir, 'checkout', '--quiet', '--detach', entry.sha])
  }
  if (r.timedOut) return { ok: false, timeout: true, reason: `checkout did not finish within ${timeoutMs / 1000}s` }
  if (r.code !== 0) return { ok: false, reason: `git checkout ${entry.sha} failed: ${lastLines(r.stderr || r.error || '', 2)}` }
  const head = await git(['-C', dir, 'rev-parse', 'HEAD'])
  if (head.stdout.trim() !== entry.sha) return { ok: false, reason: `HEAD is ${head.stdout.trim()}, not the pinned ${entry.sha}` }
  return { ok: true }
}

// ── submodules (#516) ─────────────────────────────────────────────────────────────────────
/** Why a `.gitmodules` url is refused, or null. Allowed: a plain `https://` url with no user
 *  name or password, and a relative url (`./x`, `../x`), which git resolves against the https
 *  origin. Refused: `file://`, `ssh://`, `git@host:`, `git://`, a local path, anything else.
 *  `allowFile` is set only through `ctx.unsafeLocalGit` (test/corpus-installs.test.mjs), so the
 *  fetch can be tested offline against a local fixture. */
export function submoduleUrlProblem(url, { allowFile = false } = {}) {
  const raw = String(url ?? '')
  if (/[\s\x00-\x1f\x7f]/.test(raw) || raw === '') return `url ${JSON.stringify(raw.slice(0, 120))} holds whitespace or a control character, or is empty`
  const u = raw.trim()
  if (/^\.\.?\//.test(u) && !/[:\\]/.test(u)) return null
  if (allowFile && /^file:\/\/\//.test(u)) return null
  if (HTTPS_URL.test(u) && !/@/.test(u)) return null
  return `url ${JSON.stringify(u.slice(0, 120))} is not a plain https:// url (file://, ssh, git@ and git:// urls are refused)`
}

/** The `[key, value]` pairs of `git config --null --list` output. */
const configPairs = (text) => String(text).split('\0').filter(Boolean).map((e) => { const i = e.indexOf('\n'); return i < 0 ? [e, ''] : [e.slice(0, i), e.slice(i + 1)] })

/** Problems of a `.gitmodules`, read as `[key, value]` pairs: `[{ file, id, why }]`. Every url
 *  must pass submoduleUrlProblem; an `update` other than `checkout` or `none` (a `!command`,
 *  `merge`, `rebase`) is refused. */
export function submoduleProblems(pairs, opts = {}) {
  const out = []
  for (const [key, value] of pairs) {
    const m = /^submodule\.(.+)\.(url|update)$/.exec(key)
    if (!m) continue
    if (m[2] === 'url') { const p = submoduleUrlProblem(value, opts); if (p) out.push({ file: '.gitmodules', id: 'submodule-url', why: `submodule ${m[1]}: ${p}` }) }
    else if (!['checkout', 'none'].includes(String(value).trim())) out.push({ file: '.gitmodules', id: 'submodule-update', why: `submodule ${m[1]}: update = ${JSON.stringify(String(value).slice(0, 80))} (only checkout and none are allowed)` })
  }
  return out
}

/**
 * Fetch the submodules of a fresh checkout at the commits the pinned sha records, one level
 * deep: `git submodule update --init --depth 1`, through runGit (the hardened config and the
 * git sandbox profile; `protocol.file.allow=never`, https only). `.gitmodules` is read by git
 * itself (`config --file --no-includes`) and screened first (submoduleProblems).
 * `{ ok: true, fetched: [path] } | { ok: false, unsafe: [{ file, id, why }] } |
 *  { ok: false, reason, timeout? }`. No `.gitmodules`: `{ ok: true, fetched: [], none: true }`.
 */
export async function fetchSubmodules(repo, ctx, { timeoutMs }) {
  let st
  try { st = fs.lstatSync(path.join(repo, '.gitmodules')) } catch { return { ok: true, fetched: [], none: true } }
  if (!st.isFile()) return { ok: false, unsafe: [{ file: '.gitmodules', id: 'submodule-config', why: '.gitmodules is not a regular file' }] }
  const git = (args) => runGit(ctx, ['-c', `protocol.file.allow=${ctx.unsafeLocalGit ? 'always' : 'never'}`, '-C', repo, ...args], { cwd: repo, timeoutMs })
  const list = await git(['config', '--file', '.gitmodules', '--no-includes', '--null', '--list'])
  if (list.timedOut) return { ok: false, timeout: true, reason: `reading .gitmodules did not finish within ${timeoutMs / 1000}s` }
  if (list.code !== 0) return { ok: false, unsafe: [{ file: '.gitmodules', id: 'submodule-config', why: `git cannot read .gitmodules: ${lastLines(list.stderr || list.error || '', 1)}` }] }
  const pairs = configPairs(list.stdout)
  const problems = submoduleProblems(pairs, { allowFile: !!ctx.unsafeLocalGit })
  if (problems.length) return { ok: false, unsafe: problems }
  if (!pairs.some(([k]) => /^submodule\..+\.url$/.test(k))) return { ok: true, fetched: [] }
  const r = await git(['submodule', '--quiet', 'update', '--init', '--depth', '1'])
  if (r.timedOut) return { ok: false, timeout: true, reason: `git submodule update did not finish within ${timeoutMs / 1000}s` }
  if (r.code !== 0) return { ok: false, reason: `git submodule update failed: ${lastLines(r.stderr || r.error || '', 2)}` }
  // every submodule is checked out at the commit the superproject records (` <sha> <path>`)
  const status = await git(['submodule', 'status'])
  const lines = status.stdout.split('\n').filter(Boolean)
  const off = lines.filter((l) => !l.startsWith(' '))
  if (status.code !== 0 || off.length) return { ok: false, reason: `a submodule is not at its recorded commit: ${lastLines(off.join('\n') || status.stderr || '', 2)}` }
  return { ok: true, fetched: lines.map((l) => l.trim().split(/\s+/)[1]).filter(Boolean).sort() }
}

/** A local entry: a copy of the directory (node_modules left out), never the original. */
function copyLocal(src, dir) {
  let st
  try { st = fs.statSync(src) } catch { st = null }
  if (!st || !st.isDirectory()) return { ok: false, reason: `path ${src} is not a directory` }
  fs.rmSync(dir, { recursive: true, force: true })
  fs.cpSync(src, dir, { recursive: true, verbatimSymlinks: true, filter: (p) => path.basename(p) !== 'node_modules' })
  return { ok: true }
}

// ── corpus files ──────────────────────────────────────────────────────────────────────────
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const HTTPS_URL = /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/[A-Za-z0-9._~/-]+$/
const ENTRY_KEYS = new Set(['slug', 'url', 'sha', 'path', 'subdir', 'category', 'stack', 'slice', 'cssInJs', 'dropDependencies'])
/** An npm package name (scoped or not), as `dropDependencies` may name one. */
const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/

/** Read one corpus list (`{ repos: [...] }` or a bare array) and validate every entry. #607 —
 *  `practice`: the list of its practice section instead (`{ practice: { repos: [...] } }`). */
export function readCorpusFile(file, { practice = false } = {}) {
  const text = readRegular(file, 16 * 1024 * 1024)
  if (text == null) throw new Error(`${file}: not a regular file`)
  const raw = JSON.parse(text)
  if (practice) {
    const list = raw?.practice?.repos
    if (!Array.isArray(list)) throw new Error(`${file}: has no practice set (expected { "practice": { "repos": [...] } })`)
    return list.map((e, i) => validateEntry(e, `${path.basename(file)} practice entry ${i + 1}`, path.dirname(file)))
  }
  const list = Array.isArray(raw) ? raw : raw?.repos
  if (!Array.isArray(list)) throw new Error(`${file}: expected an array of repos, or { "repos": [...] }`)
  return list.map((e, i) => validateEntry(e, `${path.basename(file)} entry ${i + 1}`, path.dirname(file)))
}

export function validateEntry(e, where, baseDir) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) throw new Error(`${where}: not an object`)
  for (const k of Object.keys(e)) if (!ENTRY_KEYS.has(k)) throw new Error(`${where}: unknown key "${k}"`)
  if (typeof e.slug !== 'string' || !SLUG.test(e.slug) || e.slug === '.' || e.slug === '..') throw new Error(`${where}: slug must match ${SLUG}`)
  if ((e.url == null) === (e.path == null)) throw new Error(`${where} (${e.slug}): give exactly one of "url" or "path"`)
  const subdir = e.subdir == null ? '.' : e.subdir
  if (typeof subdir !== 'string' || path.isAbsolute(subdir) || subdir.split(/[\\/]/).includes('..')) throw new Error(`${where} (${e.slug}): subdir must be a relative path inside the repo`)
  const out = { slug: e.slug, subdir: path.posix.normalize(subdir.replace(/\\/g, '/')), category: String(e.category ?? (e.path != null ? 'local' : 'uncategorized')), stack: e.stack == null ? null : String(e.stack) }
  if (!/^[A-Za-z0-9._-]+$/.test(out.category)) throw new Error(`${where} (${e.slug}): category must be letters, digits, . _ -`)
  // #585 — the slice a repo is scored in (`--score … --slice`), and whether its styling is CSS-in-JS
  if (e.slice != null) { if (!SLICES.includes(e.slice)) throw new Error(`${where} (${e.slug}): slice must be one of ${SLICES.join(', ')}`); out.slice = e.slice }
  if (e.cssInJs != null) { if (typeof e.cssInJs !== 'boolean') throw new Error(`${where} (${e.slug}): cssInJs must be true or false`); out.cssInJs = e.cssInJs }
  // #604 — dependencies the runner drops from the scratch copy before an npm install, each with why
  if (e.dropDependencies != null) {
    const d = e.dropDependencies
    if (!Array.isArray(d) || !d.length || d.some((x) => !x || typeof x !== 'object' || Array.isArray(x) || Object.keys(x).some((k) => k !== 'name' && k !== 'why') || typeof x.name !== 'string' || !NPM_NAME.test(x.name) || typeof x.why !== 'string' || !x.why.trim())) throw new Error(`${where} (${e.slug}): dropDependencies must be a non-empty list of { "name": <npm package name>, "why": <reason> }`)
    if (new Set(d.map((x) => x.name)).size !== d.length) throw new Error(`${where} (${e.slug}): dropDependencies names a package twice`)
    out.dropDependencies = d.map((x) => ({ name: x.name, why: x.why.trim() }))
  }
  if (e.url != null) {
    if (typeof e.url !== 'string' || !HTTPS_URL.test(e.url) || /@/.test(e.url)) throw new Error(`${where} (${e.slug}): url must be a plain https:// url`)
    if (typeof e.sha !== 'string' || !/^[0-9a-f]{40}$/.test(e.sha)) throw new Error(`${where} (${e.slug}): sha must be 40 lowercase hex characters`)
    return { ...out, url: e.url, sha: e.sha }
  }
  if (typeof e.path !== 'string' || !e.path) throw new Error(`${where} (${e.slug}): path must be a string`)
  if (e.sha != null) throw new Error(`${where} (${e.slug}): a path entry has no sha`)
  const p = e.path.startsWith('~/') ? path.join(os.homedir(), e.path.slice(2)) : path.resolve(baseDir, e.path)
  return { ...out, path: p }
}

/** corpus.json plus the local list (when given and present); slugs and (url, subdir) unique.
 *  #607 — `practice`: the practice set of corpus.json instead, and never the local list. */
export function loadCorpus({ corpus = DEFAULT_CORPUS, local = DEFAULT_LOCAL, practice = false } = {}) {
  const entries = readCorpusFile(corpus, { practice })
  if (!practice && local && fs.existsSync(local)) entries.push(...readCorpusFile(local))
  const slugs = new Set(), keys = new Set()
  for (const e of entries) {
    if (slugs.has(e.slug)) throw new Error(`duplicate slug ${e.slug}`)
    slugs.add(e.slug)
    const key = e.url ? `${e.url.toLowerCase().replace(/\.git$/, '')}|${e.subdir}` : `${e.path}|${e.subdir}`
    if (keys.has(key)) throw new Error(`duplicate repo ${key.replace('|', ' subdir ')} (${e.slug})`)
    keys.add(key)
  }
  return entries
}

// ── normalisation ─────────────────────────────────────────────────────────────────────────
function variants(p) {
  if (!p) return []
  const out = new Set([p])
  try { out.add(fs.realpathSync(p)) } catch { /* gone */ }
  for (const v of [...out]) {
    if (v.startsWith('/private/')) out.add(v.slice('/private'.length))
    else if (/^\/(var|tmp)\//.test(v)) out.add('/private' + v)
  }
  return [...out]
}

/** Per-run names tools print: npm's debug log (`2026-11-02T06_11_42_123Z-debug-0.log`). */
const RUN_NAMES = [[/\d{4}-\d{2}-\d{2}T\d{2}_\d{2}_\d{2}_\d{3}Z-debug-\d+\.log/g, '<npm-debug-log>']]

/** A replacer of machine-specific paths, of the run's dates and of per-run file names.
 *  Longest path first. */
export function makeNormaliser(map, dates = []) {
  const pairs = []
  for (const [p, token] of map) for (const v of variants(p)) pairs.push([v, token])
  pairs.sort((a, b) => b[0].length - a[0].length)
  const ds = [...new Set(dates)]
  const str = (s) => {
    let t = s
    for (const [re, token] of RUN_NAMES) t = t.replace(re, token)
    for (const [v, token] of pairs) if (t.includes(v)) t = t.split(v).join(token)
    for (const d of ds) if (t.includes(d)) t = t.split(d).join('<date>')
    return t
  }
  const walk = (x) => (typeof x === 'string' ? str(x) : Array.isArray(x) ? x.map(walk) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)])) : x)
  return walk
}

const isoDate = (d) => d.toISOString().slice(0, 10)
const localDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// ── one repo ──────────────────────────────────────────────────────────────────────────────
const unsafeReason = (list) => list.map((f) => `${f.file}${f.line ? `:${f.line}` : ''} ${f.id} (${f.why})`).join('; ')

/** Run one corpus entry end to end; returns the snapshot (already written). `ctx.unsafeNoScreen`
 *  (set only by test/corpus-runner.test.mjs, never by the CLI or the environment) skips the
 *  pattern screen so the sandbox test can show the OS sandbox holding on its own. */
export async function runEntry(entry, rootCtx) {
  const t0 = Date.now()
  const started = new Date()
  const ctx = repoContext(rootCtx, entry.slug)
  const { work, tmp, home } = ctx
  const repo = path.join(work, 'repo')
  for (const d of [work, tmp, home]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }) } // HOME starts empty
  for (const d of [...new Set([work, tmp, home])]) inFlight.add(d)
  const homeReset = {}
  const reset = (step) => { const r = resetHome(home); if (r.length) homeReset[step] = r }
  const snap = {
    schema: 1, slug: entry.slug, category: entry.category, stack: entry.stack, label: ctx.label, engine: ctx.engine ?? 'old',
    source: entry.url ? { url: entry.url, sha: entry.sha, subdir: entry.subdir } : { path: '<source>', subdir: entry.subdir },
    status: 'ok', reason: null, versions: ctx.versions, sandbox: ctx.sandbox?.kind ?? 'none', steps: {}, tree: null, screen: null, coverage: null, check: null, identity: null, doctor: null, start: null, timing: {},
  }
  const steps = snap.steps
  const sweepRuns = []
  const unsafe = (reason) => { snap.status = 'skipped-unsafe'; snap.reason = reason; return finish() }
  const finish = () => {
    const ended = new Date()
    snap.timing.totalMs = Date.now() - t0
    if (Object.keys(homeReset).length) snap.homeReset = homeReset
    const norm = makeNormaliser([[repo, '<repo>'], [entry.path, '<source>'], [ctx.cache, '<cache>'], [PKG_DIR, '<dna>'], [path.dirname(ctx.dna), '<dna-bin>'], [os.homedir(), '<home>'], [os.tmpdir(), '<tmp>']], [isoDate(started), localDate(started), isoDate(ended), localDate(ended)])
    const out = norm(snap)
    if (ctx.snapshots) writeJson(path.join(ctx.snapshots, `${entry.slug}.json`), out)
    // #541 — one more snapshot per sweep set, in its own set `<label>+<name>`: the base snapshot
    // with that set's check in place of the base check; a repo that never reached the sweep (unsafe,
    // not cloned, timed out) is the base snapshot in every set, so each set scores the same repos
    const sweepSnapshots = (ctx.sweep ?? []).map((set) => {
      const r = sweepRuns.find((x) => x.sweep.name === set.name)
      const s = r
        ? { ...snap, label: r.label, sweep: r.sweep, check: r.check, coverage: r.coverage, steps: { ...steps, check: r.step }, timing: { ...snap.timing, checkMs: r.ms } }
        : { ...snap, label: `${ctx.label}+${set.name}`, sweep: { name: set.name, notRun: 'the repo did not reach the sweep' } }
      const o = norm(s)
      if (ctx.snapshots) writeJson(path.join(path.dirname(ctx.snapshots), s.label, `${entry.slug}.json`), o)
      return o
    })
    if (sweepSnapshots.length) Object.defineProperty(out, 'sweepSnapshots', { value: sweepSnapshots, enumerable: false })
    if (!ctx.keep) { fs.rmSync(work, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true }) }
    fs.rmSync(tmp, { recursive: true, force: true })
    for (const d of [work, tmp, home]) inFlight.delete(d)
    return out
  }
  try {
    // 1. checkout
    const c0 = Date.now()
    const got = entry.url ? await cloneAt(entry, repo, ctx, { timeoutMs: ctx.installTimeoutMs }) : copyLocal(entry.path, repo)
    snap.timing.cloneMs = Date.now() - c0
    steps.clone = { ok: got.ok, ...(got.reason ? { reason: got.reason } : {}) }
    if (!got.ok) { snap.status = got.timeout ? 'timeout' : 'clone-failed'; snap.reason = got.reason; return finish() }
    // 1b. submodules (#516), before the tree walk reads the checkout; a repo without
    // .gitmodules gets no `submodules` step, so its snapshot is unchanged
    if (entry.url) {
      const s0 = Date.now()
      const sub = await fetchSubmodules(repo, ctx, { timeoutMs: ctx.installTimeoutMs })
      if (!sub.none) {
        snap.timing.submodulesMs = Date.now() - s0
        steps.submodules = sub.ok ? { ok: true, fetched: sub.fetched } : { ok: false, ...(sub.reason ? { reason: sub.reason } : {}), ...(sub.unsafe ? { refused: sub.unsafe } : {}) }
        if (sub.unsafe) { snap.tree = { problems: sub.unsafe }; return unsafe(unsafeReason(sub.unsafe)) }
        if (!sub.ok) { snap.status = sub.timeout ? 'timeout' : 'clone-failed'; snap.reason = sub.reason; return finish() }
      }
    }

    // 2. the tree, before anything reads it
    const tree = treeProblems(repo)
    snap.tree = { problems: tree }
    if (tree.length) return unsafe(unsafeReason(tree))
    const runDir = path.join(repo, entry.subdir)
    let st
    try { st = fs.lstatSync(runDir) } catch { st = null }
    if (!st || !st.isDirectory()) { snap.status = 'clone-failed'; snap.reason = `subdir ${entry.subdir} is not a directory at this sha`; return finish() }

    // 3. a committed dna config that writes or imports outside the repo
    const cfgProblems = configProblems(runDir, repo)
    if (cfgProblems.length) { snap.tree.config = cfgProblems; return unsafe(unsafeReason(cfgProblems)) }

    // 4. screen
    let screen = ctx.unsafeNoScreen ? { safe: true, findings: [], screened: [], disabled: true } : screenRepo(runDir, repo)
    snap.screen = { phase: 'before-install', ...screen }
    // #604 — a screen that found only what matters when config code runs: dna runs with
    // --no-exec-config instead of not at all (EXEC_ONLY_SCREEN_IDS); anything else is still unsafe
    let execOff = null
    const passes = (sc, phase) => {
      if (sc.safe) return true
      if (!execOnlyScreen(sc.findings)) return false
      execOff = { phases: [...(execOff?.phases ?? []), phase], reason: unsafeReason(sc.findings) }
      return true
    }
    if (!passes(screen, 'before-install')) return unsafe(unsafeReason(screen.findings))

    // 5. install, scripts off
    const i0 = Date.now()
    reset('install')
    const inst = await runInstall(runDir, repo, ctx, { tmp, timeoutMs: ctx.installTimeoutMs, drop: entry.dropDependencies ?? [] })
    snap.timing.installMs = Date.now() - i0
    steps.install = inst
    if (inst.status === 'timeout') { snap.status = 'timeout'; snap.reason = inst.reason; return finish() }
    if (inst.status === 'failed') { snap.status = 'install-failed'; snap.reason = inst.reason }
    if (inst.status === 'unsupported') { snap.status = 'skipped-unsupported'; snap.reason = inst.reason } // dna still runs, without the dependencies

    // 6. screen again: workspace packages a config imports by name are resolvable now
    if (!ctx.unsafeNoScreen) {
      screen = screenRepo(runDir, repo, { resolveBare: true })
      snap.screen = { phase: 'after-install', ...screen }
      if (!passes(screen, 'after-install')) return unsafe(unsafeReason(screen.findings))
    }
    if (execOff) {
      snap.execConfig = { enabled: false, flag: '--no-exec-config', ...execOff }
      console.log(`ℹ ${entry.slug}: dna runs with --no-exec-config (the screen found what only config code would run: ${execOff.reason.slice(0, 300)})`)
    }

    // 7. dna
    const env = strippedEnv(ctx, tmp)
    const dna = (args) => runProcess(ctx.tools.node, [ctx.dna, ...args], { cwd: runDir, env, timeoutMs: ctx.timeoutMs, sandbox: ctx.profiles?.dna })
    // #544 — the engine is passed to dna; #694: `old` too, since dna's default is now `learned` (a dna from before
    // #544 knows no --engine: run such a release with a snapshot set of its own)
    // #604 — and `--no-exec-config` only for a repo the screen sent there (execOff)
    const engineArgs = [`--engine=${ctx.engine ?? 'old'}`, ...(execOff ? ['--no-exec-config'] : [])]
    for (const [name, args] of [['start', ['start', '--yes']], ['check', ['check', '--audit', '--json', '--all-findings']], ['doctor', ['doctor']]]) {
      reset(name)
      const r = await dna([...args, ...engineArgs])
      snap.timing[`${name}Ms`] = r.ms
      steps[name] = { exit: r.code, ...(r.signal ? { signal: r.signal } : {}), ...(r.error ? { error: r.error } : {}), ...(r.leftover ? { leftoverProcesses: true } : {}) }
      if (name === 'check') {
        steps.check.stderr = r.stderr
        try { snap.check = JSON.parse(r.stdout) } catch { snap.check = null; steps.check.parseError = 'stdout is not one JSON document'; steps.check.stdout = r.stdout.slice(0, 20000) }
        const lint = snap.check?.stepResults?.find((s) => s.id === 'lint')
        snap.coverage = lint ? { examined: lint.examined, skipped: lint.skipped?.length ?? 0 } : null
        // #541 — the learned engine's usage totals (`.dna/usage.json`, written by `check --audit`): the
        // small-repo bounds K and U are judged against these two numbers alone
        const usageText = readNoFollow(work, path.join('repo', entry.subdir, '.dna', 'usage.json'), 64 * 1024 * 1024)
        if (usageText != null) { try { const u = JSON.parse(usageText); snap.usage = { styleBearingFiles: u.styleBearingFiles, uses: u.uses, entries: Array.isArray(u.entries) ? u.entries.length : null } } catch { snap.usage = { unreadable: true } } }
      } else {
        snap[name] = { stdout: r.stdout, stderr: r.stderr }
      }
      if (name === 'start') snap.identity = readNoFollow(work, path.join('repo', entry.subdir, '.dna', 'identity.yaml'), 16 * 1024 * 1024)
      if (r.timedOut) { snap.status = 'timeout'; snap.reason = `dna ${name} did not finish within ${ctx.timeoutMs / 1000}s`; break }
    }
    // #590 — the learned engine moved ghost-tokens to doctor's `unused-tokens` line (ADR-0006 §3),
    // whose text names at most 8 tokens. The full list comes from `doctor --json`, so the scorecard
    // can say, per ghost-tokens label, whether doctor names that exact token. Learned engine only:
    // the old engine has no such line, and its snapshots keep exactly the steps they had.
    if (ctx.engine === 'learned' && snap.status !== 'timeout' && snap.doctor) {
      reset('doctor-json')
      const r = await dna(['doctor', '--json', ...engineArgs])
      snap.timing.doctorJsonMs = r.ms
      snap.doctor.unusedTokens = unusedTokensOf(r)
    }
    // 8. #541 — the sweep: `check` again once per set, with the set's `learn` / `nearMatch` merged
    // into the config `dna start` wrote (and with the set's own dna, when it names one); the config
    // is put back afterwards. The clone, the install and start are shared by every set.
    if (ctx.sweep?.length && snap.status !== 'timeout') {
      const cfgRel = path.join('repo', entry.subdir, 'ds-lint.config.json')
      const baseText = readNoFollow(work, cfgRel, 4 * 1024 * 1024)
      for (const set of ctx.sweep) {
        const label = `${ctx.label}+${set.name}`
        const sweep = { name: set.name, ...(set.learn ? { learn: set.learn } : {}), ...(set.nearMatch ? { nearMatch: set.nearMatch } : {}), ...(set.dna ? { dna: set.dna } : {}) }
        // no config after start (no identity either): a config written here would change what check
        // does (no-op, not no-identity), so the set keeps the base check, and says so
        if (baseText == null) { sweepRuns.push({ label, sweep: { ...sweep, notRun: 'dna start wrote no ds-lint.config.json; the set holds the base check' }, check: snap.check, coverage: snap.coverage, step: steps.check, ms: 0 }); continue }
        const text = sweepConfigText(baseText, set)
        if (text == null || !writeNoFollow(work, cfgRel, text)) {
          sweepRuns.push({ label, sweep: { ...sweep, error: text == null ? 'the config dna start wrote is not a JSON object' : 'the config could not be written without following a link' }, check: null, coverage: null, step: null, ms: 0 })
          continue
        }
        reset(`check+${set.name}`)
        const r = await runProcess(ctx.tools.node, [set.dna ?? ctx.dna, 'check', '--audit', '--json', '--all-findings', ...engineArgs], { cwd: runDir, env, timeoutMs: ctx.timeoutMs, sandbox: ctx.profiles?.dna })
        const step = { exit: r.code, ...(r.signal ? { signal: r.signal } : {}), ...(r.error ? { error: r.error } : {}), ...(r.leftover ? { leftoverProcesses: true } : {}), stderr: r.stderr }
        let check = null
        try { check = JSON.parse(r.stdout) } catch { step.parseError = 'stdout is not one JSON document'; step.stdout = r.stdout.slice(0, 20000) }
        const lint = check?.stepResults?.find((s) => s.id === 'lint')
        sweepRuns.push({ label, sweep, check, step, ms: r.ms, coverage: lint ? { examined: lint.examined, skipped: lint.skipped?.length ?? 0 } : null })
      }
      if (baseText != null && !writeNoFollow(work, cfgRel, baseText)) console.error(`⚠ ${entry.slug}: the sweep could not put ds-lint.config.json back`)
    }
    return finish()
  } catch (e) {
    snap.status = 'clone-failed'
    snap.reason = `runner error: ${e.message}`
    return finish()
  }
}

/** #590 — doctor's `unused-tokens` check from one `dna doctor --json` run: `{ status, total, unused }`
 *  (`unused` every token name doctor lists, `--x` form), `null` when doctor has no such line (old
 *  engine, no identity, no custom property declared), or `{ error }` when the run gave no JSON
 *  document or the step did not finish; never a guess. */
export function unusedTokensOf(r) {
  if (r.timedOut || r.signal || r.error) return { error: `dna doctor --json did not finish (${r.timedOut ? 'timeout' : r.signal ?? r.error})` }
  let doc
  try { doc = JSON.parse(r.stdout) } catch { return { error: 'dna doctor --json printed no JSON document' } }
  const c = Array.isArray(doc?.checks) ? doc.checks.find((x) => x?.id === 'unused-tokens') : undefined
  if (!c) return null
  const u = c.unusedTokens
  return { status: c.status, total: Number.isInteger(u?.total) ? u.total : null, unused: Array.isArray(u?.unused) ? u.unused.filter((n) => typeof n === 'string') : [] }
}

/** A crash: a dna step that exited outside 0/1/2, died on a signal, or a check with no JSON. */
export function crashesOf(snap) {
  const out = []
  for (const name of ['start', 'check', 'doctor']) {
    const s = snap.steps?.[name]
    if (!s) continue
    if (s.signal || s.error || ![0, 1, 2].includes(s.exit)) out.push(`dna ${name} exit ${s.exit}${s.signal ? ` (${s.signal})` : ''}${s.error ? ` (${s.error})` : ''}`)
    if (name === 'check' && s.parseError) out.push(`dna check: ${s.parseError}`)
  }
  // #553 — a replayed commit whose check crashed (a normal snapshot has no `replay`)
  for (const c of snap.replay?.commits ?? []) if (c.status === 'crashed') out.push(`dna check at ${c.sha.slice(0, 10)} ${c.reason}`)
  return out
}

// ── replay (#553) ─────────────────────────────────────────────────────────────────────────
/** How many first-parent commits after t0 a replay checks (the 0.2.30 test replayed 30 per repo). */
export const REPLAY_COMMITS = 30
export const DEFAULT_REPLAY_LABELS = path.join(HERE, 'replay-labels.json')
/** #607 — the grades of the practice set's findings and of its replay blocks. */
export const PRACTICE_LABELS = path.join(HERE, 'practice-labels.json')
export const PRACTICE_REPLAY_LABELS = path.join(HERE, 'practice-replay-labels.json')
/** What a replayed commit can come out as. `blocked`: `dna check` exited 1 with error findings;
 *  `warnings-only`: exit 0 with warnings; `passed`: exit 0 and nothing found; `nothing-checked`:
 *  a `no-op` document or exit 2 (no changed line dna reads); `no-identity`: check had no identity to judge against;
 *  `failed`: exit 1 with no error finding (a git or config problem, named); `crashed`: any other
 *  exit, a signal or no JSON document; `timeout`; `skipped-unsafe`: the commit's tree, committed
 *  config or screen refused it, so dna never ran on it; `checkout-failed`. */
export const REPLAY_COMMIT_STATUSES = Object.freeze(['blocked', 'warnings-only', 'passed', 'nothing-checked', 'no-identity', 'failed', 'crashed', 'timeout', 'skipped-unsafe', 'checkout-failed'])

/** The t0 of each repo of a replay.json document: Map slug → abbreviated or full sha (7–40 lowercase
 *  hex). Throws on the first entry that has none. */
export function replayT0s(doc) {
  if (!doc || !Array.isArray(doc.repos)) throw new Error('replay: repos must be an array')
  const out = new Map()
  for (const r of doc.repos) {
    if (typeof r?.slug !== 'string' || typeof r.t0_sha !== 'string' || !/^[0-9a-f]{7,40}$/.test(r.t0_sha)) throw new Error(`replay: ${r?.slug ?? '?'}: t0_sha must be 7 to 40 lowercase hex characters`)
    out.set(r.slug, r.t0_sha)
  }
  return out
}

/** #607 — a t0 given by its rule rather than its sha: `before:<ISO time>`, the newest first-parent
 *  commit of the pinned history committed before that time (the held-out protocol's t0, ADR-0006
 *  step 7, as #569 picks the t0 of an added repo). The runner resolves it in the clone. */
export const T0_BEFORE_RE = /^before:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)$/

/** #607 — the t0 of each repo of corpus.json's practice set: `practice.replay` is `{ t0Before,
 *  repos: [{ slug, t0_sha }] }`; a repo with a pinned `t0_sha` gets it, every other repo of the set
 *  `before:<t0Before>`. Map slug → t0. */
export function practiceT0s(corpusDoc, slugs) {
  const r = corpusDoc?.practice?.replay
  if (!r || typeof r !== 'object' || !T0_BEFORE_RE.test(`before:${r.t0Before}`)) throw new Error('practice.replay.t0Before must be an ISO time (YYYY-MM-DDTHH:MM:SSZ)')
  const pinned = replayT0s({ repos: r.repos ?? [] })
  const unknown = [...pinned.keys()].filter((s) => !slugs.includes(s))
  if (unknown.length) throw new Error(`practice.replay names repo(s) the practice set does not: ${unknown.join(', ')}`)
  return new Map(slugs.map((s) => [s, pinned.get(s) ?? `before:${r.t0Before}`]))
}

/** The commits to replay: the `n` first-parent commits right after `t0` on the history of `end`
 *  that change something in the repo's subdir, oldest first, each with its first parent as the
 *  base. `firstParents` is `git rev-list --first-parent <end>` (newest first); `touching` is the
 *  set of those that change the subdir (`git rev-list --first-parent <end> -- <subdir>`), or null
 *  for every one (subdir `.`). A commit that touches only another package of a monorepo is not a
 *  change to the project dna checks, so it is not one of the n.
 *  `{ commits: [{ sha, parent }], available } | { error }`. */
export function replayCommits(firstParents, t0, n = REPLAY_COMMITS, touching = null) {
  const list = [...firstParents].reverse()
  const i = list.indexOf(t0)
  if (i < 0) return { error: `t0 ${t0} is not on the first-parent history of the pinned commit` }
  const after = list.slice(i + 1).map((sha, k) => ({ sha, parent: list[i + k] })).filter((c) => !touching || touching.has(c.sha))
  return { commits: after.slice(0, n), available: after.length }
}

/** #569 — how a replay picks its commits. `all`: every first-parent commit after t0 that changes
 *  the subdir (#553). `style`: only those that also touch styling, by git alone, decided before
 *  dna runs, so neither engine shapes the pick: the commit changes a stylesheet or theme file
 *  (`STYLE_FILE_GLOBS`), or adds or removes a line matching `STYLE_LINE_RE` in a markup or script
 *  file (`STYLE_MARKUP_GLOBS`, git's `-G`): a class or style attribute, a class helper or CSS-in-JS
 *  call, or a CSS-in-JS property of spacing, colour, border, font, radius or shadow. */
export const REPLAY_SELECTS = Object.freeze(['all', 'style'])
export const STYLE_FILE_GLOBS = Object.freeze(['*.css', '*.scss', '*.sass', '*.less', '*.styl', '*.pcss', '*tailwind.config.*', '*theme*.*'])
export const STYLE_MARKUP_GLOBS = Object.freeze(['*.tsx', '*.jsx', '*.ts', '*.js', '*.mjs', '*.vue', '*.svelte', '*.astro', '*.html', '*.erb', '*.liquid', '*.mdx', '*.php', '*.njk'])
export const STYLE_LINE_RE = '(class|className|style|sx)[[:space:]]*[=:]|(^|[^[:alnum:]_])(cn|clsx|cva|twMerge|classnames|tw|css|styled)[(.`]|(padding|margin|gap|color|background|border|font|radius|shadow)[[:alnum:]-]*[\'"]?[[:space:]]*:'
/** The two pathspec lists of the `style` pick under `subdir` (`.` = the whole repo): stylesheet and
 *  theme files by name, any case; markup and script files for the `-G` line test. */
export function stylePathspecs(subdir) {
  const pre = !subdir || subdir === '.' ? '' : `${subdir.replace(/\/+$/, '')}/`
  return { files: STYLE_FILE_GLOBS.map((g) => `:(glob,icase)${pre}**/${g}`), markup: STYLE_MARKUP_GLOBS.map((g) => `:(glob)${pre}**/${g}`) }
}

/** The text of a finding's value up to dna's ` → advice` (the comparable part); `''` when none. */
export const replayValue = (f) => String(f?.value ?? f?.message ?? '').split(/\s+(?:→|->)\s+/)[0].trim().slice(0, 200)

/** How one replayed commit came out, from its `dna check --json` run (`r` from runProcess). */
export function classifyReplayCheck(r, timeoutMs) {
  if (r.timedOut) return { status: 'timeout', reason: `dna check did not finish within ${timeoutMs / 1000}s` }
  let doc = null
  try { doc = JSON.parse(r.stdout) } catch { /* below */ }
  if (r.signal || r.error || ![0, 1, 2].includes(r.code) || !doc || typeof doc !== 'object') {
    return { status: 'crashed', exit: r.code, reason: `exit ${r.code}${r.signal ? ` (${r.signal})` : ''}${r.error ? ` (${r.error})` : ''}${doc ? '' : ', stdout is not one JSON document'}: ${lastLines(r.stderr || '', 2)}` }
  }
  const findings = Array.isArray(doc.findings) ? doc.findings : []
  const errors = findings.filter((f) => f?.severity === 'error')
  const warnings = findings.length - errors.length
  const base = { exit: r.code, docStatus: doc.status ?? null, errors: errors.length, warnings }
  if (doc.status === 'no-identity') return { ...base, status: 'no-identity' }
  // diff mode with no changed line dna reads: `status: 'no-op'` (exit 0), or exit 2 (#500)
  if (r.code === 2 || (doc.status === 'no-op' && !findings.length)) return { ...base, status: 'nothing-checked' }
  if (r.code === 1) {
    if (!errors.length) return { ...base, status: 'failed', reason: lastLines(r.stderr || '', 2) }
    // the place and value of each blocking finding; never its snippet (the source line)
    const blocking = errors.map((f) => ({ rule: f.rule, file: f.file ?? null, line: Number.isInteger(f.line) ? f.line : null, kind: f.kind ?? null, value: replayValue(f) }))
    return { ...base, status: 'blocked', blocking }
  }
  return { ...base, status: warnings ? 'warnings-only' : 'passed' }
}

/** #553 — the paths of `ls-tree -r -z --name-only` output that lie in a node_modules directory:
 *  a committed node_modules, which the walk after the install does not see. */
export const trackedNodeModules = (lsTree) => String(lsTree).split('\0').filter((p) => p.split('/').includes('node_modules'))

/**
 * Issue #553 — replay one repo's history through `dna check` in diff mode, under the same safety
 * rules as `runEntry`. The checkout is made at the pinned sha (or the copy's HEAD, for a local
 * entry), then moved to `t0`; the submodules, the tree, the committed config, the screen, the
 * install and the second screen run there, as for a normal run, and `dna start --yes` makes the
 * identity at t0 (with `ctx.engine`). Then, for each of the first `ctx.replayCommits` first-parent
 * commits after t0, oldest first: `git checkout --force` to the commit (tracked files exactly the
 * commit's; the install, `.dna` and what start wrote stay), `git diff --numstat <parent> <commit>`
 * (the blobs are all here: they were fetched before `dna start`, and git has no network once repo
 * code has run), the tree, the committed config and the screen again (a commit can add a config dna imports; an
 * unsafe commit is `skipped-unsafe` and dna never runs on it), and `dna check --base=<parent>
 * --json --all-findings`. The identity is never refreshed: the project adopted dna at t0. The
 * snapshot is `kind: 'replay'`, with `replay.commits` per commit (status, exit, counts, and each
 * blocking finding's rule, file, line, kind and value; no source line).
 */
export async function runReplayEntry(entry, rootCtx) {
  const t0 = Date.now()
  const started = new Date()
  const ctx = repoContext(rootCtx, entry.slug)
  const { work, tmp, home } = ctx
  const repo = path.join(work, 'repo')
  const n = ctx.replayCommits ?? REPLAY_COMMITS
  for (const d of [work, tmp, home]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }) }
  for (const d of [...new Set([work, tmp, home])]) inFlight.add(d)
  const homeReset = {}
  const reset = (step) => { const r = resetHome(home); if (r.length) homeReset[step] = r }
  const snap = {
    schema: 1, kind: 'replay', slug: entry.slug, category: entry.category, stack: entry.stack, label: ctx.label, engine: ctx.engine ?? 'old',
    source: entry.url ? { url: entry.url, sha: entry.sha, subdir: entry.subdir } : { path: '<source>', subdir: entry.subdir },
    status: 'ok', reason: null, versions: ctx.versions, sandbox: ctx.sandbox?.kind ?? 'none', steps: {}, tree: null, screen: null, check: null, identity: null, start: null,
    replay: { t0Requested: entry.t0, t0: null, commitsRequested: n, commitsAvailable: null, commits: [] }, timing: {},
  }
  const steps = snap.steps
  const finish = () => {
    const ended = new Date()
    snap.timing.totalMs = Date.now() - t0
    if (Object.keys(homeReset).length) snap.homeReset = homeReset
    snap.replay.summary = replaySummary(snap.replay.commits)
    const norm = makeNormaliser([[repo, '<repo>'], [entry.path, '<source>'], [ctx.cache, '<cache>'], [PKG_DIR, '<dna>'], [path.dirname(ctx.dna), '<dna-bin>'], [os.homedir(), '<home>'], [os.tmpdir(), '<tmp>']], [isoDate(started), localDate(started), isoDate(ended), localDate(ended)])
    const out = norm(snap)
    if (ctx.snapshots) writeJson(path.join(ctx.snapshots, `${entry.slug}.json`), out)
    if (!ctx.keep) { fs.rmSync(work, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true }) }
    fs.rmSync(tmp, { recursive: true, force: true })
    for (const d of [work, tmp, home]) inFlight.delete(d)
    return out
  }
  const unsafe = (reason) => { snap.status = 'skipped-unsafe'; snap.reason = reason; return finish() }
  const stop = (status, reason) => { snap.status = status; snap.reason = reason; return finish() }
  // a local fixture repo (the tests' `unsafeLocalGit`) is read over the file protocol
  // #553 review — once repo code has run (dna start imports the project's configs, which only the
  // static screen vetted), git never gets the network again: such code may write into .git (dna's
  // sandbox may write the work dir), say a filter driver or a `commondir`, and git would run it.
  // So every blob the replay needs is fetched before `dna start` (step 1b), and from then on git
  // runs under a profile with no network, as dna does. `ctx.traceGit` (tests only) records each call.
  let repoCodeRan = false
  const offline = ctx.profiles ? { ...ctx, profiles: { ...ctx.profiles, git: sandboxProfile([work, tmp], { network: false }) } } : ctx
  const git = (args, timeoutMs = ctx.installTimeoutMs) => {
    const rc = repoCodeRan ? offline : ctx
    ctx.traceGit?.push({ args, network: !repoCodeRan, profile: rc.profiles?.git ?? null })
    return runGit(rc, [...(ctx.unsafeLocalGit ? ['-c', 'protocol.file.allow=always'] : []), '-C', repo, ...args], { cwd: repo, timeoutMs })
  }
  // #569 — a git call that fetches (before repo code runs): a lazy fetch from the partial clone can
  // fail now and then on a long replay (hundreds of fetches); it is tried up to 3 times, 5 s and
  // 20 s apart, and then fails, named, as before
  const fetchingGit = async (args) => {
    let r = await git(args)
    for (const wait of ctx.fetchRetryMs ?? [5000, 20000]) {
      if (r.code === 0 || r.timedOut) break
      await new Promise((ok) => setTimeout(ok, wait))
      r = await git(args)
    }
    return r
  }
  try {
    const t0Rule = typeof entry.t0 === 'string' ? T0_BEFORE_RE.exec(entry.t0) : null
    if (!t0Rule && (typeof entry.t0 !== 'string' || !/^[0-9a-f]{7,40}$/.test(entry.t0))) return stop('clone-failed', `replay: t0 ${JSON.stringify(entry.t0)} is not 7 to 40 lowercase hex characters`)
    // 1. checkout at the pinned sha (or the copy), then the commit list, then t0
    const c0 = Date.now()
    const got = entry.url ? await cloneAt(entry, repo, ctx, { timeoutMs: ctx.installTimeoutMs }) : copyLocal(entry.path, repo)
    snap.timing.cloneMs = Date.now() - c0
    steps.clone = { ok: got.ok, ...(got.reason ? { reason: got.reason } : {}) }
    if (!got.ok) return stop(got.timeout ? 'timeout' : 'clone-failed', got.reason)
    const endRef = entry.url ? entry.sha : 'HEAD'
    // #607 — a t0 rule: the newest first-parent commit of the pinned history before that time
    let t0Ref = entry.t0
    if (t0Rule) {
      const b = await git(['rev-list', '--first-parent', '-1', `--before=${t0Rule[1]}`, endRef])
      t0Ref = b.stdout.trim()
      if (b.code !== 0 || !/^[0-9a-f]{40}$/.test(t0Ref)) return stop('clone-failed', `replay: no first-parent commit of the pinned history before ${t0Rule[1]}`)
    }
    const t0r = await git(['rev-parse', '--verify', '--quiet', `${t0Ref}^{commit}`])
    const t0Full = t0r.stdout.trim()
    if (t0r.code !== 0 || !/^[0-9a-f]{40}$/.test(t0Full)) return stop('clone-failed', `replay: t0 ${entry.t0} does not name one commit of the clone`)
    snap.replay.t0 = t0Full
    const fp = await git(['rev-list', '--first-parent', endRef])
    if (fp.code !== 0) return stop('clone-failed', `replay: git rev-list failed: ${lastLines(fp.stderr || fp.error || '', 2)}`)
    const shas = (out) => out.split('\n').map((l) => l.trim()).filter(Boolean)
    let touching = null
    if (entry.subdir !== '.') {
      const tp = await git(['rev-list', '--first-parent', endRef, '--', entry.subdir])
      if (tp.code !== 0) return stop('clone-failed', `replay: git rev-list -- ${entry.subdir} failed: ${lastLines(tp.stderr || tp.error || '', 2)}`)
      touching = new Set(shas(tp.stdout))
    }
    // #569 — `--replay-select style`: of those, only the commits that touch styling, by git alone,
    // oldest first until n are found. A commit that changes a style file by name is in; any other
    // is in when `git diff -G` finds a changed style line in its markup or script files (that diff
    // fetches the blobs it reads, which is fine: no repo code has run yet; a failed fetch stops the
    // repo, named, so a missing blob never reads as "no style line").
    const select = ctx.replaySelect ?? 'all'
    snap.replay.select = select
    if (select === 'style') {
      const ps = stylePathspecs(entry.subdir)
      const byFile = await git(['rev-list', '--first-parent', `${t0Full}..${endRef}`, '--', ...ps.files])
      if (byFile.code !== 0) return stop(byFile.timedOut ? 'timeout' : 'clone-failed', `replay: git rev-list of the style files failed: ${lastLines(byFile.stderr || byFile.error || '', 2)}`)
      const styleFiles = new Set(shas(byFile.stdout))
      const all = replayCommits(shas(fp.stdout), t0Full, Infinity, touching)
      if (all.error) return stop('clone-failed', `replay: ${all.error}`)
      const style = new Set()
      let tested = 0
      for (const c of all.commits) {
        if (style.size >= n) break
        tested++
        if (styleFiles.has(c.sha)) { style.add(c.sha); continue }
        // fetch the commit's blobs first, as step 1b does (one batch), then test its lines
        const f = await fetchingGit(['diff', '--no-ext-diff', '--no-textconv', '--numstat', c.parent, c.sha])
        const d = f.code !== 0 ? f : await fetchingGit(['diff', '--no-ext-diff', '--no-textconv', '--name-only', `-G${STYLE_LINE_RE}`, c.parent, c.sha, '--', ...ps.markup])
        if (d.code !== 0) return stop(d.timedOut ? 'timeout' : 'clone-failed', `replay: git diff -G of ${c.sha.slice(0, 10)} failed: ${lastLines(d.stderr || d.error || '', 2)}`)
        if (d.stdout.trim()) style.add(c.sha)
      }
      snap.replay.styleTested = tested
      snap.replay.subdirCommitsAvailable = all.available
      touching = touching ? new Set([...touching].filter((x) => style.has(x))) : style
    }
    const picked = replayCommits(shas(fp.stdout), t0Full, n, touching)
    if (picked.error) return stop('clone-failed', `replay: ${picked.error}`)
    snap.replay.commitsAvailable = picked.available
    // 1b. fetch now, before any repo code runs, every blob a replayed commit needs: the blobs of
    // its tree that differ from t0's (t0's come with the checkout below) and its parent's side of
    // its diff (dna's own git reads that, with no network). A partial clone fetches both sides.
    const pairs = [...new Set(picked.commits.flatMap((c) => [`${t0Full} ${c.sha}`, `${c.parent} ${c.sha}`]))].filter((p) => p.split(' ')[0] !== p.split(' ')[1])
    for (const pair of pairs) {
      const f = await fetchingGit(['diff', '--no-ext-diff', '--no-textconv', '--numstat', ...pair.split(' ')])
      if (f.code !== 0) return stop(f.timedOut ? 'timeout' : 'clone-failed', `replay: fetching the blobs of ${pair.split(' ')[1].slice(0, 10)} failed: ${lastLines(f.stderr || f.error || '', 2)}`)
    }
    let r = await git(['checkout', '--quiet', '--detach', '--force', t0Full])
    if (r.code !== 0) return stop(r.timedOut ? 'timeout' : 'clone-failed', `replay: git checkout ${t0Full} failed: ${lastLines(r.stderr || r.error || '', 2)}`)
    if (entry.url) {
      const s0 = Date.now()
      const sub = await fetchSubmodules(repo, ctx, { timeoutMs: ctx.installTimeoutMs })
      if (!sub.none) {
        snap.timing.submodulesMs = Date.now() - s0
        steps.submodules = sub.ok ? { ok: true, fetched: sub.fetched } : { ok: false, ...(sub.reason ? { reason: sub.reason } : {}), ...(sub.unsafe ? { refused: sub.unsafe } : {}) }
        if (sub.unsafe) { snap.tree = { problems: sub.unsafe }; return unsafe(unsafeReason(sub.unsafe)) }
        if (!sub.ok) return stop(sub.timeout ? 'timeout' : 'clone-failed', sub.reason)
      }
    }
    // 2–6. at t0: the tree, the committed config, the screen, the install, the screen again
    const tree = treeProblems(repo)
    snap.tree = { problems: tree }
    if (tree.length) return unsafe(unsafeReason(tree))
    const runDir = path.join(repo, entry.subdir)
    const isDir = (p) => { try { return fs.lstatSync(p).isDirectory() } catch { return false } }
    if (!isDir(runDir)) return stop('clone-failed', `subdir ${entry.subdir} is not a directory at t0`)
    const cfgProblems = configProblems(runDir, repo)
    if (cfgProblems.length) { snap.tree.config = cfgProblems; return unsafe(unsafeReason(cfgProblems)) }
    let screen = ctx.unsafeNoScreen ? { safe: true, findings: [], screened: [], disabled: true } : screenRepo(runDir, repo)
    snap.screen = { phase: 'before-install', ...screen }
    // #604 — as runEntry: a screen that found only what config code would run sends the whole replay
    // (start and every commit's check) to --no-exec-config instead of skipping the repo
    let execOff = null
    const passes = (sc, phase) => {
      if (sc.safe) return true
      if (!execOnlyScreen(sc.findings)) return false
      execOff = { phases: [...(execOff?.phases ?? []), phase], reason: unsafeReason(sc.findings) }
      return true
    }
    if (!passes(screen, 'before-install')) return unsafe(unsafeReason(screen.findings))
    const i0 = Date.now()
    reset('install')
    const inst = await runInstall(runDir, repo, ctx, { tmp, timeoutMs: ctx.installTimeoutMs, drop: entry.dropDependencies ?? [] })
    snap.timing.installMs = Date.now() - i0
    steps.install = inst
    if (inst.status === 'timeout') return stop('timeout', inst.reason)
    if (inst.status === 'failed') { snap.status = 'install-failed'; snap.reason = inst.reason }
    if (inst.status === 'unsupported') { snap.status = 'skipped-unsupported'; snap.reason = inst.reason }
    if (!ctx.unsafeNoScreen) {
      screen = screenRepo(runDir, repo, { resolveBare: true })
      snap.screen = { phase: 'after-install', ...screen }
      if (!passes(screen, 'after-install')) return unsafe(unsafeReason(screen.findings))
    }
    if (execOff) snap.execConfig = { enabled: false, flag: '--no-exec-config', ...execOff }

    // 7. dna start at t0, with the engine under test
    const env = strippedEnv(ctx, tmp)
    const engineArgs = [`--engine=${ctx.engine ?? 'old'}`, ...(execOff ? ['--no-exec-config'] : [])]
    const dna = (args) => runProcess(ctx.tools.node, [ctx.dna, ...args, ...engineArgs], { cwd: runDir, env, timeoutMs: ctx.timeoutMs, sandbox: ctx.profiles?.dna })
    reset('start')
    repoCodeRan = true // from here on, git has no network (above)
    const st = await dna(['start', '--yes'])
    snap.timing.startMs = st.ms
    steps.start = { exit: st.code, ...(st.signal ? { signal: st.signal } : {}), ...(st.error ? { error: st.error } : {}), ...(st.leftover ? { leftoverProcesses: true } : {}) }
    snap.start = { stdout: st.stdout, stderr: st.stderr }
    snap.identity = readNoFollow(work, path.join('repo', entry.subdir, '.dna', 'identity.yaml'), 16 * 1024 * 1024)
    if (st.timedOut) return stop('timeout', `dna start did not finish within ${ctx.timeoutMs / 1000}s`)

    // 8. each commit, oldest first
    const r0 = Date.now()
    for (const { sha, parent } of picked.commits) {
      const c = { sha, parent }
      snap.replay.commits.push(c)
      const k0 = Date.now()
      r = await git(['checkout', '--quiet', '--detach', '--force', sha])
      if (r.code !== 0) { Object.assign(c, { status: 'checkout-failed', reason: lastLines(r.stderr || r.error || (r.timedOut ? 'timed out' : ''), 2) }); continue }
      // no network now: a blob step 1b did not fetch fails here, named, instead of being fetched
      const pre = await git(['diff', '--no-ext-diff', '--no-textconv', '--numstat', parent, sha])
      if (pre.code !== 0) { Object.assign(c, { status: 'checkout-failed', reason: `git diff ${parent.slice(0, 10)} ${sha.slice(0, 10)} failed: ${lastLines(pre.stderr || pre.error || '', 2)}` }); continue }
      if (!isDir(runDir)) { Object.assign(c, { status: 'checkout-failed', reason: `subdir ${entry.subdir} is not a directory at this commit` }); continue }
      const problems = treeProblems(repo, { installed: true })
      const ls = await git(['ls-tree', '-r', '-z', '--name-only', 'HEAD'])
      if (ls.code !== 0) problems.push({ file: '.', id: 'unreadable', why: 'git ls-tree failed' })
      for (const p of trackedNodeModules(ls.stdout).slice(0, 1)) problems.push({ file: p, id: 'committed-node-modules', why: 'a node_modules directory is part of the commit' })
      problems.push(...configProblems(runDir, repo))
      // #604 — in a replay run with --no-exec-config, findings only config code would matter for do not skip the commit
      if (!problems.length && !ctx.unsafeNoScreen) { const sc = screenRepo(runDir, repo, { resolveBare: true }); if (!sc.safe && !(execOff && execOnlyScreen(sc.findings))) problems.push(...sc.findings) }
      if (problems.length) { Object.assign(c, { status: 'skipped-unsafe', reason: unsafeReason(problems) }); continue }
      reset(`check@${sha.slice(0, 10)}`)
      const ck = await dna(['check', `--base=${parent}`, '--json', '--all-findings'])
      Object.assign(c, classifyReplayCheck(ck, ctx.timeoutMs), { ms: Date.now() - k0 }, ck.leftover ? { leftoverProcesses: true } : {})
    }
    snap.timing.replayMs = Date.now() - r0
    return finish()
  } catch (e) {
    snap.status = 'clone-failed'
    snap.reason = `runner error: ${e.message}`
    return finish()
  }
}

/** The count of each commit status of one repo's replay, and how many commits dna ran on. */
export function replaySummary(commits) {
  const by = Object.fromEntries(REPLAY_COMMIT_STATUSES.map((s) => [s, 0]))
  for (const c of commits) if (Object.hasOwn(by, c.status)) by[c.status]++
  return { commits: commits.length, ...by }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmpFile = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmpFile, JSON.stringify(value, null, 2) + '\n')
  fs.renameSync(tmpFile, file)
}

// ── compare ───────────────────────────────────────────────────────────────────────────────
function readSnapshots(dir) {
  if (!fs.existsSync(dir)) throw new Error(`no snapshots at ${dir}`)
  const out = new Map()
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.json') && !n.startsWith('_')).sort()) {
    if (f === 'score.json') continue // the scorecard (--score) sits beside the snapshots; it is not one
    const s = readJson(path.join(dir, f), 512 * 1024 * 1024)
    if (s && typeof s.slug === 'string') out.set(s.slug, s)
    else console.error(`⚠ ${path.join(dir, f)} skipped: ${s ? 'no string slug' : 'not valid JSON, or not a regular file under the size limit'}, so it is not a snapshot`)
  }
  return out
}

const findingKey = (f) => `${f.file ?? '-'}\u0000${f.rule}\u0000${f.value ?? f.message ?? ''}`
function countBy(arr, fn) { const m = new Map(); for (const x of arr) { const k = fn(x); m.set(k, (m.get(k) ?? 0) + 1) } return m }

/** #606 — what a `dna check --json` document says dna could read or run, beside its findings:
 *  one short text per field, null when the field is absent. `--compare` reports a change in any of
 *  them (#611's review: `typescript` dropped from "project" to "dna install" while every finding
 *  stayed the same, and the compare said "no differences"). Free text (notes, file lists,
 *  summaries) is left out: only the facts that say what was read, and how. */
export const CAPABILITY_FIELDS = Object.freeze({
  typescript: (t) => `${t.version ?? 'none'} (${t.origin ?? (t.reason ? `unavailable: ${t.reason}` : 'unavailable')})${t.notImported?.length ? ` · ${t.notImported.length} not imported` : ''}`,
  steps: (st) => Object.keys(st).sort().map((id) => `${id} ${st[id]?.status ?? '-'}${st[id]?.reason ? ` (${st[id].reason})` : ''}`).join(', '),
  rulesNotRun: (list) => (Array.isArray(list) ? list.map((r) => `${r.rule} (${r.reason})`).sort().join(', ') : String(list)),
  skipped: (sk) => { const by = sk?.byReason ?? {}; return Object.keys(by).sort().map((k) => `${k} ${by[k]}`).join(', ') || 'none' },
  unreadStyling: (u) => `${u.total ?? 0}${u.counts ? ` (${Object.keys(u.counts).sort().map((k) => `${k} ${u.counts[k]}`).join(', ')})` : ''}`,
  unreadClassExpressions: (u) => String(u.total ?? 0),
  tokenModes: (m) => JSON.stringify(m),
  vendored: (v) => `dirs ${(v.dirs ?? []).map((d) => d.dir).sort().join(',') || '-'} · registry ${v.registry?.commit?.slice(0, 10) ?? '-'} · library ${v.libraryCount ?? 0} · matched ${v.matched?.length ?? 0} · own ${v.own?.length ?? 0}${v.unresolved?.length ? ` · unresolved ${v.unresolved.length}` : ''}${v.problem ? ` · problem: ${v.problem}` : ''}`,
})
/** #606 — `[field, a, b]` for every capability field whose text differs between two check documents. */
export function capabilityChanges(ca, cb) {
  const text = (doc, k) => { const v = doc?.[k]; if (v == null) return null; try { return CAPABILITY_FIELDS[k](v) } catch { return JSON.stringify(v) } }
  const out = []
  for (const k of Object.keys(CAPABILITY_FIELDS)) {
    const x = text(ca, k), y = text(cb, k)
    if (x !== y) out.push([k, x, y])
  }
  return out
}

/** The differences between two snapshots of one repo, as lines; [] when there are none.
 *  Timing is never compared; doctor and start output only by exit code. #606: the check
 *  document's capability fields (CAPABILITY_FIELDS) are compared too. */
export function diffSnapshots(a, b) {
  const lines = []
  const ruleDeltas = new Map()
  if (a.status !== b.status) lines.push(`status ${a.status} → ${b.status}${b.reason ? ` (${b.reason})` : ''}`)
  for (const s of ['clone', 'install', 'start', 'check', 'doctor']) {
    const ea = exitOf(a.steps?.[s]), eb = exitOf(b.steps?.[s])
    if (ea !== eb) lines.push(`${s} exit ${ea} → ${eb}`)
  }
  const ca = crashesOf(a), cb = crashesOf(b)
  for (const c of cb) if (!ca.includes(c)) lines.push(`new crash: ${c}`)
  for (const c of ca) if (!cb.includes(c)) lines.push(`crash gone: ${c}`)
  if ((a.identity ?? '') !== (b.identity ?? '')) {
    const la = countBy((a.identity ?? '').split('\n'), (x) => x), lb = countBy((b.identity ?? '').split('\n'), (x) => x)
    let plus = 0, minus = 0
    for (const [k, n] of lb) plus += Math.max(0, n - (la.get(k) ?? 0))
    for (const [k, n] of la) minus += Math.max(0, n - (lb.get(k) ?? 0))
    lines.push(`identity changed (+${plus} −${minus} lines)`)
  }
  const cova = JSON.stringify(a.coverage), covb = JSON.stringify(b.coverage)
  if (cova !== covb) lines.push(`coverage ${fmtCov(a.coverage)} → ${fmtCov(b.coverage)}`)
  // #606 — what dna could read or run (the typescript it used, steps, rules not run, …)
  if (a.check && b.check) for (const [k, x, y] of capabilityChanges(a.check, b.check)) lines.push(`check.${k}: ${x ?? 'absent'} → ${y ?? 'absent'}`)
  // #553 — replay snapshots: per commit, a status change and the blocking findings that changed
  if (a.replay || b.replay) {
    const ma = new Map((a.replay?.commits ?? []).map((c) => [c.sha, c])), mb = new Map((b.replay?.commits ?? []).map((c) => [c.sha, c]))
    const bkey = (f) => `${f.file ?? '-'}:${f.line ?? '-'}  ${f.rule}  ${f.value}`
    for (const sha of [...new Set([...ma.keys(), ...mb.keys()])]) {
      const x = ma.get(sha), y = mb.get(sha)
      const kx = (x?.blocking ?? []).map(bkey), ky = (y?.blocking ?? []).map(bkey)
      const plus = ky.filter((k) => !kx.includes(k)), minus = kx.filter((k) => !ky.includes(k))
      if ((x?.status ?? 'absent') !== (y?.status ?? 'absent') || plus.length || minus.length) {
        lines.push(`replay ${sha.slice(0, 10)}: ${x?.status ?? 'absent'} → ${y?.status ?? 'absent'}`)
        for (const k of plus.slice(0, 5)) lines.push(`  + ${k}`)
        for (const k of minus.slice(0, 5)) lines.push(`  - ${k}`)
      }
    }
  }
  const fa = a.check?.findings ?? [], fb = b.check?.findings ?? []
  const ra = countBy(fa, (f) => f.rule), rb = countBy(fb, (f) => f.rule)
  for (const rule of [...new Set([...ra.keys(), ...rb.keys()])].sort()) {
    const x = ra.get(rule) ?? 0, y = rb.get(rule) ?? 0
    if (x !== y) { lines.push(`${rule}: ${x} → ${y}`); ruleDeltas.set(rule, y - x) }
  }
  const ka = countBy(fa, findingKey), kb = countBy(fb, findingKey)
  const added = [], dropped = []
  for (const [k, n] of kb) for (let i = 0; i < n - (ka.get(k) ?? 0); i++) added.push(k)
  for (const [k, n] of ka) for (let i = 0; i < n - (kb.get(k) ?? 0); i++) dropped.push(k)
  const show = (k) => { const [file, rule, value] = k.split('\u0000'); return `${file}  ${rule}  ${value}` }
  const CAP = 20
  if (added.length) { lines.push(`${added.length} new finding(s):`); for (const k of added.sort().slice(0, CAP)) lines.push(`  + ${show(k)}`); if (added.length > CAP) lines.push(`  … ${added.length - CAP} more`) }
  if (dropped.length) { lines.push(`${dropped.length} dropped finding(s):`); for (const k of dropped.sort().slice(0, CAP)) lines.push(`  - ${show(k)}`); if (dropped.length > CAP) lines.push(`  … ${dropped.length - CAP} more`) }
  return { lines, ruleDeltas, added: added.length, dropped: dropped.length }
}

/** The engine a snapshot ran with; snapshots from before #544 recorded none and are the old engine. */
export const engineOf = (s) => (typeof s?.engine === 'string' ? s.engine : 'old')
const exitOf = (s) => (s == null ? '-' : s.exit !== undefined ? String(s.exit) : s.ok !== undefined ? (s.ok ? 'ok' : 'failed') : s.status ?? '-')
const fmtCov = (c) => (c ? `examined ${c.examined} · skipped ${c.skipped}` : 'none')

/** Compare two labels' snapshot sets; returns `{ text, differences }`. */
export function compareLabels(snapshotsRoot, labelA, labelB) {
  const A = readSnapshots(path.join(snapshotsRoot, labelA)), B = readSnapshots(path.join(snapshotsRoot, labelB))
  const out = [`dna corpus compare — ${labelA} → ${labelB}`]
  // #544 — a snapshot from before the engine switch recorded none: it is the old engine
  const enginesOf = (m) => [...new Set([...m.values()].map(engineOf))].sort()
  const engA = enginesOf(A).join('+') || 'old', engB = enginesOf(B).join('+') || 'old'
  if (engA !== engB) out.push(`engine: ${engA} → ${engB}`)
  const cats = new Map()
  let changed = 0, statusChanges = 0, totalA = 0, totalB = 0, added = 0, dropped = 0
  const slugs = [...new Set([...A.keys(), ...B.keys()])].sort()
  for (const slug of slugs) {
    const a = A.get(slug), b = B.get(slug)
    const cat = (b ?? a).category
    const c = cats.get(cat) ?? { repos: 0, changed: 0, rules: new Map() }
    cats.set(cat, c)
    c.repos++
    let lines
    if (!a) lines = [`only in ${labelB} (status ${b.status})`]
    else if (!b) lines = [`only in ${labelA} (status ${a.status})`]
    else {
      const d = diffSnapshots(a, b)
      lines = d.lines
      added += d.added; dropped += d.dropped
      if (a.status !== b.status) statusChanges++
      for (const [r, n] of d.ruleDeltas) c.rules.set(r, (c.rules.get(r) ?? 0) + n)
    }
    totalA += a?.check?.findings?.length ?? 0
    totalB += b?.check?.findings?.length ?? 0
    if (!lines.length) continue
    changed++; c.changed++
    out.push('', `${slug} [${cat}]`, ...lines.map((l) => `  ${l}`))
  }
  const catLines = []
  for (const [cat, c] of [...cats].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
    if (!c.changed) continue
    const rules = [...c.rules].filter(([, n]) => n).sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([r, n]) => `${r} ${n > 0 ? '+' : ''}${n}`)
    catLines.push(`  ${cat}: ${c.changed} of ${c.repos} repo(s) changed${rules.length ? ` — ${rules.join(', ')}` : ''}`)
  }
  if (catLines.length) out.push('', 'by category:', ...catLines)
  out.push('', changed
    ? `${changed} of ${slugs.length} repo(s) differ · ${statusChanges} status change(s) · findings ${totalA} → ${totalB} (+${added} new, −${dropped} dropped)`
    : `no differences — ${slugs.length} repo(s) compared`)
  return { text: out.join('\n'), differences: changed }
}

// ── score ─────────────────────────────────────────────────────────────────────────────────
export const DEFAULT_LABELS = path.join(HERE, 'labels.json')
export const DEFAULT_MISSES = path.join(HERE, 'misses.json')
export const DEFAULT_REPLAY = path.join(HERE, 'replay.json')
export const DEFAULT_CONFLICTS = path.join(HERE, 'label-conflicts.json')
export const DEFAULT_CANARIES = path.join(HERE, 'canaries', 'canaries.json')

function mustReadJson(file, what) {
  const j = readJson(file, 64 * 1024 * 1024)
  if (j == null) throw new Error(`${what} ${file} is missing or is not valid JSON`)
  return j
}

/** Score the snapshots of one label against the committed data; writes score.json beside them.
 *  `canaryLabel` names another snapshot set that holds the canary run (default: the same one). */
export function scoreLabel(snapshotsRoot, label, { labelsFile = DEFAULT_LABELS, missesFile = DEFAULT_MISSES, replayFile = DEFAULT_REPLAY, canariesFile = DEFAULT_CANARIES, conflictsFile = DEFAULT_CONFLICTS, canaryLabel = null, write = true } = {}) {
  const snapshots = readSnapshots(path.join(snapshotsRoot, label))
  const canarySnapshots = canaryLabel && canaryLabel !== label ? readSnapshots(path.join(snapshotsRoot, canaryLabel)) : snapshots
  const labelsDoc = mustReadJson(labelsFile, 'labels')
  const missesDoc = fs.existsSync(missesFile) ? mustReadJson(missesFile, 'misses') : { misses: [] }
  const replay = fs.existsSync(replayFile) ? mustReadJson(replayFile, 'replay') : null
  const canaries = fs.existsSync(canariesFile) ? mustReadJson(canariesFile, 'canaries').canaries : null
  const conflicts = fs.existsSync(conflictsFile) ? (mustReadJson(conflictsFile, 'label conflicts').labels ?? []).length : 0
  const score = scoreSnapshots({ conflicts, labels: labelsDoc.labels, misses: missesDoc.misses, snapshots, categories: new Map(Object.entries(labelsDoc.repos ?? {})), canaries, canarySnapshots, replay })
  score.label = label
  score.engine = [...new Set([...snapshots.values()].map(engineOf))].sort().join('+') || 'old' // #544
  if (write) writeJson(path.join(snapshotsRoot, label, 'score.json'), score)
  return { score, text: formatScore(score, label) }
}

/** #553 — whether the snapshot set in `dir` is a replay set (its snapshots are `kind: 'replay'`). */
export function isReplaySet(dir) {
  const snaps = readSnapshots(dir)
  return snaps.size > 0 && [...snaps.values()].every((s) => s.kind === 'replay')
}

/** #553 — score one or more replay sets (one per engine, typically) against replay-labels.json;
 *  writes each set's score.json. A set that is not a replay set is an error. The fixed 0.2.30
 *  aggregates of replay.json are printed beside them as history. */
export function scoreReplayLabels(snapshotsRoot, labels, { labelsFile = DEFAULT_REPLAY_LABELS, replayFile = DEFAULT_REPLAY, write = true } = {}) {
  const labelsDoc = mustReadJson(labelsFile, 'replay labels')
  const graded = validateReplayLabels(labelsDoc)
  const history = fs.existsSync(replayFile) ? replayScore(mustReadJson(replayFile, 'replay')) : null
  const scores = labels.map((label) => {
    const snapshots = readSnapshots(path.join(snapshotsRoot, label))
    const notReplay = [...snapshots.values()].filter((s) => s.kind !== 'replay').map((s) => s.slug)
    if (!snapshots.size || notReplay.length) throw new Error(`${label} is not a replay set${notReplay.length ? ` (${notReplay.slice(0, 5).join(', ')} ${notReplay.length === 1 ? 'is a normal snapshot' : 'are normal snapshots'})` : ' (no snapshots)'}; several labels in --score are for replay sets only`)
    const score = scoreReplay({ snapshots, labels: graded })
    score.label = label
    if (write) writeJson(path.join(snapshotsRoot, label, 'score.json'), score)
    return score
  })
  return { scores, text: formatReplayScore(scores, history) }
}

/** #585 — the slice scorecard: `labels` names normal and replay sets (at most one of each per
 *  engine), scored on the repos of corpus.json whose `slice` is `slice`, one column per engine.
 *  Writes nothing: a set's score.json stays the full scorecard's. */
export function scoreSliceLabels(snapshotsRoot, labels, slice, { corpus = DEFAULT_CORPUS, local = null, labelsFile = DEFAULT_LABELS, replayLabelsFile = DEFAULT_REPLAY_LABELS, practice = false } = {}) {
  const entries = loadCorpus({ corpus, local, practice })
  const members = new Map(entries.filter((e) => e.slice === slice).map((e) => [e.slug, { cssInJs: e.cssInJs === true }]))
  if (!members.size) throw new Error(`no repo of ${path.basename(corpus)}${practice ? "'s practice set" : ''} is in slice "${slice}" (slices: ${[...new Set(entries.map((e) => e.slice).filter(Boolean))].join(', ') || 'none'})`)
  const byEngine = new Map()
  for (const label of labels) {
    const snaps = readSnapshots(path.join(snapshotsRoot, label))
    if (!snaps.size) throw new Error(`${label} holds no snapshots`)
    const kinds = new Set([...snaps.values()].map((s) => (s.kind === 'replay' ? 'replay' : 'normal')))
    const engines = new Set([...snaps.values()].map(engineOf))
    if (kinds.size > 1 || engines.size > 1) throw new Error(`${label} mixes ${kinds.size > 1 ? 'normal and replay snapshots' : 'engines'}`)
    const [kind] = kinds, [engine] = engines
    if (!byEngine.has(engine)) byEngine.set(engine, { engine, normal: null, replay: null, sets: {} })
    const e = byEngine.get(engine)
    if (e[kind]) throw new Error(`two ${kind} sets of engine ${engine}: ${e[kind]} and ${label}`)
    e[kind] = label; e.sets[kind] = snaps
  }
  const labelsDoc = mustReadJson(labelsFile, 'labels')
  validateLabels(labelsDoc.labels)
  const anyReplay = [...byEngine.values()].some((e) => e.replay)
  const graded = anyReplay ? validateReplayLabels(mustReadJson(replayLabelsFile, 'replay labels')) : []
  const order = (x) => (x === 'old' ? 0 : x === 'learned' ? 1 : 2)
  const engines = [...byEngine.values()].sort((a, b) => order(a.engine) - order(b.engine) || (a.engine < b.engine ? -1 : 1)).map((e) => ({
    engine: e.engine, normal: e.normal, replay: e.replay,
    score: scoreSlice({ members, labels: labelsDoc.labels, snapshots: e.sets.normal ?? null, replaySnapshots: e.sets.replay ?? null, replayLabels: graded, crashesOf }),
  }))
  return { engines, text: formatSlice(slice, engines, practice ? { where: `the practice set of ${path.basename(corpus)}` } : {}) }
}

// ── setup ─────────────────────────────────────────────────────────────────────────────────
function which(name) {
  for (const d of String(process.env.PATH ?? '').split(path.delimiter)) {
    if (!d) continue
    const p = path.join(d, name)
    try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p } catch { /* next */ }
  }
  return null
}

/** The cache's bin directory: links to this node, its npm and corepack (never bun, #516: a
 *  `bun` link an older runner left there is removed). #604: `bun` is the bun the runner was given
 *  (`--bun <path>`, which main checks is the pinned bun first, #623), else null — #606: never looked
 *  up on the runner's PATH; it is run by its real path for a bun install only, and is on no
 *  child's PATH.
 *  `{ bin, tools }`, tools by absolute path. */
function prepareTools(cache, { bun = undefined } = {}) {
  const bin = path.join(cache, 'bin')
  fs.mkdirSync(bin, { recursive: true })
  const nodeDir = path.dirname(process.execPath)
  const link = (name, target) => {
    if (!target) return null
    const p = path.join(bin, name)
    try { fs.rmSync(p, { force: true }) } catch { /* none */ }
    fs.symlinkSync(fs.realpathSync(target), p)
    return p
  }
  const exists = (p) => { try { fs.accessSync(p, fs.constants.X_OK); return true } catch { return false } }
  fs.rmSync(path.join(bin, 'bun'), { force: true })
  const tools = {
    node: link('node', process.execPath),
    npm: link('npm', exists(path.join(nodeDir, 'npm')) ? path.join(nodeDir, 'npm') : null),
    npx: link('npx', exists(path.join(nodeDir, 'npx')) ? path.join(nodeDir, 'npx') : null),
    corepack: link('corepack', exists(path.join(nodeDir, 'corepack')) ? path.join(nodeDir, 'corepack') : null),
    bun: bunTool(bun), // #604: run by its absolute path for a bun install only; never on a child's PATH
    git: exists('/usr/bin/git') ? '/usr/bin/git' : which('git'),
  }
  return { bin, tools }
}

/** #604 — the bun to run: `given` (a path; null or undefined = none at all). #606: no automatic
 *  `which('bun')` — a bun runs only when it is handed in explicitly. Its real path when it is an
 *  executable regular file, else null. */
function bunTool(given) {
  const p = given ?? null
  if (!p) return null
  try { const real = fs.realpathSync(p); fs.accessSync(real, fs.constants.X_OK); return fs.statSync(real).isFile() ? real : null } catch { return null }
}

/** The cache layout (home, tmp, corepack, bin) every child runs against. The sandbox is set
 *  by the caller (`prepareSandbox`); `makeContext` alone never sandboxes. */
export function makeContext(cache, opts = {}) {
  const home = path.join(cache, 'runner-home'), gitHome = path.join(cache, 'git-home'), tmpRoot = path.join(cache, 'tmp'), corepackHome = path.join(cache, 'corepack')
  const st = storesOf(cache)
  for (const d of [cache, home, gitHome, tmpRoot, corepackHome, path.join(cache, 'home'), st.npm, st.pnpm, st.yarn, st.yarnGlobal, st.bun]) fs.mkdirSync(d, { recursive: true })
  const { bin, tools } = prepareTools(cache, { bun: opts.bun })
  return { cache, home, gitHome, tmpRoot, corepackHome, bin, tools, dna: DEFAULT_DNA, keep: false, sandbox: null, timeoutMs: 300_000, installTimeoutMs: 900_000, ...opts }
}

async function versionsOf(ctx, dnaPath) {
  const v = async (cmd, args) => { if (!cmd) return null; const r = await runProcess(cmd, args, { cwd: ctx.cache, env: strippedEnv(ctx, ctx.tmpRoot), timeoutMs: 30000 }); return r.code === 0 ? r.stdout.trim().split('\n')[0] : null }
  const pj = readJson(path.join(path.dirname(dnaPath), '..', 'package.json'), 1024 * 1024)
  const gitIn = path.dirname(dnaPath)
  const sha = await runProcess(ctx.tools.git, ['-C', gitIn, 'rev-parse', '--short', 'HEAD'], { cwd: ctx.cache, env: gitEnv(ctx, ctx.tmpRoot), timeoutMs: 30000 })
  const dirty = await runProcess(ctx.tools.git, ['-C', gitIn, 'status', '--porcelain', '--', '..'], { cwd: ctx.cache, env: gitEnv(ctx, ctx.tmpRoot), timeoutMs: 30000 })
  return {
    dna: pj?.version ?? null, dnaSha: sha.code === 0 ? sha.stdout.trim() + (dirty.code === 0 && dirty.stdout.trim() ? '+dirty' : '') : null,
    node: process.version, npm: await v(ctx.tools.npm, ['--version']), git: await v(ctx.tools.git, ['--version']),
    platform: `${process.platform}-${process.arch}`,
    ...(ctx.tools.bun ? { bun: await v(ctx.tools.bun, ['--version']) } : {}), // #604: only when the runner has a bun
  }
}

/** The repository this package is in (realpath of `git rev-parse --show-toplevel`), or the
 *  package directory when it is not in a git checkout. */
function repositoryRoot() {
  const r = spawnSync('git', ['-C', PKG_DIR, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 10000, env: { PATH: process.env.PATH, HOME: os.tmpdir(), GIT_CONFIG_NOSYSTEM: '1' } })
  return realOr(r.status === 0 && r.stdout.trim() ? r.stdout.trim() : PKG_DIR)
}
/** `p` with its longest existing leading part resolved through links (a cache that does not
 *  exist yet is placed where it will be). */
function realPlace(p) {
  let head = path.resolve(p), tail = []
  while (!fs.existsSync(head) && path.dirname(head) !== head) { tail.unshift(path.basename(head)); head = path.dirname(head) }
  return path.join(realOr(head), ...tail)
}

/**
 * #623 — whether `given` (a `--bun <path>`) is the pinned, reviewed bun, before anything is made:
 * `{ bun, version }` (its real path), or `{ id, error }` with a named reason:
 *   - `bun-not-found`: no executable regular file there;
 *   - `bun-version`: its `--version` is not BUN_PINNED (a newer one, or no version at all);
 *   - `bun-upgrade-needed`: it is older than BUN_PINNED.
 * The runner never downloads, installs or upgrades bun (no `bun upgrade`, no package manager).
 * `--version` is the only thing run: from `/`, with an environment of PATH and DO_NOT_TRACK only.
 */
export function checkBun(given, pinned = BUN_PINNED) {
  const named = (id, text) => ({ id, error: `[${id}] ${text}` })
  let real = null
  try { real = fs.realpathSync(given); fs.accessSync(real, fs.constants.X_OK); if (!fs.statSync(real).isFile()) real = null } catch { real = null }
  if (!real) return named('bun-not-found', `--bun ${given} is not an executable file; install bun ${pinned} yourself (the runner never downloads or installs bun), or leave --bun out (a bun repo is then skipped-unsupported [bun-missing])`)
  const r = spawnSync(real, ['--version'], { cwd: '/', env: { PATH: '/usr/bin:/bin', DO_NOT_TRACK: '1' }, encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] })
  const version = r.status === 0 ? String(r.stdout ?? '').trim() : ''
  if (version === pinned) return { bun: real, version }
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  if (m && compareVersions(m.slice(1, 4).map(Number), pinned.split('.').map(Number)) < 0) return named('bun-upgrade-needed', `--bun ${given} is bun ${version}, older than the pinned ${pinned}; the runner never upgrades bun (no \`bun upgrade\`, no download): upgrade it yourself, then run again`)
  return named('bun-version', `--bun ${given} ${version ? `is bun ${version}` : `printed no version (exit ${r.status ?? r.signal ?? r.error?.code})`}, not the pinned, reviewed ${pinned}; another bun needs its own review pass before the pin moves (#623)`)
}

// ── cli ───────────────────────────────────────────────────────────────────────────────────
/** #623 — why `--bun-unreviewed` (#606's fence) is refused now. */
export const BUN_UNREVIEWED_GONE = `--bun-unreviewed was removed in #623: the bun install path has had its review with a real bun, and --bun <path> runs only the pinned, reviewed bun ${BUN_PINNED}; leave the flag out`
const USAGE = `usage: npm run corpus -- [options]
  --only <slug>[,<slug>…]   run only these repos
  --category <c>            run only this category
  --jobs <n>                repos at a time (default 1, at most 8)
  --cache <dir>             cache directory (default ~/.cache/dna-corpus; never inside this repository)
  --label <name>            snapshot set name (default <dna version>-<git sha>, with -learned added for --engine learned)
  --engine <old|learned>    run dna with that engine (default old here, for comparable snapshot sets; dna's own default is learned since #694); the snapshots and the label record it
  --dna <path>              the bin/dna.mjs to test (default this package's)
  --timeout <s>             time limit of each dna step (default 300)
  --install-timeout <s>     time limit of the clone and of the install (default 900)
  --keep                    keep each repo's clone and node_modules
  --corpus <file>           a corpus list instead of corpus.json (corpus.local.json is then not read)
  --local <file>            a private list to merge in (default corpus.local.json, when present)
  --no-sandbox              run without the OS sandbox where there is none (not macOS); warns
  --bun <path>|none         the bun a bun repo is installed with (default none: a bun repo is skipped-unsupported [bun-missing]; bun is never looked up on the PATH). #623: only the pinned, reviewed bun ${BUN_PINNED} runs; another version is refused before anything is made ([bun-not-found], [bun-version], [bun-upgrade-needed])
  --compare <a> <b>         print the differences between two snapshot sets and exit
  --score <label>           score a snapshot set against the graded labels, print the scorecard, write score.json beside the snapshots and exit
  --canary-label <label>    with --score: the snapshot set that holds the canary run (default: the same set)
  --labels <file>           with --score: labels file instead of labels.json
  --sweep <file>            after the base steps, run check again once per set the file lists ({ "sets": [{ "name", "learn"?, "nearMatch"?, "dna"? }] }), each into its own snapshot set <label>+<name>
  --replay                  replay mode (#553): for each repo with a t0 in replay.json, dna start at t0, then dna check --base=<parent> on each of the ${REPLAY_COMMITS} first-parent commits after it (default label <dna version>-<git sha>[-learned]-replay); score with --score <label>[,<label>…]
  --replay-commits <n>      with --replay: how many commits per repo (default ${REPLAY_COMMITS})
  --replay-select <all|style>  with --replay: every commit that changes the subdir (all, the default), or only those that touch styling (style, #569)
  --replay-labels <file>    with --score of a replay set: graded blocks from this file instead of replay-labels.json
  --practice                the practice set (#607): the repos of corpus.json's practice section (replay: its t0s; --score … --slice: practice-labels.json and practice-replay-labels.json)
  --slice <name>            with --score: the slice scorecard (#585) of the corpus.json repos in that slice (${SLICES.join(', ')}); --score then takes normal and replay sets, at most one of each per engine, comma-separated; writes nothing`

export function parseArgs(argv) {
  const o = { only: null, category: null, jobs: 1, cache: DEFAULT_CACHE, label: null, dna: DEFAULT_DNA, timeout: 300, installTimeout: 900, keep: false, corpus: null, local: undefined, compare: null, score: null, canaryLabel: null, labels: null, engine: 'old', noSandbox: false, sweep: null, replay: false, replayLabels: null, replayCommits: null, replaySelect: null, slice: null, practice: false, help: false }
  const need = (i, flag) => { if (i >= argv.length || argv[i].startsWith('--')) throw new Error(`${flag} needs a value`); return argv[i] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    switch (a) {
      case '--only': o.only = need(++i, a).split(',').map((s) => s.trim()).filter(Boolean); break
      case '--category': o.category = need(++i, a); break
      case '--jobs': o.jobs = Number(need(++i, a)); if (!Number.isInteger(o.jobs) || o.jobs < 1 || o.jobs > 8) throw new Error('--jobs must be a whole number from 1 to 8'); break
      case '--cache': o.cache = path.resolve(need(++i, a)); break
      case '--label': o.label = need(++i, a); break
      case '--engine': o.engine = need(++i, a); if (!['old', 'learned'].includes(o.engine)) throw new Error(`--engine is ${JSON.stringify(o.engine)}, which is not an engine — write old or learned`); break
      case '--dna': o.dna = path.resolve(need(++i, a)); break
      case '--timeout': o.timeout = Number(need(++i, a)); if (!(o.timeout > 0)) throw new Error('--timeout must be a number of seconds'); break
      case '--install-timeout': o.installTimeout = Number(need(++i, a)); if (!(o.installTimeout > 0)) throw new Error('--install-timeout must be a number of seconds'); break
      case '--keep': o.keep = true; break
      case '--corpus': o.corpus = path.resolve(need(++i, a)); break
      case '--local': o.local = path.resolve(need(++i, a)); break
      case '--compare': o.compare = [need(++i, a), need(++i, a)]; break
      case '--score': o.score = need(++i, a); break
      case '--canary-label': o.canaryLabel = need(++i, a); break
      case '--labels': o.labels = path.resolve(need(++i, a)); break
      case '--no-sandbox': o.noSandbox = true; break
      case '--bun': { const v = need(++i, a); o.bun = v === 'none' ? null : path.resolve(v); break }
      case '--bun-unreviewed': throw new Error(BUN_UNREVIEWED_GONE)
      case '--sweep': o.sweep = path.resolve(need(++i, a)); break
      case '--replay': o.replay = true; break
      case '--replay-labels': o.replayLabels = path.resolve(need(++i, a)); break
      case '--replay-commits': o.replayCommits = Number(need(++i, a)); if (!Number.isInteger(o.replayCommits) || o.replayCommits < 1 || o.replayCommits > 1000) throw new Error('--replay-commits must be a whole number from 1 to 1000'); break
      case '--replay-select': o.replaySelect = need(++i, a); if (!REPLAY_SELECTS.includes(o.replaySelect)) throw new Error(`--replay-select is ${JSON.stringify(o.replaySelect)} — write ${REPLAY_SELECTS.join(' or ')}`); break
      case '--practice': o.practice = true; break
      case '--slice': o.slice = need(++i, a); if (!SLICES.includes(o.slice)) throw new Error(`--slice is ${JSON.stringify(o.slice)} — write ${SLICES.join(' or ')}`); break
      case '--help': case '-h': o.help = true; break
      default: throw new Error(`unknown option ${a}`)
    }
  }
  // #553 — `--score a,b`: several snapshot sets, each a replay set (checked when they are read)
  for (const l of [o.label, ...(o.score == null ? [] : o.score.split(',')), o.canaryLabel, ...(o.compare ?? [])]) if (l != null && !/^[A-Za-z0-9._+-]+$/.test(l)) throw new Error(`label "${l}" may hold only letters, digits and . _ + -`)
  if (o.replay && o.sweep) throw new Error('--replay and --sweep cannot be combined')
  if (!o.replay && (o.replayCommits != null || o.replaySelect != null)) throw new Error(`${o.replayCommits != null ? '--replay-commits' : '--replay-select'} only means something with --replay`)
  // #607 — the practice set: corpus.json's practice section (or that of --corpus), never a local list
  if (o.practice && o.local !== undefined) throw new Error('--practice reads the practice set of corpus.json; --local means nothing with it')
  if (o.practice && (o.compare || o.sweep)) throw new Error(`--practice means nothing with ${o.compare ? '--compare' : '--sweep'}`)
  if (o.practice && o.score && !o.slice) throw new Error('--practice with --score needs --slice: the practice set is scored by the slice scorecard')
  return o
}

export async function main(argv = process.argv.slice(2)) {
  let o
  try { o = parseArgs(argv) } catch (e) { console.error(`✗ ${e.message}\n${USAGE}`); return 1 }
  if (o.help) { console.log(USAGE); return 0 }
  if (!o.score && (o.canaryLabel || o.labels || o.slice)) { console.error(`✗ ${o.canaryLabel ? '--canary-label' : o.labels ? '--labels' : '--slice'} only means something with --score`); return 1 }
  const repoRoot = repositoryRoot()
  if (isInside(repoRoot, realPlace(o.cache))) { console.error(`✗ the cache ${o.cache} is inside the repository ${repoRoot}; snapshots and clones never go into the repository`); return 1 }
  const snapshotsRoot = path.join(o.cache, 'snapshots')
  if (o.compare) {
    try {
      const { text, differences } = compareLabels(snapshotsRoot, o.compare[0], o.compare[1])
      console.log(text)
      return differences ? 1 : 0
    } catch (e) { console.error(`✗ ${e.message}`); return 1 }
  }
  if (o.score) {
    try {
      // #553 — a replay set (or several, comma-separated) gets the replay scorecard
      const labels = o.score.split(',')
      if (o.slice) { // #585 — the slice scorecard: normal and replay sets side by side, per engine
        if (o.canaryLabel) throw new Error('--canary-label means nothing with --slice')
        const { text } = scoreSliceLabels(snapshotsRoot, labels, o.slice, { corpus: o.corpus ?? DEFAULT_CORPUS, local: o.practice ? null : o.local !== undefined ? o.local : o.corpus ? null : DEFAULT_LOCAL, ...(o.practice ? { practice: true, labelsFile: PRACTICE_LABELS, replayLabelsFile: PRACTICE_REPLAY_LABELS } : {}), ...(o.labels ? { labelsFile: o.labels } : {}), ...(o.replayLabels ? { replayLabelsFile: o.replayLabels } : {}) })
        console.log(text)
        return 0
      }
      if (labels.length > 1 || isReplaySet(path.join(snapshotsRoot, labels[0]))) {
        if (o.labels || o.canaryLabel) throw new Error(`${o.labels ? '--labels' : '--canary-label'} means nothing for a replay set (its grades are in replay-labels.json; --replay-labels names another file)`)
        const { text } = scoreReplayLabels(snapshotsRoot, labels, { ...(o.replayLabels ? { labelsFile: o.replayLabels } : {}) })
        console.log(text)
        console.log(`score → ${labels.map((l) => path.join(snapshotsRoot, l, 'score.json')).join(', ')}`)
        return 0
      }
      if (o.replayLabels) throw new Error('--replay-labels only means something with --score of a replay set')
      const { text } = scoreLabel(snapshotsRoot, o.score, { ...(o.labels ? { labelsFile: o.labels } : {}), canaryLabel: o.canaryLabel })
      console.log(text)
      console.log(`score → ${path.join(snapshotsRoot, o.score, 'score.json')}`)
      return 0
    } catch (e) { console.error(`✗ ${e.message}`); return 1 }
  }
  if (o.replayLabels) { console.error('✗ --replay-labels only means something with --score'); return 1 }
  if (!fs.existsSync(o.dna)) { console.error(`✗ --dna ${o.dna} does not exist`); return 1 }

  let entries
  try { entries = loadCorpus({ corpus: o.corpus ?? DEFAULT_CORPUS, local: o.practice ? null : o.local !== undefined ? o.local : o.corpus ? null : DEFAULT_LOCAL, practice: o.practice }) } catch (e) { console.error(`✗ ${e.message}`); return 1 }
  if (o.only) {
    const unknown = o.only.filter((s) => !entries.some((e) => e.slug === s))
    if (unknown.length) { console.error(`✗ no corpus entry named ${unknown.join(', ')}`); return 1 }
    entries = entries.filter((e) => o.only.includes(e.slug))
  }
  if (o.category) {
    if (!entries.some((e) => e.category === o.category)) { console.error(`✗ no corpus entry in category ${o.category}`); return 1 }
    entries = entries.filter((e) => e.category === o.category)
  }
  // #553 — replay mode: only the repos replay.json gives a t0, each with its t0
  if (o.replay) {
    let t0s
    // #607 — the practice set's t0s are in its own section of corpus.json (pinned, or by the t0 rule)
    try { t0s = o.practice ? practiceT0s(mustReadJson(o.corpus ?? DEFAULT_CORPUS, 'corpus'), loadCorpus({ corpus: o.corpus ?? DEFAULT_CORPUS, practice: true }).map((e) => e.slug)) : replayT0s(mustReadJson(DEFAULT_REPLAY, 'replay')) } catch (e) { console.error(`✗ ${e.message}`); return 1 }
    const missing = [...t0s.keys()].filter((slug) => !entries.some((e) => e.slug === slug) && !o.only && !o.category)
    if (missing.length) { console.error(`✗ replay.json names repo(s) the corpus list does not: ${missing.join(', ')}`); return 1 }
    entries = entries.filter((e) => t0s.has(e.slug)).map((e) => ({ ...e, t0: t0s.get(e.slug) }))
    if (!entries.length) { console.error('✗ no repo to replay: none of the selected repos has a t0 in replay.json'); return 1 }
  }

  const cache = o.cache
  let sweep = null
  if (o.sweep) { try { sweep = readSweep(o.sweep) } catch (e) { console.error(`✗ ${e.message}`); return 1 } }
  // #623 — only the pinned, reviewed bun runs; checked before the cache or anything in it is made
  if (o.bun) {
    const b = checkBun(o.bun)
    if (b.error) { console.error(`✗ ${b.error}`); return 1 }
    console.log(`ℹ bun ${b.version} (${b.bun}): the pinned, reviewed bun (#623)`)
    o.bun = b.bun // the checked real path is the one that runs
  }
  const ctx = makeContext(cache, { ...(o.bun !== undefined ? { bun: o.bun } : {}), dna: o.dna, keep: o.keep, timeoutMs: o.timeout * 1000, installTimeoutMs: o.installTimeout * 1000, sweep, ...(o.replay ? { replayCommits: o.replayCommits ?? REPLAY_COMMITS, replaySelect: o.replaySelect ?? 'all' } : {}) })
  const { tmpRoot } = ctx
  if (!ctx.tools.git) { console.error('✗ git not found'); return 1 }
  // DNA_CORPUS_TEST_SANDBOX=unavailable (test/corpus-runner.test.mjs): behave as on a platform
  // with no OS sandbox. It can only take the sandbox away, and the run is then refused unless
  // --no-sandbox is given, so it cannot weaken a run that did not ask for that.
  const sandbox = process.env.DNA_CORPUS_TEST_SANDBOX === 'unavailable' ? { error: 'the OS sandbox is unavailable (DNA_CORPUS_TEST_SANDBOX=unavailable)' } : prepareSandbox(cache)
  if (sandbox.error) {
    if (!o.noSandbox) { console.error(`✗ ${sandbox.error}. The runner runs the install and dna inside the OS sandbox; to run without it, pass --no-sandbox`); return 1 }
    console.error(`⚠ --no-sandbox: ${sandbox.error} — the install and dna run with no OS sandbox; only the screen and the install refusals stand between a repo and this machine`)
  } else {
    ctx.sandbox = sandbox
    if (o.noSandbox) console.error('ℹ --no-sandbox ignored: the OS sandbox is available, and is used')
  }
  ctx.versions = await versionsOf(ctx, o.dna)
  ctx.engine = o.engine
  ctx.label = o.label ?? `${ctx.versions.dna ?? 'unknown'}-${ctx.versions.dnaSha ?? 'nogit'}${o.engine === 'old' ? '' : `-${o.engine}`}${o.replay ? '-replay' : ''}`
  if (!/^[A-Za-z0-9._+-]+$/.test(ctx.label)) ctx.label = ctx.label.replace(/[^A-Za-z0-9._+-]/g, '_')
  ctx.snapshots = path.join(snapshotsRoot, ctx.label)
  fs.mkdirSync(ctx.snapshots, { recursive: true })
  keepOnSignal = o.keep
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)

  console.log(`dna corpus${o.replay ? ' replay' : ''} — ${entries.length} repo(s), label ${ctx.label}, dna ${ctx.versions.dna} (${o.dna}), sandbox ${ctx.sandbox?.kind ?? 'NONE'}, cache ${cache}`)
  const results = new Array(entries.length)
  let next = 0
  const worker = async () => {
    while (next < entries.length) {
      const i = next++
      const e = entries[i]
      const snap = o.replay ? await runReplayEntry(e, ctx) : await runEntry(e, ctx)
      results[i] = snap
      const crashes = crashesOf(snap)
      const mark = snap.status === 'ok' && !crashes.length ? '✓' : NOT_FAILURES.includes(snap.status) && snap.status !== 'ok' && !crashes.length ? '•' : '✗'
      const rs = snap.replay?.summary
      const f = snap.check?.summary ? ` · ${snap.check.summary.errors} error(s), ${snap.check.summary.warnings} warning(s)`
        : rs ? ` · ${rs.commits} commit(s) replayed: ${rs.blocked} blocked, ${rs['warnings-only']} warnings only, ${rs.passed} passed, ${rs['nothing-checked']} nothing checked${REPLAY_COMMIT_STATUSES.slice(4).filter((k) => rs[k]).map((k) => `, ${rs[k]} ${k}`).join('')}` : ''
      const sweepErrors = (snap.sweepSnapshots ?? []).filter((x) => x.sweep?.error).map((x) => `${x.sweep.name}: ${x.sweep.error}`)
      if (sweepErrors.length) console.log(`  ⚠ ${e.slug} sweep set(s) not run — ${sweepErrors.join('; ')}`)
      console.log(`${mark} ${e.slug} [${e.category}] ${snap.status}${snap.execConfig?.enabled === false ? ' (--no-exec-config)' : ''}${f}${snap.reason ? ` — ${snap.reason}` : ''}${crashes.length ? ` — ${crashes.join('; ')}` : ''}`)
    }
  }
  await Promise.all(Array.from({ length: Math.min(o.jobs, entries.length) }, worker))

  // cleanup checks
  const leftover = leftoverGroups()
  const strays = []
  if (!o.keep) {
    for (const root of [path.join(cache, 'work'), path.join(cache, 'home')]) if (fs.existsSync(root)) for (const n of fs.readdirSync(root)) strays.push(path.join(root, n))
  }
  for (const n of fs.existsSync(tmpRoot) ? fs.readdirSync(tmpRoot) : []) { fs.rmSync(path.join(tmpRoot, n), { recursive: true, force: true }) }
  const summary = { label: ctx.label, engine: ctx.engine ?? 'old', versions: ctx.versions, sandbox: ctx.sandbox?.kind ?? 'none', repos: results.map((s) => ({ slug: s.slug, category: s.category, status: s.status, reason: s.reason, ...(s.execConfig ? { execConfig: s.execConfig } : {}), crashes: crashesOf(s) })) }
  writeJson(path.join(ctx.snapshots, '_run.json'), makeNormaliser([[cache, '<cache>'], [PKG_DIR, '<dna>'], [os.homedir(), '<home>']])(summary))

  const failures = results.filter((s) => crashesOf(s).length || (s.sweepSnapshots ?? []).some((x) => crashesOf(x).length) || !NOT_FAILURES.includes(s.status))
  const by = countBy(results, (s) => s.status)
  console.log('')
  for (const st of STATUSES) if (by.get(st)) console.log(`  ${st}: ${by.get(st)}`)
  for (const s of results.filter((x) => x.status !== 'ok' && NOT_FAILURES.includes(x.status))) console.log(`  • ${s.slug} ${s.status}: ${s.reason}`)
  if (leftover.length) console.log(`✗ ${leftover.length} process group(s) were still running after the run and were killed`)
  if (strays.length) console.log(`✗ left in the cache after the run: ${strays.join(', ')}`)
  console.log(`snapshots → ${ctx.snapshots}`)
  if (sweep) {
    for (const set of sweep) {
      const label = `${ctx.label}+${set.name}`
      writeJson(path.join(snapshotsRoot, label, '_run.json'), makeNormaliser([[cache, '<cache>'], [PKG_DIR, '<dna>'], [os.homedir(), '<home>']])({ ...summary, label, sweep: set, repos: results.map((s) => { const x = (s.sweepSnapshots ?? []).find((y) => y.label === label) ?? s; return { slug: x.slug, category: x.category, status: x.status, reason: x.reason, crashes: crashesOf(x) } }) }))
    }
    console.log(`sweep → ${sweep.length} more snapshot set(s): ${sweep.map((s) => `${ctx.label}+${s.name}`).join(', ')}`)
  }
  console.log(failures.length || leftover.length || strays.length ? `✗ ${failures.length} failure(s)` : `✓ ${results.length} repo(s), 0 failures`)
  return failures.length || leftover.length || strays.length ? 1 : 0
}

if (process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url) {
  main().then((code) => { process.exitCode = code })
}
