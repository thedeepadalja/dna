#!/usr/bin/env node
/**
 * Issue #607 — the draw of new public React/TS repos by the rule ADR-0006 fixes for the held-out
 * test ("React/TS slice and held-out protocol", steps 1 to 4), with a seed of its own. It draws the
 * PRACTICE set (seed `dna-practice-607-1`, about 40 repos, tunable freely); the held-out draw
 * (seed `dna-heldout-585-1`, 0.2.38) is a later, separate run of the same rule.
 *
 *   node test/corpus/draw.mjs pool  --day <YYYY-MM-DD> --out <dir>           # step 1: the pool (GitHub search)
 *   node test/corpus/draw.mjs check --pool <dir>/pool.json --seed <seed> --accept <n> --out <dir>
 *                                                                              # steps 2-4: exclusions, order, checks
 *
 * Reads only GitHub's REST API, through `gh api` (repository metadata, git trees, package.json
 * contents). Nothing is cloned, installed or run. `--out` must be outside this repository: the
 * pool list stays local; corpus.json records its size and sha256 (`poolHash`).
 *
 * Disjointness. The corpus and every earlier draw are excluded by `drawExclusions`: the repos of
 * corpus.json (`repos`), of its practice section (`practice.repos`, `practice.refused`), of
 * corpus.local.json, and of `heldout.json` when there is one. The held-out rule (ADR-0006 step 2)
 * excludes "every repo of corpus.json", so a practice repo can never be drawn into the held-out set.
 *
 * Where the protocol leaves a choice open, the choice made here (recorded in corpus.json `practice.draw`):
 *   - one `created:` qualifier per query: the window, clipped to D − 180 days (GitHub keeps only one
 *     `created:` qualifier of a query, so the protocol's two are written as one);
 *   - each window is paged with `sort=stars&order=desc`; a window whose pages give fewer repos than
 *     its `total_count`, or that answers `incomplete_results`, is recorded (`shortWindows`);
 *   - a git tree GitHub truncates is rejected (`tree-truncated`): the checks cannot be read whole;
 *   - "depends on" is `dependencies` or `devDependencies` of the app package.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { normaliseValueKey, replayKey } from './score.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_CORPUS = path.join(HERE, 'corpus.json')
export const DEFAULT_LOCAL = path.join(HERE, 'corpus.local.json')
export const DEFAULT_HELDOUT = path.join(HERE, 'heldout.json')

/** The seeds. The held-out draw's is fixed by ADR-0006 step 3; the practice draw's is its own. */
export const HELDOUT_SEED = 'dna-heldout-585-1'
export const PRACTICE_SEED = 'dna-practice-607-1'

// ── step 1: the pool ──────────────────────────────────────────────────────────────────────
export const STAR_FLOOR = 50
export const FIRST_YEAR = 2008
const DAY_MS = 86400000
const iso = (t) => new Date(t).toISOString().slice(0, 10)
const dayMs = (d) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) throw new Error(`day ${JSON.stringify(d)} is not YYYY-MM-DD`); return Date.parse(`${d}T00:00:00Z`) }

/** The fixed part of the search query on day D (ADR-0006 step 1), without the `created:` window. */
export function baseQuery(day) {
  const d = dayMs(day)
  return `language:TypeScript stars:>=${STAR_FLOOR} pushed:>=${iso(d - 365 * DAY_MS)} fork:false archived:false`
}
/** The latest creation day a repo may have (D − 180 days). */
export const createdLimit = (day) => iso(dayMs(day) - 180 * DAY_MS)
/** The calendar-year windows from 2008 to D's year, the last one clipped to D − 180 days. */
export function yearWindows(day) {
  const limit = createdLimit(day), out = []
  for (let y = FIRST_YEAR; y <= Number(day.slice(0, 4)); y++) {
    const from = `${y}-01-01`, to = `${y}-12-31` < limit ? `${y}-12-31` : limit
    if (from <= to) out.push({ from, to })
  }
  return out
}
/** A window split into two halves of its date range (a window of one day cannot be split). */
export function splitWindow({ from, to }) {
  const a = dayMs(from), b = dayMs(to)
  if (a >= b) return null
  const mid = a + Math.floor((b - a) / DAY_MS / 2) * DAY_MS
  return [{ from, to: iso(mid) }, { from: iso(mid + DAY_MS), to }]
}
export const windowQuery = (day, w) => `${baseQuery(day)} created:${w.from}..${w.to}`

/** The sha256 of the pool's sorted `full_name` list, one per line. */
export function poolHash(names) {
  return crypto.createHash('sha256').update([...names].sort().join('\n')).digest('hex')
}

// ── step 2: exclusions ────────────────────────────────────────────────────────────────────
export const LICENCES = Object.freeze(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'MPL-2.0', '0BSD', 'Unlicense', 'CC0-1.0', 'GPL-2.0', 'GPL-3.0', 'LGPL-2.1', 'LGPL-3.0', 'AGPL-3.0'])
export const NAME_EXCLUDED = /(^|[-_.])(templates?|starters?|boilerplates?|scaffold|examples?|demos?|tutorials?|course|clone)($|[-_.])/i
export const MAX_SIZE_KB = 500000

/** Why the API's own fields exclude a repo (ADR-0006 step 2), or null. */
export function fieldExclusion(r) {
  if (r.fork) return 'fork'
  if (r.archived) return 'archived'
  if (r.disabled) return 'disabled'
  if (r.is_template) return 'template'
  if (r.mirror_url) return 'mirror'
  if (typeof r.size === 'number' && r.size > MAX_SIZE_KB) return 'size'
  if (!LICENCES.includes(r.license?.spdx_id)) return 'licence'
  if (NAME_EXCLUDED.test(String(r.name ?? r.full_name?.split('/')[1] ?? ''))) return 'name'
  return null
}

const ownerName = (url) => { const m = /^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(String(url ?? '')); return m ? m[1].toLowerCase() : null }
const readIf = (f) => (f && fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null)
const reposOf = (doc) => (Array.isArray(doc) ? doc : Array.isArray(doc?.repos) ? doc.repos : [])

/** Every repo a draw must leave out, as lower-case `owner/name`: corpus.json's repos, its practice
 *  section (the drawn repos and the ones the runner refused), corpus.local.json, and heldout.json's
 *  repos and refused ones. The held-out rule's "every repo of corpus.json" covers the practice
 *  section, so the two draws can never share a repo. */
export function drawExclusions({ corpus = readIf(DEFAULT_CORPUS), local = readIf(DEFAULT_LOCAL), heldout = readIf(DEFAULT_HELDOUT) } = {}) {
  const out = new Set()
  const add = (list) => { for (const e of list ?? []) { const n = ownerName(e?.url); if (n) out.add(n) } }
  add(reposOf(corpus)); add(corpus?.practice?.repos); add(corpus?.practice?.refused)
  add(reposOf(local))
  add(reposOf(heldout)); add(heldout?.refused)
  return out
}

// ── step 3: the order ─────────────────────────────────────────────────────────────────────
/** sha256(seed + "\n" + full_name in lower case), hex: the candidates are taken in ascending order. */
export const orderKey = (seed, fullName) => crypto.createHash('sha256').update(`${seed}\n${String(fullName).toLowerCase()}`).digest('hex')
export function orderCandidates(seed, names) {
  return [...names].map((n) => ({ full_name: n, key: orderKey(seed, n) })).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

// ── step 4: the checks ────────────────────────────────────────────────────────────────────
export const FRAMEWORKS = Object.freeze(['next', 'vite', 'react-scripts', '@remix-run/react', '@react-router/dev', 'gatsby', '@docusaurus/core', '@tanstack/react-start', '@rsbuild/core', 'webpack'])
export const CSS_IN_JS = Object.freeze(['@mui/material', '@mui/joy', '@chakra-ui/react', '@mantine/core', 'styled-components', '@emotion/react', '@emotion/styled', '@vanilla-extract/css', '@pandacss/dev', '@linaria/core', '@stitches/react', '@stylexjs/stylex'])
const APP_SKIP = new Set(['node_modules', 'examples', 'fixtures', 'test', 'tests', '__tests__', 'e2e', 'docs'])
const COUNT_SKIP = new Set(['node_modules', 'dist', 'build', '.next', 'public'])
const STYLE_EXT = /\.(css|scss|sass|less)$/i
const depsOf = (pkg) => ({ ...(pkg?.devDependencies ?? {}), ...(pkg?.dependencies ?? {}) })
const has = (pkg, name) => Object.prototype.hasOwnProperty.call(depsOf(pkg), name)

/** Whether one package.json is a React app package by step 4's first check. */
export function isReactApp(pkg) {
  if (!pkg || typeof pkg !== 'object') return false
  return has(pkg, 'react') && has(pkg, 'react-dom') && FRAMEWORKS.some((f) => has(pkg, f)) && !has(pkg, 'react-native')
}

/** The package.json paths step 4 may pick from, in its order: depth 0 to 3 (the root's is depth
 *  0), no path through a skipped or dot directory, shallowest first, then the path that sorts first. */
export function appPackageCandidates(paths) {
  return paths.filter((p) => {
    const parts = p.split('/')
    if (parts[parts.length - 1] !== 'package.json' || parts.length - 1 > 3) return false
    return parts.slice(0, -1).every((d) => !APP_SKIP.has(d) && !d.startsWith('.'))
  }).sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : a > b ? 1 : 0))
}

/** The files under `subdir` outside the directories the counts skip. */
function filesUnder(paths, subdir) {
  const pre = subdir === '.' ? '' : `${subdir}/`
  return paths.filter((p) => p.startsWith(pre)).map((p) => p.slice(pre.length)).filter((rel) => rel.split('/').slice(0, -1).every((d) => !COUNT_SKIP.has(d)))
}

/** Steps 4b-4d on an app package found at `subdir`: { ok, reason?, tsx, styleFiles, cssInJs }. */
export function judgeApp(paths, subdir, pkg) {
  const files = filesUnder(paths, subdir)
  const tsx = files.filter((f) => f.endsWith('.tsx')).length
  const styleFiles = files.filter((f) => STYLE_EXT.test(f)).length
  const cssInJs = CSS_IN_JS.some((n) => has(pkg, n))
  if (tsx < 20) return { ok: false, reason: 'too-few-tsx', tsx, styleFiles, cssInJs }
  if (!styleFiles && !has(pkg, 'tailwindcss') && !cssInJs) return { ok: false, reason: 'no-styling', tsx, styleFiles, cssInJs }
  return { ok: true, tsx, styleFiles, cssInJs }
}

/** A one-line stack from the app package's dependencies (corpus.json `stack`). */
export function stackOf(pkg) {
  const d = depsOf(pkg), v = (n) => `${n} ${d[n]}`
  const parts = [...FRAMEWORKS.filter((f) => f in d).map(v), v('react')]
  for (const n of ['tailwindcss', ...CSS_IN_JS, 'sass', 'less']) if (n in d) parts.push(v(n))
  return parts.join(' + ')
}

// ── the GitHub API, through gh ──────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms))
async function gh(args, { raw = false, tries = 5 } = {}) {
  for (let t = 1; ; t++) {
    const r = spawnSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    if (r.status === 0) return raw ? r.stdout : JSON.parse(r.stdout)
    const err = `${r.stderr || ''}${r.stdout || ''}`.slice(0, 400)
    if (/HTTP 404|Not Found/.test(err)) return null
    if (t >= tries) throw new Error(`gh api ${args.join(' ')}: ${err}`)
    const limited = /rate limit|HTTP 403|HTTP 429|secondary/i.test(err)
    process.stderr.write(`  gh api retry ${t} (${limited ? 'rate limited, 65 s' : `${5 * t} s`}): ${err.split('\n')[0].slice(0, 160)}\n`)
    await sleep(limited ? 65000 : 5000 * t)
  }
}

async function searchWindow(day, w, log) {
  const q = windowQuery(day, w)
  const first = await gh(['-X', 'GET', 'search/repositories', '-f', `q=${q}`, '-f', 'per_page=100', '-f', 'page=1', '-f', 'sort=stars', '-f', 'order=desc'])
  await sleep(2600)
  if (first.total_count > 1000) return { split: true, total: first.total_count }
  const items = [...first.items]
  let incomplete = !!first.incomplete_results
  for (let page = 2; (page - 1) * 100 < first.total_count; page++) {
    const r = await gh(['-X', 'GET', 'search/repositories', '-f', `q=${q}`, '-f', 'per_page=100', '-f', `page=${page}`, '-f', 'sort=stars', '-f', 'order=desc'])
    await sleep(2600)
    incomplete ||= !!r.incomplete_results
    items.push(...r.items)
    if (!r.items.length) break
  }
  log(`  ${w.from}..${w.to}: ${first.total_count} (${items.length} read${incomplete ? ', incomplete' : ''})`)
  return { split: false, total: first.total_count, items, incomplete }
}

const KEEP = ['id', 'full_name', 'name', 'html_url', 'default_branch', 'fork', 'archived', 'disabled', 'is_template', 'mirror_url', 'size', 'stargazers_count', 'pushed_at', 'created_at']
export async function buildPool(day, log = console.log) {
  const queue = yearWindows(day), windows = [], byId = new Map()
  while (queue.length) {
    const w = queue.shift()
    const r = await searchWindow(day, w, log)
    if (r.split) {
      const halves = splitWindow(w)
      if (!halves) throw new Error(`window ${w.from}..${w.to} has ${r.total} results and cannot be split`)
      queue.unshift(...halves)
      continue
    }
    windows.push({ ...w, total: r.total, read: r.items.length, incomplete: r.incomplete })
    for (const it of r.items) if (!byId.has(it.id)) byId.set(it.id, { ...Object.fromEntries(KEEP.map((k) => [k, it[k] ?? null])), license: it.license ? { spdx_id: it.license.spdx_id } : null })
  }
  const repos = [...byId.values()]
  return { schema: 1, day, query: baseQuery(day), createdLimit: createdLimit(day), sort: 'stars desc', windows, size: repos.length, poolHash: poolHash(repos.map((r) => r.full_name)), repos }
}

/** The app package and the checks of one candidate at its default branch's head. */
export async function checkCandidate(repo) {
  const full = repo.full_name
  const sha = (await gh(['-H', 'Accept: application/vnd.github.sha', `repos/${full}/commits/${encodeURIComponent(repo.default_branch)}`], { raw: true }))?.trim()
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) return { outcome: 'head-unreadable' }
  const tree = await gh([`repos/${full}/git/trees/${sha}?recursive=1`])
  if (!tree) return { outcome: 'head-unreadable', sha }
  if (tree.truncated) return { outcome: 'tree-truncated', sha }
  const paths = tree.tree.filter((t) => t.type === 'blob').map((t) => t.path)
  for (const p of appPackageCandidates(paths)) {
    const text = await gh(['-H', 'Accept: application/vnd.github.raw', `repos/${full}/contents/${p.split('/').map(encodeURIComponent).join('/')}?ref=${sha}`], { raw: true })
    let pkg = null
    try { pkg = JSON.parse(text) } catch { continue }
    if (!isReactApp(pkg)) continue
    const subdir = p === 'package.json' ? '.' : p.slice(0, -'/package.json'.length)
    const j = judgeApp(paths, subdir, pkg)
    if (!j.ok) return { outcome: j.reason, sha, subdir, tsx: j.tsx }
    return { outcome: 'accepted', sha, subdir, tsx: j.tsx, cssInJs: j.cssInJs, stack: stackOf(pkg) }
  }
  return { outcome: 'no-app-package', sha }
}

/** A corpus.json entry for an accepted candidate (ADR-0006 step 5; `category` is the set's). */
export function entryFor(repo, c, category) {
  const [owner, name] = repo.full_name.split('/')
  return { slug: `${owner}__${name}`, url: `https://github.com/${repo.full_name}`, sha: c.sha, subdir: c.subdir, category, stack: c.stack, slice: 'react-ts', cssInJs: c.cssInJs }
}

export async function draw({ pool, seed, accept, category, exclusions = drawExclusions(), check = checkCandidate, log = console.log }) {
  const excluded = {}
  const kept = pool.repos.filter((r) => {
    const why = exclusions.has(r.full_name.toLowerCase()) ? 'drawn-or-corpus' : fieldExclusion(r)
    if (why) excluded[why] = (excluded[why] ?? 0) + 1
    return !why
  })
  const byName = new Map(kept.map((r) => [r.full_name, r]))
  const examined = [], accepted = []
  for (const { full_name, key } of orderCandidates(seed, byName.keys())) {
    if (accepted.length >= accept) break
    const c = await check(byName.get(full_name))
    examined.push({ full_name, key: key.slice(0, 16), outcome: c.outcome, ...(c.sha ? { sha: c.sha } : {}), ...(c.subdir ? { subdir: c.subdir } : {}) })
    if (c.outcome === 'accepted') accepted.push(entryFor(byName.get(full_name), c, category))
    log(`${String(examined.length).padStart(4)} ${full_name}: ${c.outcome}${c.subdir ? ` (${c.subdir})` : ''}`)
  }
  return { seed, candidates: kept.length, excluded, examined, accepted }
}

// ── step 7: the graded sample (precision; replay blocks) ────────────────────────────────────
/** The value of a finding as the labels key it (score.mjs normaliseValueKey: before dna's advice). */
const valueOf = (f) => normaliseValueKey(f.value ?? f.message, f.rule)
/** Old value rules whose label also matches a learned verdict finding (score.mjs, #540). */
const OLD_VALUE_RULES = new Set(['off-grid-spacing', 'prefer-scale-step', 'arbitrary-values', 'color-family-allowlist', 'font-family-allowlist', 'builtin-type-size', 'prefer-token-class'])
export const SAMPLE_PER_REPO = 10
/** sha256(seed \n slug \n file \n line \n rule \n value): the precision sample's order (step 7,
 *  with the separators the #585 Reviewer asked for). */
export const sampleKey = (seed, slug, f) => crypto.createHash('sha256').update([seed, slug, f.file ?? '', f.line ?? 0, f.rule, valueOf(f) ?? ''].join('\n')).digest('hex')

/** Step 7's precision sample of one repo: of each engine's findings, the first `n` by sampleKey;
 *  findings of both engines at one place and value are one label. A label takes the old engine's
 *  rule when the old engine reports the place and value (an old value rule's label also matches the
 *  learned verdict finding there), else the rule of the engine that does. `sets`: { old, learned }
 *  snapshots of that repo (either may be absent). Returns label stubs, one per finding place. */
export function precisionSample(seed, slug, sets, n = SAMPLE_PER_REPO) {
  const picked = new Map()
  for (const engine of ['old', 'learned']) {
    const fs_ = sets[engine]?.check?.findings ?? []
    const ranked = fs_.map((f) => ({ f, k: sampleKey(seed, slug, f) })).sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0)).slice(0, n)
    for (const { f } of ranked) {
      const place = `${f.file ?? ''}\n${f.line ?? 0}\n${valueOf(f) ?? ''}`
      const cur = picked.get(place)
      if (!cur) picked.set(place, { f, engines: new Set([engine]) })
      else cur.engines.add(engine)
    }
  }
  // a place the other engine also reports (any rule) is graded once; prefer an old value rule's label
  const at = (engine, place) => (sets[engine]?.check?.findings ?? []).filter((f) => `${f.file ?? ''}\n${f.line ?? 0}\n${valueOf(f) ?? ''}` === place)
  return [...picked].map(([place, { f, engines }]) => {
    const oldHere = at('old', place)
    const rule = oldHere.find((x) => OLD_VALUE_RULES.has(x.rule))?.rule ?? (engines.has('old') ? f.rule : oldHere[0]?.rule ?? f.rule)
    return { slug, file: f.file ?? '', line: Number.isInteger(f.line) ? f.line : 0, rule, valueKey: valueOf(f), sampledFrom: [...engines].sort() }
  }).sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0) || ((a.valueKey ?? '') < (b.valueKey ?? '') ? -1 : 1)))
}

/** Every blocking finding of every blocked commit of a replay snapshot, one per key (slug, commit,
 *  file, line, value), as replay-labels.json keys them. More than `cap` blocked commits in the set:
 *  the first `cap` by sha256(seed \n slug \n commit) (step 7). */
export function replayBlocks(seed, snaps, cap = 300) {
  const blocked = []
  for (const [slug, s] of [...snaps].sort((a, b) => (a[0] < b[0] ? -1 : 1))) for (const c of s.replay?.commits ?? []) if (c.status === 'blocked') blocked.push({ slug, c, k: crypto.createHash('sha256').update(`${seed}\n${slug}\n${c.sha}`).digest('hex') })
  const take = blocked.length > cap ? new Set([...blocked].sort((a, b) => (a.k < b.k ? -1 : 1)).slice(0, cap)) : new Set(blocked)
  const out = new Map()
  for (const b of blocked) {
    if (!take.has(b)) continue
    for (const f of b.c.blocking ?? []) {
      const value = String(f.value ?? '')
      const key = replayKey(b.slug, b.c.sha, f.file, f.line, value)
      if (!out.has(key)) out.set(key, { slug: b.slug, commit: b.c.sha, file: f.file ?? '', line: Number.isInteger(f.line) ? f.line : null, value })
    }
  }
  return { blocked: blocked.length, taken: take.size, grades: [...out.values()] }
}

// ── CLI ───────────────────────────────────────────────────────────────────────────────────
const USAGE = `usage:
  node test/corpus/draw.mjs pool  --day <YYYY-MM-DD> --out <dir>
  node test/corpus/draw.mjs check --pool <pool.json> --seed <seed> --accept <n> [--category <c>] --out <dir>
  node test/corpus/draw.mjs stubs --seed <seed> [--normal-sets <old,learned>] [--replay-sets <a,b>] [--cache <dir>]
  node test/corpus/draw.mjs provisional --a <A.jsonl>`

export const PRACTICE_LABELS = path.join(HERE, 'practice-labels.json')
export const PRACTICE_REPLAY_LABELS = path.join(HERE, 'practice-replay-labels.json')
export const PRACTICE_ORIGIN = '607-practice'
export const PENDING = 'PENDING (#607): not graded yet; grader A\'s verdict becomes the provisional one, B confirms or disputes it'

function readSet(dir) {
  const out = new Map()
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.json') && !n.startsWith('_') && n !== 'score.json').sort()) {
    const x = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
    if (x && typeof x.slug === 'string') out.set(x.slug, x)
  }
  return out
}
const engineOfSet = (snaps) => [...new Set([...snaps.values()].map((x) => (typeof x.engine === 'string' ? x.engine : 'old')))]

/** The grade stubs of the practice set: practice-labels.json (step 7's precision sample of the
 *  repos that ran ok) and practice-replay-labels.json (every blocking finding of the replay sets'
 *  blocked commits). Each stub has a placeholder verdict and the PENDING reason until grading. */
export function makeStubs({ seed, corpus, normal, replay = [] }) {
  const members = (corpus.practice?.repos ?? []).filter((e) => e.slice === 'react-ts')
  const labels = [], repos = {}
  for (const e of members) {
    repos[e.slug] = e.category
    const sets = Object.fromEntries(Object.entries(normal).map(([eng, snaps]) => [eng, snaps.get(e.slug)]).filter(([, x]) => x?.status === 'ok' && Array.isArray(x.check?.findings)))
    for (const l of precisionSample(seed, e.slug, sets)) labels.push({ ...l, verdict: 'unclear', reason: PENDING, source: 'ai', origin: PRACTICE_ORIGIN })
  }
  const slugs = new Set(members.map((e) => e.slug))
  const grades = new Map(), blocks = []
  for (const snaps of replay) {
    const r = replayBlocks(seed, new Map([...snaps].filter(([slug]) => slugs.has(slug))))
    blocks.push({ blocked: r.blocked, taken: r.taken })
    for (const g of r.grades) { const k = replayKey(g.slug, g.commit, g.file, g.line, g.value); if (!grades.has(k)) grades.set(k, { ...g, verdict: 'partly', reason: PENDING.slice(0, 200), grader: 'ai' }) }
  }
  return { labels, repos, replay: [...grades.values()], blocks }
}

function insideRepo(dir) {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: HERE, encoding: 'utf8' })
  const top = r.status === 0 ? fs.realpathSync(r.stdout.trim()) : null
  fs.mkdirSync(dir, { recursive: true })
  const real = fs.realpathSync(dir)
  return top && (real === top || real.startsWith(top + path.sep))
}

export async function main(argv = process.argv.slice(2)) {
  const [cmd, ...rest] = argv
  const o = {}
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i]
    if (!['--day', '--out', '--pool', '--seed', '--accept', '--category', '--normal-sets', '--replay-sets', '--cache', '--a'].includes(k) || i + 1 >= rest.length) { console.error(`✗ unknown or incomplete option ${k}\n${USAGE}`); return 1 }
    o[k.slice(2)] = rest[++i]
  }
  if (cmd === 'stubs') {
    if (!o.seed || (!o['normal-sets'] && !o['replay-sets'])) { console.error('✗ stubs needs --seed, and --normal-sets (practice-labels.json) or --replay-sets (practice-replay-labels.json)'); return 1 }
    const root = path.join(o.cache ?? path.join(os.homedir(), '.cache', 'dna-corpus'), 'snapshots')
    const normal = {}
    for (const n of (o['normal-sets'] ?? '').split(',').filter(Boolean)) { const snaps = readSet(path.join(root, n)); const [eng, more] = engineOfSet(snaps); if (more) { console.error(`✗ ${n} mixes engines`); return 1 } normal[eng] = snaps }
    const replay = (o['replay-sets'] ?? '').split(',').filter(Boolean).map((n) => readSet(path.join(root, n)))
    const corpus = JSON.parse(fs.readFileSync(DEFAULT_CORPUS, 'utf8'))
    const st = makeStubs({ seed: o.seed, corpus, normal, replay })
    // each file is written only when its sets are named, so the replay grades can follow later
    // without touching graded labels
    if (o['normal-sets']) fs.writeFileSync(PRACTICE_LABELS, JSON.stringify({ schema: 1, about: `The practice set's graded findings (#607): ADR-0006 step 7's precision sample (the first ${SAMPLE_PER_REPO} findings of each engine per repo by sha256(seed, slug, file, line, rule, value), seed ${o.seed}; one label per place and value), from ${o['normal-sets']}. source ai, origin ${PRACTICE_ORIGIN}: the verdict is grader A's (PROVISIONAL) and confirmation records A and B.`, seed: o.seed, normalSets: o['normal-sets'].split(','), repos: st.repos, labels: st.labels }, null, 1) + '\n')
    const { serialiseReplayLabels } = await import('./grade-merge.mjs')
    const crit = JSON.parse(fs.readFileSync(path.join(HERE, 'replay-labels.json'), 'utf8')).criteria
    if (o['replay-sets'] || !fs.existsSync(PRACTICE_REPLAY_LABELS)) fs.writeFileSync(PRACTICE_REPLAY_LABELS, serialiseReplayLabels({ schema: 1, about: `The grades of the practice set's replay blocks (#607): every blocking finding of every blocked commit of ${o['replay-sets'] ?? '(none)'} (at most 300 blocked commits per set, by sha256(seed, slug, commit)), seed ${o.seed}. grader ai: the verdict is grader A's (PROVISIONAL) and confirmation records A and B.`, seed: o.seed, replaySets: (o['replay-sets'] ?? '').split(',').filter(Boolean), criteria: crit, labels: st.replay }))
    console.log(`✓ ${st.labels.length} label stub(s) in ${Object.keys(st.repos).length} repos; ${st.replay.length} replay grade stub(s) (${st.blocks.map((b) => `${b.taken} of ${b.blocked} blocked commits`).join(', ') || 'no replay set'})`)
    return 0
  }
  if (cmd === 'provisional') {
    if (!o.a) { console.error('✗ provisional needs --a'); return 1 }
    const { idIndex } = await import('./grade-packets.mjs')
    const { readResults, serialiseLabels, serialiseReplayLabels } = await import('./grade-merge.mjs')
    const ld = JSON.parse(fs.readFileSync(PRACTICE_LABELS, 'utf8')), rd = JSON.parse(fs.readFileSync(PRACTICE_REPLAY_LABELS, 'utf8'))
    const index = idIndex(ld, rd)
    const A = readResults(fs.readFileSync(o.a, 'utf8'), index, path.basename(o.a))
    let n = 0
    for (const [id, a] of A) for (const l of index.get(id).entries) {
      if (l.reason !== PENDING && l.reason !== PENDING.slice(0, 200)) continue // set once; a later run leaves it
      l.verdict = a.verdict
      l.reason = `PROVISIONAL (#607, grader A): ${a.reason}`
      if (index.get(id).kind === 'replay') l.reason = l.reason.slice(0, 200)
      n++
    }
    fs.writeFileSync(PRACTICE_LABELS, serialiseLabels(ld)); fs.writeFileSync(PRACTICE_REPLAY_LABELS, serialiseReplayLabels(rd))
    console.log(`✓ ${n} pending entr${n === 1 ? 'y' : 'ies'} given grader A's verdict`)
    return 0
  }
  if (!o.out) { console.error(`✗ --out is required\n${USAGE}`); return 1 }
  if (insideRepo(o.out)) { console.error(`✗ --out ${o.out} is inside this repository; the pool stays outside it`); return 1 }
  if (cmd === 'pool') {
    if (!o.day) { console.error('✗ pool needs --day'); return 1 }
    const pool = await buildPool(o.day)
    fs.writeFileSync(path.join(o.out, 'pool.json'), JSON.stringify(pool, null, 1) + '\n')
    console.log(`✓ pool of ${o.day}: ${pool.size} repos in ${pool.windows.length} windows, sha256 ${pool.poolHash}`)
    return 0
  }
  if (cmd === 'check') {
    if (!o.pool || !o.seed || !o.accept) { console.error('✗ check needs --pool, --seed and --accept'); return 1 }
    const pool = JSON.parse(fs.readFileSync(o.pool, 'utf8'))
    if (poolHash(pool.repos.map((r) => r.full_name)) !== pool.poolHash) { console.error('✗ the pool file does not match its own poolHash'); return 1 }
    const res = await draw({ pool, seed: o.seed, accept: Number(o.accept), category: o.category ?? 'practice' })
    fs.writeFileSync(path.join(o.out, `draw-${o.seed}.json`), JSON.stringify({ day: pool.day, poolSize: pool.size, poolHash: pool.poolHash, ...res }, null, 1) + '\n')
    console.log(`✓ ${res.accepted.length} accepted of ${res.examined.length} examined (${res.candidates} candidates after exclusions)`)
    return 0
  }
  console.error(USAGE)
  return 1
}

if (process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url) process.exitCode = await main()
