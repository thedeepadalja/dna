#!/usr/bin/env node
/**
 * Issue #605 — blind grading packets for the confirmed-grading pass (two independent graders, the
 * founder settles disagreements, a 10% audit; ADR-0006 "Readiness bar", row "grades confirmed").
 *
 *   node test/corpus/grade-packets.mjs --out <dir> --replay-sets <label,...> [--normal-sets <label,...>]
 *   node test/corpus/grade-packets.mjs --out <dir> --sample 10 --seed <n> [--replay-sets …]   # the audit
 *
 * What it grades: every label of a slice repo the slice scorecard uses (score.mjs
 * `sliceLabelTargets`), the labels whose `origin` is given with `--origin` wherever their repo is
 * (default `598-new-finding`, the #605 comment), and every replay grade the named replay sets use
 * (`replayGradesUsed`: the grades of the blocked commits of the slice repos). Founder grades are
 * confirmed already and get no item; by default neither does an entry that already has a
 * confirmation (`--all` takes them too). `--sample <pct> --seed <n>` instead picks pct% of the
 * CONFIRMED items, the first by sha256(seed \n id): the audit; the same seed gives the same items.
 *
 * An item is BLIND: no verdict, reason, source, grader or origin. It holds a stable `id` (sha256 of
 * label|slug|file|line|rule|valueKey, or of replay|slug|commit|file|line|value; labels.json can hold
 * several labels with one key, one per finding on that line, and they are one item, `places: n`),
 * the place, the value, a source snippet (±8 lines) read with git at the pinned sha (replay: the
 * commit) and, for a replay item, the commit's diff hunk around the line, and the grading criteria
 * of its kind (labels: the README's "Grading rubric"; replay: replay-labels.json `criteria`).
 *
 * Sources come from bare, blobless clones under `--src` (default <cache>/grade-src), one per repo,
 * fetched over https only for the commits and blobs that are missing (`--no-fetch`: never; then an
 * item whose source is not there is named unreadable). git runs with no hooks, no system or global
 * config, https only (as the runner's own git calls); a path inside a submodule is read from the
 * submodule's commit, fetched from the https url the commit's .gitmodules names into a clone of its
 * own. Nothing is checked out and no repo code runs. The packets go to `--out`, which must be outside this repository: JSONL, one file
 * per batch of about 60-80 items of one kind, grouped by repo; `manifest.json` beside them lists the
 * batches and every item whose source could not be read. Grader results go to grade-merge.mjs.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { validateLabels, validateReplayLabels, normaliseValueKey, sliceLabelTargets, usedLabels, replayGradesUsed, confirmationState, VERDICTS, REPLAY_VERDICTS, VERDICT_RULES, LINE_TOLERANCE } from './score.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_LABELS = path.join(HERE, 'labels.json')
export const DEFAULT_REPLAY_LABELS = path.join(HERE, 'replay-labels.json')
export const DEFAULT_CORPUS = path.join(HERE, 'corpus.json')
/** #607 — the practice set's grades (corpus.json `practice`). */
export const PRACTICE_LABELS = path.join(HERE, 'practice-labels.json')
export const PRACTICE_REPLAY_LABELS = path.join(HERE, 'practice-replay-labels.json')
const README = path.join(HERE, 'README.md')
const DEFAULT_CACHE = path.join(os.homedir(), '.cache', 'dna-corpus')
export const SNIPPET_CONTEXT = 8
export const BATCH = Object.freeze({ min: 60, target: 70, max: 80 })
export const DEFAULT_ORIGINS = Object.freeze(['598-new-finding'])
/** The verdicts a grader may give, per kind of item. */
export const ITEM_VERDICTS = Object.freeze({ label: VERDICTS, replay: REPLAY_VERDICTS })

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex')
/** The id of a label item: the label's own key (slug, file, line, rule, valueKey). */
export const labelItemId = (l) => sha256(['label', l.slug, l.file, l.line, l.rule, l.valueKey ?? ''].join('|')).slice(0, 20)
/** The id of a replay item: the replay grade's key (slug, commit, file, line, value as the scorecard
 *  normalises it, so it is the one item for every engine and rule that blocked on it). */
export const replayItemId = (l) => sha256(['replay', l.slug, l.commit, l.file ?? '', l.line ?? '', normaliseValueKey(l.value, null) ?? ''].join('|')).slice(0, 20)

/** Every id of labels.json and replay-labels.json, mapped to the entries it stands for (a label id
 *  to every label of that key the scorecard uses, as the packets and the audit sample see them; a
 *  replay id to the replay grade that counts for its key, the highest grader's). A label of that key
 *  a higher-source label replaces (resolveLabels) is in `superseded`, not `entries`: it is never
 *  scored, so the merge leaves it alone. grade-merge.mjs writes through this map and refuses an id
 *  that is not in it. */
export function idIndex(labelsDoc, replayDoc) {
  const out = new Map()
  const labels = validateLabels(labelsDoc.labels)
  const used = usedLabels(labels)
  for (const l of labels) {
    const id = labelItemId(l)
    if (!out.has(id)) out.set(id, { id, kind: 'label', entries: [], superseded: [] })
    out.get(id)[used.has(l) ? 'entries' : 'superseded'].push(l)
  }
  for (const l of validateReplayLabels(replayDoc)) {
    const id = replayItemId(l)
    if (out.has(id)) throw new Error(`replay id ${id} collides with another id (${l.slug} ${l.commit.slice(0, 10)} ${l.file}:${l.line})`)
    out.set(id, { id, kind: 'replay', entries: [l], superseded: [] })
  }
  return out
}

/** The label criteria: the README's "Grading rubric" paragraph and its list, as the graders of
 *  labels.json had it. Throws when the README no longer has it (it must not be guessed). */
export function labelCriteria(readme = fs.readFileSync(README, 'utf8')) {
  const lines = readme.split('\n')
  const i = lines.findIndex((l) => l.startsWith('**Grading rubric.**'))
  if (i < 0) throw new Error('README.md has no "**Grading rubric.**" paragraph: the label criteria cannot be copied')
  const out = [lines[i].replace(/\*\*/g, '')]
  for (let j = i + 1; j < lines.length && lines[j].startsWith('- '); j++) out.push(lines[j].replace(/\*/g, ''))
  return out.join('\n')
}
export function replayCriteria(replayDoc) {
  const c = replayDoc.criteria
  if (!c || REPLAY_VERDICTS.some((v) => typeof c[v] !== 'string')) throw new Error('replay-labels.json has no criteria for every replay verdict')
  return `A verdict is one of ${REPLAY_VERDICTS.join(', ')}; reason is one line. It grades one blocking finding of one commit: did the commit introduce an off-system value that dna was right to block?\n${REPLAY_VERDICTS.map((v) => `- ${v}: ${c[v]}`).join('\n')}`
}

const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))
export function readSnapshotSet(dir) {
  if (!fs.existsSync(dir)) throw new Error(`no snapshot set at ${dir}`)
  const out = new Map()
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.json') && !n.startsWith('_') && n !== 'score.json').sort()) {
    const s = readJson(path.join(dir, f))
    if (s && typeof s.slug === 'string') out.set(s.slug, s)
  }
  return out
}

/** The items to grade, before any source is read. `replaySets`: [Map slug → replay snapshot];
 *  `normalSets`: [Map slug → normal snapshot], only for the `flagged` hint of a label with no
 *  valueKey (the values dna flags there, without dna's advice). Returns { label: [...], replay: [...] },
 *  each item { id, kind, slug, entries: [label…], … }. */
export function collectTargets({ labelsDoc, replayDoc, entries, slice = 'react-ts', origins = DEFAULT_ORIGINS, replaySets = [], normalSets = [] }) {
  const bySlug = new Map(entries.map((e) => [e.slug, e]))
  const sliceSlugs = new Set(entries.filter((e) => e.slice === slice).map((e) => e.slug))
  const labels = validateLabels(labelsDoc.labels)
  const originSlugs = new Set(labels.filter((l) => origins.includes(l.origin)).map((l) => l.slug))
  const wanted = sliceLabelTargets(labels, new Set([...sliceSlugs, ...originSlugs])).filter((l) => sliceSlugs.has(l.slug) || origins.includes(l.origin))
  const label = new Map()
  for (const l of wanted) {
    const id = labelItemId(l)
    if (!label.has(id)) label.set(id, { id, kind: 'label', slug: l.slug, file: l.file, line: l.line, rule: l.rule, value: l.valueKey ?? null, inSlice: sliceSlugs.has(l.slug), entries: [] })
    label.get(id).entries.push(l)
  }
  for (const it of label.values()) {
    if (it.value != null) continue
    const flagged = new Set()
    for (const set of normalSets) {
      for (const f of set.get(it.slug)?.check?.findings ?? []) {
        if (f.file !== it.file || !Number.isInteger(f.line) || Math.abs(f.line - it.line) > LINE_TOLERANCE) continue
        if (f.rule !== it.rule && !VERDICT_RULES.includes(f.rule)) continue
        const v = String(f.value ?? '').split(/\s+(?:→|->)\s+/)[0].trim()
        if (v) flagged.add(`${f.line}: ${v.slice(0, 200)}`)
      }
    }
    if (flagged.size) it.flagged = [...flagged].sort()
  }
  const graded = validateReplayLabels(replayDoc)
  const replay = new Map()
  for (const set of replaySets) {
    const sliceSet = new Map([...set].filter(([slug]) => sliceSlugs.has(slug)))
    for (const u of replayGradesUsed(sliceSet, graded)) {
      const id = replayItemId(u.label)
      if (!replay.has(id)) replay.set(id, { id, kind: 'replay', slug: u.slug, commit: u.commit, parent: u.parent, file: u.label.file, line: u.label.line, value: u.label.value, rules: new Set(), entries: [u.label] })
      const it = replay.get(id)
      if (!it.parent && u.parent) it.parent = u.parent
      for (const f of u.findings) it.rules.add(f.rule)
    }
  }
  for (const it of [...label.values(), ...replay.values()]) {
    const e = bySlug.get(it.slug)
    if (!e) throw new Error(`${it.slug} is not in corpus.json: no url or sha to read its source from`)
    Object.assign(it, { url: e.url, sha: it.kind === 'label' ? e.sha : it.commit, subdir: e.subdir ?? '.' })
  }
  const order = (a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : a.file < b.file ? -1 : a.file > b.file ? 1 : (a.line ?? 0) - (b.line ?? 0) || (a.id < b.id ? -1 : 1))
  return { label: [...label.values()].sort(order), replay: [...replay.values()].map((it) => ({ ...it, rules: [...it.rules].sort() })).sort(order) }
}

/** Which items a run writes. Normal: those with an entry not yet confirmed, disputed or settled
 *  (`all`: every one). Audit (`sample` %, `seed`): of the items whose every entry is `confirmed` by
 *  two graders, the first ceil(n × pct / 100) by sha256(seed \n id). */
export function selectItems(items, { all = false, sample = null, seed = null } = {}) {
  if (sample == null) return all ? items : items.filter((it) => it.entries.some((l) => confirmationState(l) === 'unconfirmed'))
  const pool = items.filter((it) => it.entries.every((l) => confirmationState(l) === 'confirmed'))
  const take = Math.ceil((pool.length * sample) / 100)
  const rank = new Map(pool.map((it) => [it.id, sha256(`${seed}\n${it.id}`)]))
  const chosen = new Set([...pool].sort((a, b) => (rank.get(a.id) < rank.get(b.id) ? -1 : 1)).slice(0, take).map((it) => it.id))
  return items.filter((it) => chosen.has(it.id))
}

/** Batches of about 60-80 items, grouped by repo (items arrive sorted by repo): ceil(n / 70)
 *  near-equal parts, each cut moved to the nearest repo boundary within 10 items when the parts on
 *  both sides stay within 60-80, so a repo is split only when no boundary is near. */
export function batchItems(items, b = BATCH) {
  const n = items.length
  if (!n) return []
  const k = Math.max(1, Math.round(n / b.target)) + (n / Math.max(1, Math.round(n / b.target)) > b.max ? 1 : 0)
  const cuts = [0]
  for (let i = 1; i < k; i++) {
    const ideal = Math.round((i * n) / k), prev = cuts.at(-1)
    let best = ideal
    for (let d = 0; d <= 10; d++) {
      const hit = [ideal - d, ideal + d].find((j) => j > prev && j < n && items[j - 1].slug !== items[j].slug && j - prev >= b.min && j - prev <= b.max && n - j >= Math.min(b.min, n - prev - b.min))
      if (hit != null) { best = hit; break }
    }
    cuts.push(best)
  }
  cuts.push(n)
  return cuts.slice(1).map((c, i) => items.slice(cuts[i], c)).filter((x) => x.length)
}

// ── reading the source with git ──────────────────────────────────────────────────────────
const GIT_CFG = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.attributesFile=/dev/null', '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'submodule.recurse=false', '-c', 'credential.helper=', '-c', 'fetch.recurseSubmodules=false']
function makeGit(src) {
  const home = path.join(src, '.home')
  fs.mkdirSync(home, { recursive: true })
  const env = { PATH: process.env.PATH, HOME: home, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_LFS_SKIP_SMUDGE: '1', LANG: 'C' }
  return (dir, args, { input = undefined, network = false } = {}) => {
    const r = spawnSync('git', [...GIT_CFG, '-C', dir, ...args], { input: input == null ? undefined : Buffer.from(input), env: network ? env : { ...env, GIT_NO_LAZY_FETCH: '1' }, timeout: network ? 600000 : 60000, maxBuffer: 256 * 1024 * 1024 })
    return { code: r.status ?? 1, out: r.stdout ?? Buffer.alloc(0), err: String(r.stderr ?? r.error ?? '') }
  }
}

/** Reads the sources of one repo's items into them: `snippet` (±8 lines, numbered, the line marked
 *  `>`), `hunk` (replay), or `unreadable` (why). `key` names the bare clone under `src`; an item is
 *  read at `it.readSha ?? it.sha`, path `it.readPath ?? <subdir>/<file>`. A path that runs into a
 *  submodule (an https one, named in the commit's .gitmodules) is read from that submodule's commit
 *  in a clone of its own. `fetch`: whether the network may be used. */
function readRepo(git, src, key, url, items, { fetch, log }) {
  const dir = path.join(src, `${key}.git`)
  const fail = (why) => { for (const it of items) it.unreadable = why }
  if (!/^https:\/\/[^\s]+$/.test(url ?? '')) return fail(`url ${url} is not https`)
  if (!fs.existsSync(dir)) {
    if (!fetch) return fail(`no clone of ${key} under ${src} (--no-fetch)`)
    fs.mkdirSync(dir, { recursive: true })
    for (const a of [['init', '--bare', '-q'], ['remote', 'add', 'origin', url], ['config', 'remote.origin.promisor', 'true'], ['config', 'remote.origin.partialclonefilter', 'blob:none']]) {
      const r = git(dir, a)
      if (r.code) return fail(`git ${a[0]} failed: ${r.err.trim().slice(0, 200)}`)
    }
  }
  const has = (oid, type) => git(dir, ['cat-file', '-e', `${oid}^{${type}}`]).code === 0
  const shaOf = (it) => it.readSha ?? it.sha
  const parentOf = (it) => (it.kind === 'replay' && !it.readSha ? it.parent : null)
  const commits = [...new Set(items.flatMap((it) => [shaOf(it), ...(parentOf(it) ? [parentOf(it)] : [])]))]
  const missing = commits.filter((c) => !has(c, 'commit'))
  if (missing.length && fetch) {
    log(`  ${key}: fetching ${missing.length} commit(s) (trees only)`)
    const r = git(dir, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--filter=blob:none', '--depth=1', 'origin', ...missing], { network: true })
    if (r.code) log(`  ${key}: fetch failed: ${r.err.trim().slice(0, 300)}`)
  }
  const blobOf = (commit, p) => { const r = git(dir, ['rev-parse', '--verify', '--quiet', `${commit}:${p}`]); return r.code ? null : r.out.toString().trim() }
  const fetchBlobs = (oids) => {
    const absent = [...new Set(oids)].filter((oid) => !has(oid, 'blob'))
    if (!absent.length || !fetch) return
    log(`  ${key}: fetching ${absent.length} blob(s)`)
    const r = git(dir, ['-c', 'fetch.negotiationAlgorithm=noop', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--filter=blob:none', '--stdin', 'origin'], { input: absent.join('\n') + '\n', network: true })
    if (r.code) log(`  ${key}: blob fetch failed: ${r.err.trim().slice(0, 300)}`)
  }
  // a path that runs into a submodule: { url, commit, rest } from the commit's .gitmodules, or null
  const submoduleOf = (commit, p) => {
    const segs = p.split('/')
    for (let i = 1; i < segs.length; i++) {
      const prefix = segs.slice(0, i).join('/')
      const t = git(dir, ['ls-tree', commit, '--', prefix]).out.toString().trim()
      const m = t.match(/^160000 commit ([0-9a-f]{40})\t/)
      if (!m) continue
      const gm = blobOf(commit, '.gitmodules')
      if (!gm) return null
      fetchBlobs([gm])
      const paths = git(dir, ['config', '--blob', gm, '--get-regexp', '^submodule\\..*\\.path$']).out.toString().trim().split('\n')
      const hit = paths.map((l) => l.split(' ')).find(([, v]) => v === prefix)
      if (!hit) return null
      const name = hit[0].replace(/^submodule\./, '').replace(/\.path$/, '')
      let subUrl = git(dir, ['config', '--blob', gm, '--get', `submodule.${name}.url`]).out.toString().trim()
      if (subUrl.startsWith('../') || subUrl.startsWith('./')) subUrl = new URL(subUrl, url.replace(/\/?$/, '/')).href
      return { url: subUrl.replace(/\/$/, ''), commit: m[1], prefix, rest: segs.slice(i).join('/') }
    }
    return null
  }
  const need = [], viaSubmodule = []
  for (const it of items) {
    if (!has(shaOf(it), 'commit')) { it.unreadable = `commit ${shaOf(it)} is not in the clone${fetch ? ' (the fetch did not bring it)' : ' (--no-fetch)'}`; continue }
    if (!it.file) { it.noLine = 'the label names no file'; continue }
    it.path ??= path.posix.normalize(path.posix.join(it.subdir === '.' ? '' : it.subdir, it.file))
    const p = it.readPath ?? it.path
    it.blob = blobOf(shaOf(it), p)
    if (!it.blob) {
      const sub = !it.readSha && submoduleOf(shaOf(it), p)
      if (sub) { Object.assign(it, { readSha: sub.commit, readPath: sub.rest, submodule: `${sub.prefix} → ${sub.url} @ ${sub.commit.slice(0, 10)}` }); viaSubmodule.push([sub, it]); continue }
      if (!(it.line >= 1)) { it.noLine = `the label has no line, and its file "${it.file}" is not a path at ${shaOf(it).slice(0, 10)}`; continue }
      it.unreadable = `${p} does not exist at ${shaOf(it).slice(0, 10)}`; continue
    }
    need.push(it.blob)
    if (parentOf(it) && has(parentOf(it), 'commit')) { it.parentBlob = blobOf(parentOf(it), p); if (it.parentBlob) need.push(it.parentBlob) }
  }
  fetchBlobs(need)
  for (const it of items) {
    if (it.unreadable || it.noLine || !it.blob) continue
    const r = git(dir, ['cat-file', 'blob', it.blob])
    if (r.code) { it.unreadable = `the blob of ${it.path} at ${shaOf(it).slice(0, 10)} could not be read: ${r.err.trim().slice(0, 160)}`; continue }
    if (r.out.includes(0)) { it.unreadable = `${it.path} is binary`; continue }
    Object.assign(it, snippetOf(r.out.toString('utf8'), it))
    if (it.kind === 'replay') {
      if (!parentOf(it)) { it.hunk = null; if (it.readSha) it.hunkNote = 'the file is in a submodule; no diff is shown' }
      else {
        const d = git(dir, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-U3', parentOf(it), shaOf(it), '--', it.readPath ?? it.path])
        it.hunk = d.code ? null : hunkAround(d.out.toString('utf8'), it.line)
        if (d.code) it.hunkNote = 'the diff could not be read (parent blob missing)'
      }
    }
  }
  // the items whose path runs into a submodule, read from a clone of that submodule
  const subs = new Map()
  for (const [sub, it] of viaSubmodule) { const k = `${sub.url}|${sub.commit}`; if (!subs.has(k)) subs.set(k, { sub, items: [] }); subs.get(k).items.push(it) }
  for (const { sub, items: its } of subs.values()) readRepo(git, src, `${key}@${sub.prefix.replace(/[^\w.-]/g, '_')}`, sub.url, its, { fetch, log })
}

const LONG = 400
/** A ±8-line window around `line`, each line numbered and the line itself marked `>`. A very long
 *  line (minified CSS) is cut to a window around the value. A label with line 0 and a token
 *  valueKey (`ghost-tokens`) is shown where the file declares that token. */
export function snippetOf(text, it) {
  const lines = text.split(/\r?\n/)
  let line = it.line
  let note
  if (!(line >= 1)) {
    const tok = typeof it.value === 'string' && /^--[\w-]+$/.test(it.value) ? it.value : null
    const at = tok ? lines.findIndex((l) => new RegExp(`${tok.replace(/[-]/g, '\\-')}\\s*:`).test(l)) : -1
    if (at < 0) return { snippet: null, noLine: tok ? `the label has no line and ${it.path} does not declare ${tok}` : 'the label has no line' }
    line = at + 1
    note = `the label has no line; shown where ${it.path} declares ${tok}`
  }
  if (line > lines.length) return { snippet: null, unreadable: `line ${line} is past the end of ${it.path} (${lines.length} lines)` }
  const head = String(it.value ?? '').split(/\s+(?:→|->)\s+|\s+\(/)[0].trim().toLowerCase()
  const cut = (l, isTarget) => {
    if (l.length <= LONG) return l
    const probe = isTarget && head ? l.toLowerCase().indexOf(head) : -1
    const from = probe < 0 ? 0 : Math.max(0, probe - 150)
    return `${from ? '…' : ''}${l.slice(from, from + LONG)}… [${l.length} chars]`
  }
  const from = Math.max(1, line - SNIPPET_CONTEXT), to = Math.min(lines.length, line + SNIPPET_CONTEXT)
  const width = String(to).length
  const body = []
  for (let n = from; n <= to; n++) body.push(`${String(n).padStart(width)}${n === line ? '>' : ' '} ${cut(lines[n - 1], n === line)}`)
  return { snippet: { from, to, line, text: body.join('\n') }, ...(note ? { note } : {}) }
}

/** The hunk of a unified diff whose new-side range holds `line` (or the nearest one), at most 80
 *  lines; null when the diff has none. */
export function hunkAround(diff, line) {
  const hunks = []
  let cur = null
  for (const l of diff.split('\n')) {
    const m = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/)
    if (m) { cur = { start: +m[1], count: m[2] == null ? 1 : +m[2], lines: [l] }; hunks.push(cur); continue }
    if (cur && /^[ +\-\\]/.test(l)) cur.lines.push(l)
  }
  if (!hunks.length) return null
  const dist = (h) => (line >= h.start && line < h.start + Math.max(h.count, 1) ? 0 : Math.min(Math.abs(line - h.start), Math.abs(line - (h.start + h.count))))
  const h = [...hunks].sort((a, b) => dist(a) - dist(b))[0]
  const cut = (l) => (l.length > LONG ? `${l.slice(0, LONG)}… [${l.length} chars]` : l)
  if (h.lines.length <= 80) return { covers: dist(h) === 0, text: h.lines.map(cut).join('\n') }
  // #607 review — a long hunk: 80 lines centred on the flagged line (its new-side line), with the
  // @@ header kept and the lines left out above and below counted, so the grader sees the line itself
  let at = -1
  for (let i = 1, n = h.start; i < h.lines.length; i++) {
    const c = h.lines[i][0]
    if (c === '-' || c === '\\') continue
    if (n === line) { at = i; break }
    n++
  }
  const body = h.lines.length - 1, size = 79
  const from = at < 0 ? 1 : Math.max(1, Math.min(at - Math.floor(size / 2), body - size + 1))
  const to = Math.min(body, from + size - 1)
  const out = [h.lines[0], ...(from > 1 ? [`… (${from - 1} lines above)`] : []), ...h.lines.slice(from, to + 1), ...(to < body ? [`… (${body - to} more lines)`] : [])]
  return { covers: dist(h) === 0, text: out.map(cut).join('\n') }
}

/** The blind item a grader reads: no verdict, reason, source, grader or origin. */
export function blindItem(it, criteria) {
  const base = { id: it.id, kind: it.kind, slug: it.slug, repo: it.url }
  const place = { file: it.file, ...(it.path && it.path !== it.file ? { path: it.path } : {}), line: it.line }
  const read = it.unreadable ? { unreadable: it.unreadable } : { snippet: it.snippet ?? null, ...(it.noLine ? { noLine: it.noLine } : {}), ...(it.note ? { note: it.note } : {}), ...(it.submodule ? { submodule: it.submodule } : {}) }
  if (it.kind === 'label') {
    return { ...base, sha: it.sha, subdir: it.subdir, ...place, rule: it.rule, value: it.value, ...(it.flagged ? { flagged: it.flagged } : {}), ...(it.entries.length > 1 ? { places: it.entries.length } : {}), ...read, criteria }
  }
  return { ...base, commit: it.sha, parent: it.parent ?? null, subdir: it.subdir, ...place, rules: it.rules, value: it.value, ...read, ...(it.unreadable ? {} : { hunk: it.hunk ?? null, ...(it.hunkNote ? { hunkNote: it.hunkNote } : {}) }), criteria }
}
export const FORBIDDEN_ITEM_KEYS = Object.freeze(['verdict', 'reason', 'source', 'grader', 'origin', 'aiVerdict', 'confirmation', 'unplaceable'])

// ── command line ─────────────────────────────────────────────────────────────────────────
const USAGE = `usage: node test/corpus/grade-packets.mjs --out <dir> [options]
  --out <dir>               where the packets go (outside this repository); batch-NNN.jsonl and manifest.json
  --replay-sets <a,b>       replay snapshot sets (labels under <cache>/snapshots) whose blocked commits' grades to include
  --normal-sets <a,b>       normal sets whose findings give a label with no valueKey its "flagged" values (a hint)
  --slice <name>            the corpus.json slice (default react-ts)
  --origin <o>              also every label of this origin, in any repo (repeatable; default 598-new-finding)
  --all                     also the entries that already have a confirmation
  --sample <pct> --seed <n> the audit: pct% of the confirmed items, by sha256(seed, id)
  --cache <dir>             the corpus cache (default ~/.cache/dna-corpus)
  --src <dir>               the bare blobless clones (default <cache>/grade-src)
  --no-fetch                never use the network; a missing source is named unreadable
  --practice                the practice set (#607): corpus.json's practice section, practice-labels.json and practice-replay-labels.json
  --labels <file> --replay-labels <file> --corpus <file>   other data files`

export function parseArgs(argv) {
  const o = { out: null, replaySets: [], normalSets: [], slice: 'react-ts', origins: null, all: false, sample: null, seed: null, cache: DEFAULT_CACHE, src: null, fetch: true, labels: null, replayLabels: null, corpus: DEFAULT_CORPUS, practice: false, help: false }
  const need = (i, a) => { if (i >= argv.length || argv[i].startsWith('--')) throw new Error(`${a} needs a value`); return argv[i] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    switch (a) {
      case '--out': o.out = need(++i, a); break
      case '--replay-sets': o.replaySets = need(++i, a).split(',').filter(Boolean); break
      case '--normal-sets': o.normalSets = need(++i, a).split(',').filter(Boolean); break
      case '--slice': o.slice = need(++i, a); break
      case '--origin': (o.origins ??= []).push(need(++i, a)); break
      case '--all': o.all = true; break
      case '--sample': o.sample = Number(need(++i, a)); if (!(o.sample > 0 && o.sample <= 100)) throw new Error('--sample is a percentage, more than 0 and at most 100'); break
      case '--seed': o.seed = need(++i, a); break
      case '--cache': o.cache = need(++i, a); break
      case '--src': o.src = need(++i, a); break
      case '--no-fetch': o.fetch = false; break
      case '--labels': o.labels = need(++i, a); break
      case '--replay-labels': o.replayLabels = need(++i, a); break
      case '--corpus': o.corpus = need(++i, a); break
      case '--practice': o.practice = true; break
      case '-h': case '--help': o.help = true; break
      default: throw new Error(`unknown argument ${a}`)
    }
  }
  if (o.help) return o
  if (!o.out) throw new Error('--out <dir> is required')
  if ((o.sample == null) !== (o.seed == null)) throw new Error('--sample and --seed go together: the audit is drawn with a recorded seed')
  if (o.sample != null && o.all) throw new Error('--all means nothing with --sample')
  o.origins ??= [...DEFAULT_ORIGINS]
  o.labels ??= o.practice ? PRACTICE_LABELS : DEFAULT_LABELS
  o.replayLabels ??= o.practice ? PRACTICE_REPLAY_LABELS : DEFAULT_REPLAY_LABELS
  o.src ??= path.join(o.cache, 'grade-src')
  return o
}

function insideRepo(dir) {
  const r = spawnSync('git', ['-C', HERE, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: os.tmpdir(), GIT_CONFIG_NOSYSTEM: '1' } })
  if (r.status !== 0) return false
  // the nearest existing ancestor, resolved, plus the rest: --out is checked before it is made
  const real = (p) => { const abs = path.resolve(p); try { return fs.realpathSync(abs) } catch { const up = path.dirname(abs); return up === abs ? abs : path.join(real(up), path.basename(abs)) } }
  const root = real(r.stdout.trim()), d = real(dir)
  return d === root || d.startsWith(root + path.sep)
}

export async function main(argv = process.argv.slice(2), log = console.log) {
  let o
  try { o = parseArgs(argv) } catch (e) { console.error(`✗ ${e.message}\n${USAGE}`); return 1 }
  if (o.help) { log(USAGE); return 0 }
  if (insideRepo(o.out)) { console.error(`✗ ${o.out} is inside this repository; packets are never committed, so they go outside it`); return 1 }
  fs.mkdirSync(o.out, { recursive: true })
  const labelsDoc = readJson(o.labels), replayDoc = readJson(o.replayLabels)
  const corpusDoc = readJson(o.corpus)
  const entries = o.practice ? corpusDoc.practice?.repos : corpusDoc.repos
  if (!Array.isArray(entries)) { console.error(`✗ ${o.corpus} has no ${o.practice ? 'practice set' : 'repos'}`); return 1 }
  const sets = (names) => names.map((n) => readSnapshotSet(path.join(o.cache, 'snapshots', n)))
  const replaySets = sets(o.replaySets)
  for (const [i, s] of replaySets.entries()) if ([...s.values()].some((x) => x.kind !== 'replay')) { console.error(`✗ ${o.replaySets[i]} is not a replay set`); return 1 }
  const targets = collectTargets({ labelsDoc, replayDoc, entries, slice: o.slice, origins: o.origins, replaySets, normalSets: sets(o.normalSets) })
  const chosen = { label: selectItems(targets.label, o), replay: selectItems(targets.replay, o) }
  const criteria = { label: labelCriteria(), replay: replayCriteria(replayDoc) }
  const all = [...chosen.label, ...chosen.replay]
  log(`${o.sample != null ? `audit sample ${o.sample}% (seed ${o.seed})` : 'grading'}: ${chosen.label.length} label item(s) of ${targets.label.length}, ${chosen.replay.length} replay item(s) of ${targets.replay.length}`)
  const git = makeGit(path.resolve(o.src))
  fs.mkdirSync(o.src, { recursive: true })
  const byRepo = new Map()
  for (const it of all) { if (!byRepo.has(it.slug)) byRepo.set(it.slug, []); byRepo.get(it.slug).push(it) }
  for (const [slug, items] of [...byRepo].sort((a, b) => (a[0] < b[0] ? -1 : 1))) readRepo(git, path.resolve(o.src), slug, items[0].url, items, { fetch: o.fetch, log })

  for (const f of fs.readdirSync(o.out)) if (/^batch-\d+\.jsonl$/.test(f) || f === 'manifest.json') fs.rmSync(path.join(o.out, f))
  const batches = [...batchItems(chosen.label), ...batchItems(chosen.replay)]
  const manifest = { schema: 1, issue: o.practice ? 607 : 605, ...(o.practice ? { set: 'practice', corpusSection: 'practice' } : {}), mode: o.sample != null ? 'audit' : 'grading', ...(o.sample != null ? { sample: o.sample, seed: o.seed } : {}), slice: o.slice, origins: o.origins, replaySets: o.replaySets, normalSets: o.normalSets, created: new Date().toISOString(),
    verdicts: ITEM_VERDICTS, counts: { label: chosen.label.length, replay: chosen.replay.length, total: all.length, labelEntries: chosen.label.reduce((n, it) => n + it.entries.length, 0) }, batches: [], unreadable: [], noLine: [] }
  batches.forEach((b, i) => {
    const file = `batch-${String(i + 1).padStart(3, '0')}.jsonl`
    const lines = b.map((it) => {
      const item = blindItem(it, criteria[it.kind])
      for (const k of FORBIDDEN_ITEM_KEYS) if (k in item) throw new Error(`item ${it.id} would carry "${k}": packets are blind`)
      return JSON.stringify(item)
    })
    fs.writeFileSync(path.join(o.out, file), lines.join('\n') + '\n')
    manifest.batches.push({ file, kind: b[0].kind, items: b.length, repos: [...new Set(b.map((it) => it.slug))] })
  })
  for (const it of all) {
    if (it.unreadable) manifest.unreadable.push({ id: it.id, kind: it.kind, slug: it.slug, sha: it.sha, file: it.file, line: it.line, why: it.unreadable })
    else if (it.noLine) manifest.noLine.push({ id: it.id, kind: it.kind, slug: it.slug, file: it.file, why: it.noLine })
  }
  fs.writeFileSync(path.join(o.out, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n')
  log(`${batches.length} batch(es) → ${o.out} (label ${manifest.batches.filter((b) => b.kind === 'label').length}, replay ${manifest.batches.filter((b) => b.kind === 'replay').length})`)
  log(`unreadable: ${manifest.unreadable.length}`)
  for (const u of manifest.unreadable) log(`  ${u.kind} ${u.id} ${u.slug} ${u.file}:${u.line} — ${u.why}`)
  log(`no line to show (graded from the rule and value alone): ${manifest.noLine.length}`)
  for (const u of manifest.noLine) log(`  ${u.kind} ${u.id} ${u.slug} ${u.file} — ${u.why}`)
  return 0
}

if (process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url) process.exitCode = await main()
