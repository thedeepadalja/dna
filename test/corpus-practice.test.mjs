#!/usr/bin/env node
/**
 * Issue #607 — the React/TS practice set: its draw (test/corpus/draw.mjs, ADR-0006's held-out rule
 * with a seed of its own), its place in corpus.json (`practice`), and the runner and scorer
 * targeting it (`--practice`). Nothing here uses the network: the draw's API calls are replaced by
 * fixtures, and the replay t0 rule runs on a local git fixture.
 *
 *   1. the pool: the query, the year windows, the split, the pool hash
 *   2. exclusions, the order and the checks (app package, .tsx count, styling, cssInJs)
 *   3. the committed practice set: disjoint from the corpus and from the held-out rule; the draw
 *      reproduces from the seed (order, outcomes, accepted entries, refused ones)
 *   4. the runner: --practice reads the practice section only; corpus results are unchanged
 *   5. the t0 rule (`before:<time>`), on a local fixture
 *   6. step 7's sample: the precision sample and the replay blocks
 *   7. the slice scorecard of the practice set
 */
import fs from 'node:fs'
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  baseQuery, createdLimit, yearWindows, splitWindow, windowQuery, poolHash, fieldExclusion, drawExclusions, orderKey, orderCandidates,
  isReactApp, appPackageCandidates, judgeApp, stackOf, entryFor, draw, precisionSample, replayBlocks, sampleKey, makeStubs,
  HELDOUT_SEED, PRACTICE_SEED, SAMPLE_PER_REPO, PENDING, PRACTICE_ORIGIN,
} from './corpus/draw.mjs'
import { readCorpusFile, loadCorpus, practiceT0s, parseArgs, scoreSliceLabels, makeContext, prepareSandbox, runReplayEntry, T0_BEFORE_RE } from './corpus/run.mjs'
import { validateLabels, validateReplayLabels } from './corpus/score.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CORPUS = path.join(HERE, 'corpus')
const CORPUS_FILE = path.join(CORPUS, 'corpus.json')
const RUNNER = path.join(CORPUS, 'run.mjs')
let failures = 0
const expect = (ok, msg) => { if (ok) console.log(`  ok   ${msg}`); else { failures++; console.log(`  FAIL ${msg}`) } }
const throws = (fn, re) => { try { fn(); return false } catch (e) { return re ? re.test(e.message) : true } }
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-corpus-practice-')))
const lower = (u) => u.replace(/^https:\/\/github\.com\//i, '').toLowerCase()

try {
  console.log('1. the pool')
  {
    expect(baseQuery('2026-11-14') === 'language:TypeScript stars:>=50 pushed:>=2025-11-14 fork:false archived:false', `the fixed query of day D (${baseQuery('2026-11-14')})`)
    expect(createdLimit('2026-11-14') === '2026-05-18', 'created on or before D − 180 days')
    const w = yearWindows('2026-11-14')
    expect(w.length === 19 && w[0].from === '2008-01-01' && w[0].to === '2008-12-31' && w.at(-1).from === '2026-01-01' && w.at(-1).to === '2026-05-18', `calendar years 2008 to D's year, the last clipped (${w.length})`)
    const [a, b] = splitWindow({ from: '2020-01-01', to: '2020-12-31' })
    expect(a.from === '2020-01-01' && b.to === '2020-12-31' && new Date(`${b.from}T00:00:00Z`) - new Date(`${a.to}T00:00:00Z`) === 86400000, `a window splits into two halves that meet (${a.to}, ${b.from})`)
    expect(splitWindow({ from: '2020-01-01', to: '2020-01-01' }) === null, 'a one-day window cannot be split')
    expect(/ created:2020-01-01\.\.2020-12-31$/.test(windowQuery('2026-11-14', { from: '2020-01-01', to: '2020-12-31' })) && (windowQuery('2026-11-14', { from: '2020-01-01', to: '2020-12-31' }).match(/created:/g) ?? []).length === 1, 'one created: qualifier per query (GitHub keeps only one)')
    expect(poolHash(['b/x', 'a/y']) === poolHash(['a/y', 'b/x']) && poolHash(['a/y']) !== poolHash(['a/z']), 'the pool hash is of the sorted list')
    expect(throws(() => baseQuery('2026-13-01')) && throws(() => baseQuery('20261114')), 'a day that is not YYYY-MM-DD is refused')
  }

  console.log('2. exclusions, order, checks')
  {
    const ok = { full_name: 'o/app', name: 'app', fork: false, archived: false, disabled: false, is_template: false, mirror_url: null, size: 1000, license: { spdx_id: 'MIT' } }
    expect(fieldExclusion(ok) === null, 'a plain MIT repo is kept')
    for (const [k, v, why] of [['fork', true, 'fork'], ['archived', true, 'archived'], ['disabled', true, 'disabled'], ['is_template', true, 'template'], ['mirror_url', 'https://x', 'mirror'], ['size', 500001, 'size'], ['license', { spdx_id: 'NOASSERTION' }, 'licence'], ['license', null, 'licence']]) expect(fieldExclusion({ ...ok, [k]: v }) === why, `${k} ${JSON.stringify(v)}: ${why}`)
    for (const n of ['next-starter', 'my_template', 'demo', 'react.examples', 'course', 'netflix-clone', 'Boilerplate']) expect(fieldExclusion({ ...ok, name: n }) === 'name', `the name ${n} is excluded`)
    for (const n of ['starterkit', 'democracy', 'cloned-ui2']) expect(fieldExclusion({ ...ok, name: n }) === null, `the name ${n} is not (the pattern takes a whole word, not a part of one)`)
    const ex = drawExclusions({ corpus: { repos: [{ url: 'https://github.com/Vercel/Chatbot' }], practice: { repos: [{ url: 'https://github.com/p/one' }], refused: [{ url: 'https://github.com/p/two' }] } }, local: { repos: [{ url: 'https://github.com/l/x' }, { path: '~/code' }] }, heldout: { repos: [{ url: 'https://github.com/h/x' }], refused: [{ url: 'https://github.com/h/y' }] } })
    expect(['vercel/chatbot', 'p/one', 'p/two', 'l/x', 'h/x', 'h/y'].every((n) => ex.has(n)) && ex.size === 6, `the corpus, the practice set (drawn and refused), the local list and the held-out set are all excluded (${[...ex]})`)
    const names = ['b/b', 'A/a', 'c/c', 'd/d']
    const o1 = orderCandidates(PRACTICE_SEED, names), o2 = orderCandidates(PRACTICE_SEED, [...names].reverse())
    expect(JSON.stringify(o1) === JSON.stringify(o2), 'the order does not depend on the pool order')
    expect(o1.every((x, i) => i === 0 || o1[i - 1].key < x.key) && o1.every((x) => x.key === orderKey(PRACTICE_SEED, x.full_name)), 'ascending by sha256(seed \\n full_name)')
    expect(orderKey(PRACTICE_SEED, 'A/a') === orderKey(PRACTICE_SEED, 'a/a') && orderKey(PRACTICE_SEED, 'a/a') !== orderKey(HELDOUT_SEED, 'a/a'), 'the name is compared in lower case; the seeds give different orders')
    expect(PRACTICE_SEED !== HELDOUT_SEED && !/^dna-heldout-/.test(PRACTICE_SEED), `the practice seed is not one of the held-out family (${PRACTICE_SEED})`)

    const app = { dependencies: { react: '^19', 'react-dom': '^19', next: '15.1.0', tailwindcss: '^4' } }
    expect(isReactApp(app) && isReactApp({ devDependencies: { react: '1', 'react-dom': '1', vite: '5' } }), 'react, react-dom and a framework (dependencies or devDependencies): an app')
    expect(!isReactApp({ dependencies: { react: '1', 'react-dom': '1' } }) && !isReactApp({ dependencies: { react: '1', next: '1' } }) && !isReactApp({ dependencies: { ...app.dependencies, 'react-native': '1' } }), 'no framework, no react-dom, or react-native: not one')
    const paths = ['package.json', 'apps/web/package.json', 'apps/admin/package.json', 'examples/x/package.json', 'node_modules/y/package.json', '.github/z/package.json', 'a/b/c/d/package.json', 'docs/package.json', 'packages/ui/package.json']
    expect(JSON.stringify(appPackageCandidates(paths)) === JSON.stringify(['package.json', 'apps/admin/package.json', 'apps/web/package.json', 'packages/ui/package.json']), `depth 0 to 3, skipped and dot directories left out, shallowest then sorted (${appPackageCandidates(paths)})`)
    const tsx = (n, pre = 'src') => Array.from({ length: n }, (_, i) => `${pre}/c${i}.tsx`)
    expect(judgeApp([...tsx(20), 'src/a.css'], '.', {}).ok && !judgeApp([...tsx(19), 'src/a.css'], '.', {}).ok && judgeApp([...tsx(19), 'src/a.css'], '.', {}).reason === 'too-few-tsx', 'at least 20 .tsx files') // generic-ok: fixture paths
    expect(judgeApp([...tsx(10), ...tsx(10, 'dist'), 'src/a.css'], '.', {}).reason === 'too-few-tsx' && judgeApp([...tsx(10), ...tsx(10, 'x/node_modules/y'), 'src/a.css'], '.', {}).reason === 'too-few-tsx', 'files under dist or node_modules do not count') // generic-ok: fixture paths
    expect(judgeApp([...tsx(20, 'apps/web/src'), ...tsx(20, 'apps/other')], 'apps/web', {}).tsx === 20, 'only files under the subdir count')
    expect(judgeApp(tsx(20), '.', {}).reason === 'no-styling' && judgeApp([...tsx(20), 'public/x.css'], '.', {}).reason === 'no-styling' && judgeApp(tsx(20), '.', { dependencies: { tailwindcss: '4' } }).ok && judgeApp([...tsx(20), 'src/a.SCSS'], '.', {}).ok, 'styling: a stylesheet outside the skipped dirs, or tailwindcss, or a CSS-in-JS package') // generic-ok: fixture paths
    const css = judgeApp(tsx(20), '.', { devDependencies: { '@emotion/react': '11' } })
    expect(css.ok && css.cssInJs === true && judgeApp([...tsx(20), 'a.css'], '.', app).cssInJs === false, 'cssInJs from the CSS-in-JS list')
    expect(stackOf(app) === 'next 15.1.0 + react ^19 + tailwindcss ^4', `the stack from the app package (${stackOf(app)})`)
    const e = entryFor({ full_name: 'Owner/Repo' }, { sha: 'a'.repeat(40), subdir: 'apps/web', stack: 's', cssInJs: false }, 'practice')
    expect(e.slug === 'Owner__Repo' && e.url === 'https://github.com/Owner/Repo' && e.slice === 'react-ts' && e.category === 'practice' && e.cssInJs === false, 'an accepted repo becomes a corpus entry')

    // the draw end to end on a fixture pool: exclusions first, then the seed's order, until n accepted
    const pool = { repos: ['x/one', 'x/two', 'x/three', 'x/four', 'x/five', 'Vercel/chatbot', 'x/my-template'].map((n) => ({ ...ok, full_name: n, name: n.split('/')[1], default_branch: 'main' })) }
    const seen = []
    const check = async (r) => { seen.push(r.full_name); return r.full_name === 'x/two' ? { outcome: 'no-app-package', sha: 'b'.repeat(40) } : { outcome: 'accepted', sha: 'c'.repeat(40), subdir: '.', cssInJs: false, stack: 's' } }
    const d = await draw({ pool, seed: PRACTICE_SEED, accept: 2, category: 'practice', exclusions: new Set(['vercel/chatbot']), check, log: () => {} })
    const want = orderCandidates(PRACTICE_SEED, ['x/one', 'x/two', 'x/three', 'x/four', 'x/five'])
    expect(d.candidates === 5 && d.excluded['drawn-or-corpus'] === 1 && d.excluded.name === 1, `the corpus repo and the template are excluded before the order (${JSON.stringify(d.excluded)})`)
    expect(JSON.stringify(seen) === JSON.stringify(want.slice(0, seen.length).map((x) => x.full_name)) && d.accepted.length === 2 && d.examined.at(-1).outcome === 'accepted', `candidates are checked in the seed's order until 2 are accepted (${seen})`)
    const d2 = await draw({ pool, seed: HELDOUT_SEED, accept: 5, category: 'heldout', exclusions: new Set(['vercel/chatbot', ...d.accepted.map((x) => lower(x.url))]), check, log: () => {} })
    expect(!d2.accepted.some((x) => d.accepted.some((y) => y.url === x.url)) && d2.excluded['drawn-or-corpus'] === 3, 'a later draw with the held-out seed never takes a repo the practice draw took')
  }

  console.log('3. the committed practice set')
  {
    const doc = readJson(CORPUS_FILE)
    const p = doc.practice
    expect(p && Array.isArray(p.repos) && p.draw?.seed === PRACTICE_SEED, `corpus.json has a practice section drawn with ${PRACTICE_SEED}`)
    const repos = readCorpusFile(CORPUS_FILE, { practice: true })
    expect(repos.length === 40 && repos.every((e) => e.url && /^[0-9a-f]{40}$/.test(e.sha) && e.slice === 'react-ts' && e.category === 'practice' && typeof e.cssInJs === 'boolean'), `40 valid pinned entries, each react-ts with a cssInJs mark (${repos.length})`)
    const corpusNames = new Set(doc.repos.map((e) => lower(e.url)))
    const corpusSlugs = new Set(doc.repos.map((e) => e.slug))
    const practiceNames = [...repos.map((e) => lower(e.url)), ...(p.refused ?? []).map((e) => lower(e.url))]
    expect(practiceNames.every((n) => !corpusNames.has(n)) && repos.every((e) => !corpusSlugs.has(e.slug)), 'disjoint from the corpus: no practice repo (drawn or refused) is a corpus repo, by owner/name or slug')
    expect(new Set(practiceNames).size === practiceNames.length, 'no repo twice in the practice set')
    // #607 review — the list is pinned: editing, adding or moving a practice or refused repo fails here
    const PRACTICE_NAMES_SHA256 = '81adade51479575d76812ec33f351429dcce325a2a4920e247214f4221d936e7'
    expect(crypto.createHash('sha256').update([...practiceNames].sort().join('\n')).digest('hex') === PRACTICE_NAMES_SHA256, 'the practice and refused names hash to the pinned sha256 (sorted owner/name, lower case, one per line)')
    expect(typeof p.draw.poolFile === 'string' && /dna-practice-607-1\/pool\.json$/.test(p.draw.poolFile), `the kept pool file is recorded (${p.draw.poolFile})`)
    // the held-out rule (ADR-0006 step 2) excludes every repo of corpus.json, the practice section included
    const ex = drawExclusions({ corpus: doc, local: null, heldout: null })
    expect(practiceNames.every((n) => ex.has(n)) && [...corpusNames].every((n) => ex.has(n)), `disjoint from the held-out draw: its exclusions hold all ${practiceNames.length} practice repos and the ${corpusNames.size} corpus repos`)
    // the draw reproduces from the seed: the examined candidates are in the seed's order, the
    // accepted ones are exactly the practice repos and the refused ones, in that order
    const ex2 = p.draw.examined
    expect(Array.isArray(ex2) && ex2.length >= repos.length && ex2.every((x) => x.key === orderKey(PRACTICE_SEED, x.full_name).slice(0, 16)), `each examined candidate's key is sha256(seed \\n name) (${ex2.length} examined)`)
    expect(ex2.every((x, i) => i === 0 || orderKey(PRACTICE_SEED, ex2[i - 1].full_name) < orderKey(PRACTICE_SEED, x.full_name)), 'the candidates were examined in ascending order of that key')
    expect(ex2.every((x) => !corpusNames.has(x.full_name.toLowerCase())), 'no corpus repo was a candidate')
    const accepted = ex2.filter((x) => x.outcome === 'accepted').map((x) => x.full_name.toLowerCase())
    const used = new Set([...repos.map((e) => lower(e.url)), ...(p.refused ?? []).map((e) => lower(e.url))])
    expect(accepted.length === used.size && accepted.every((n) => used.has(n)), `every accepted candidate is a practice repo or a refused one, and nothing else is (${accepted.length})`)
    const byName = new Map(ex2.map((x) => [x.full_name.toLowerCase(), x]))
    expect(repos.every((e) => byName.get(lower(e.url))?.sha === e.sha && byName.get(lower(e.url))?.subdir === e.subdir), 'each practice repo is pinned at the sha and subdir its check read')
    const order = accepted.filter((n) => repos.some((e) => lower(e.url) === n))
    expect(JSON.stringify(order) === JSON.stringify(repos.map((e) => lower(e.url))), 'the practice repos are listed in draw order')
    // ADR-0006 step 5: the set is the first 40 accepted whose run reached dna; a refused one is named and replaced
    expect((p.refused ?? []).every((r) => ['skipped-unsafe', 'clone-failed'].includes(r.status) && typeof r.reason === 'string' && r.reason), `every refused repo is named with the runner's status and reason (${(p.refused ?? []).length})`)
    const lastUsed = Math.max(...repos.map((e) => accepted.indexOf(lower(e.url))))
    expect((p.refused ?? []).every((r) => accepted.indexOf(lower(r.url)) < lastUsed) && accepted.length === lastUsed + 1, 'the refused repos come before the 40th repo that reached dna, and no accepted candidate after it was taken')
    expect(typeof p.draw.poolHash === 'string' && /^[0-9a-f]{64}$/.test(p.draw.poolHash) && p.draw.poolSize > 1000 && p.draw.day === '2026-11-14', `the pool is recorded by its size and hash (${p.draw.poolSize})`)
    expect(p.replay && T0_BEFORE_RE.test(`before:${p.replay.t0Before}`) && p.replay.t0Before === `${createdLimit(p.draw.day)}T00:00:00Z`, `the replay t0 rule is the newest first-parent commit before D − 180 days (${p.replay?.t0Before})`)
  }

  console.log('4. the runner: --practice')
  {
    const doc = readJson(CORPUS_FILE)
    expect(readCorpusFile(CORPUS_FILE).length === doc.repos.length && loadCorpus({ corpus: CORPUS_FILE, local: null }).every((e) => e.category !== 'practice'), `without --practice the corpus list is corpus.json's repos only (${doc.repos.length})`)
    const local = path.join(TMP, 'local.json')
    fs.writeFileSync(local, JSON.stringify({ repos: [{ slug: 'mine', path: TMP }] }))
    const pr = loadCorpus({ corpus: CORPUS_FILE, local, practice: true })
    expect(pr.length === doc.practice.repos.length && !pr.some((e) => e.slug === 'mine'), '--practice: the practice repos, never the local list')
    const bare = path.join(TMP, 'bare.json')
    fs.writeFileSync(bare, JSON.stringify({ repos: [] }))
    expect(throws(() => readCorpusFile(bare, { practice: true }), /no practice set/), 'a corpus file without a practice section: named')
    expect(parseArgs(['--practice']).practice === true && parseArgs([]).practice === false, '--practice parses; off by default')
    for (const bad of [['--practice', '--local', 'x.json'], ['--practice', '--score', 'a'], ['--practice', '--compare', 'a', 'b'], ['--practice', '--sweep', 'x.json']]) expect(throws(() => parseArgs(bad)), `refused: ${bad.join(' ')}`)
    const slugs = doc.practice.repos.map((e) => e.slug)
    const t0s = practiceT0s(doc, slugs)
    expect(t0s.size === slugs.length && [...t0s.values()].every((t) => /^[0-9a-f]{7,40}$/.test(t) || T0_BEFORE_RE.test(t)), 'every practice repo has a t0: pinned, or the rule')
    const pinned = new Map((doc.practice.replay.repos ?? []).map((r) => [r.slug, r.t0_sha]))
    expect([...pinned].every(([s, t]) => t0s.get(s) === t), `a pinned t0 is used as pinned (${pinned.size} pinned)`)
    expect(throws(() => practiceT0s({ practice: { replay: { t0Before: '2026-05-18', repos: [] } } }, ['a'])) && throws(() => practiceT0s({ practice: { replay: { t0Before: '2026-05-18T00:00:00Z', repos: [{ slug: 'zz', t0_sha: 'abcdef1' }] } } }, ['a']), /names repo/), 'a t0 rule that is not an ISO time, or a pinned t0 of a repo not in the set: refused')
    const run = spawnSync(process.execPath, [RUNNER, '--practice', '--replay', '--only', 'no-such-repo', '--cache', path.join(TMP, 'cache')], { encoding: 'utf8' })
    expect(run.status === 1 && /no corpus entry named no-such-repo/.test(run.stderr), '--practice --only names a repo that is not in the practice set')
  }

  console.log('5. the t0 rule on a local fixture')
  {
    const env = { PATH: process.env.PATH, HOME: TMP, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }
    const src = path.join(TMP, 't0-src')
    const git = (args, date) => spawnSync('git', args, { cwd: src, encoding: 'utf8', env: { ...env, ...(date ? { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } : {}) } })
    fs.mkdirSync(src, { recursive: true })
    git(['init', '-q', '-b', 'main'])
    for (const [k, v] of [['maintenance.auto', 'false'], ['gc.auto', '0'], ['commit.gpgsign', 'false']]) git(['config', k, v])
    const shas = []
    for (const [i, date] of ['2026-01-01T00:00:00Z', '2026-03-01T00:00:00Z', '2026-06-01T00:00:00Z', '2026-07-01T00:00:00Z'].entries()) {
      fs.writeFileSync(path.join(src, 'a.css'), `.a { color: #12345${i}; }\n`) // generic-ok: fixture
      git(['add', '-A']); git(['commit', '-qm', `c${i}`], date)
      shas.push(git(['rev-parse', 'HEAD']).stdout.trim())
    }
    const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-corpus-sbx-probe-'))
    const sandbox = process.env.DNA_CORPUS_TEST_SANDBOX === 'unavailable' ? { error: 'simulated' } : (() => { try { return prepareSandbox(probe) } finally { fs.rmSync(probe, { recursive: true, force: true }) } })()
    const ctx = makeContext(path.join(TMP, 'cache5'), { sandbox: sandbox.error ? null : sandbox, label: 'x', snapshots: null, timeoutMs: 120000, installTimeoutMs: 60000, replayCommits: 5, unsafeLocalGit: true })
    const r = await runReplayEntry({ slug: 't0r', url: src, sha: shas[3], subdir: '.', category: 'fixture', stack: null, t0: 'before:2026-05-18T00:00:00Z' }, ctx)
    expect(r.replay.t0 === shas[1] && r.replay.t0Requested === 'before:2026-05-18T00:00:00Z' && r.replay.commits.map((c) => c.sha).join() === shas.slice(2).join(), `before:<time> resolves to the newest first-parent commit before it, and the commits after it are replayed (${r.status} ${r.reason ?? ''})`)
    const none = await runReplayEntry({ slug: 't0n', url: src, sha: shas[3], subdir: '.', category: 'fixture', stack: null, t0: 'before:2025-01-01T00:00:00Z' }, ctx)
    expect(none.status === 'clone-failed' && /no first-parent commit of the pinned history before 2025-01-01/.test(none.reason), `no commit before the time: a named failure (${none.reason})`)
    expect(T0_BEFORE_RE.test('before:2026-05-18T00:00:00Z') && !T0_BEFORE_RE.test('before:2026-05-18') && !T0_BEFORE_RE.test('before:x; rm'), 'only an exact ISO time is a t0 rule')
  }

  console.log('6. step 7: the precision sample and the replay blocks')
  {
    const f = (i, o = {}) => ({ rule: 'off-grid-spacing', file: `src/f${i % 7}.css`, line: i, value: `padding: ${i}px → use a step`, ...o }) // generic-ok: fixture paths
    const old = { status: 'ok', check: { findings: Array.from({ length: 30 }, (_, i) => f(i)) } }
    const learned = { status: 'ok', check: { findings: Array.from({ length: 30 }, (_, i) => f(i, { rule: 'unusual-value' })) } }
    const a = precisionSample(PRACTICE_SEED, 'r', { old, learned }), b = precisionSample(PRACTICE_SEED, 'r', { old: { ...old, check: { findings: [...old.check.findings].reverse() } }, learned })
    expect(JSON.stringify(a) === JSON.stringify(b), 'the sample does not depend on the finding order')
    const firstOld = old.check.findings.map((x) => ({ x, k: sampleKey(PRACTICE_SEED, 'r', x) })).sort((p, q) => (p.k < q.k ? -1 : 1)).slice(0, SAMPLE_PER_REPO).map(({ x }) => x.line)
    expect(firstOld.every((line) => a.some((l) => l.line === line)), 'the first 10 of each engine by sha256(seed, slug, file, line, rule, value) are in it')
    expect(a.length <= 2 * SAMPLE_PER_REPO && a.length >= SAMPLE_PER_REPO && new Set(a.map((l) => `${l.file}:${l.line}:${l.valueKey}`)).size === a.length, `a place and value both engines report is one label (${a.length})`)
    expect(a.every((l) => l.rule === 'off-grid-spacing' && l.valueKey === `padding: ${l.line}px`), 'the label takes the old value rule where the old engine reports the place (it also matches the learned verdict), and the value before the advice')
    const onlyLearned = precisionSample(PRACTICE_SEED, 'r', { learned })
    expect(onlyLearned.length === SAMPLE_PER_REPO && onlyLearned.every((l) => l.rule === 'unusual-value' && JSON.stringify(l.sampledFrom) === '["learned"]'), 'a place only the learned engine reports keeps its rule')
    expect(precisionSample(PRACTICE_SEED, 'r', { old: { check: { findings: [f(1)] } } }).length === 1, 'fewer than 10 findings: all of them')
    const c = (sha, blocking) => ({ sha, parent: 'p', status: 'blocked', blocking })
    const snaps = new Map([['r', { replay: { commits: [c('1'.repeat(40), [{ file: 'a.css', line: 1, value: 'x' }, { file: 'a.css', line: 1, value: 'x' }]), c('2'.repeat(40), [{ file: 'b.css', line: 2, value: 'y' }]), { sha: '3'.repeat(40), status: 'passed' }] } }]])
    const rb = replayBlocks(PRACTICE_SEED, snaps)
    expect(rb.blocked === 2 && rb.grades.length === 2, `every blocking finding of every blocked commit, once per key (${rb.grades.length})`)
    expect(replayBlocks(PRACTICE_SEED, snaps, 1).taken === 1 && replayBlocks(PRACTICE_SEED, snaps, 1).grades.length === 1, 'more blocked commits than the cap: the first by sha256(seed, slug, commit)')
    const stubs = makeStubs({ seed: PRACTICE_SEED, corpus: { practice: { repos: [{ slug: 'r', category: 'practice', slice: 'react-ts' }] } }, normal: { old: new Map([['r', old]]), learned: new Map([['r', learned]]) }, replay: [snaps] })
    expect(validateLabels(stubs.labels) && stubs.labels.every((l) => l.verdict === 'unclear' && l.reason === PENDING && l.source === 'ai' && l.origin === PRACTICE_ORIGIN), 'label stubs are valid labels, PENDING, origin 607-practice')
    expect(validateReplayLabels({ labels: stubs.replay }).length === 2, 'replay stubs are valid replay grades')
  }

  console.log('7. the slice scorecard of the practice set')
  {
    const cache = path.join(TMP, 'cache7'), set = path.join(cache, 'snapshots', 'p-learned')
    fs.mkdirSync(set, { recursive: true })
    const corpus = path.join(TMP, 'corpus7.json')
    fs.writeFileSync(corpus, JSON.stringify({ repos: [{ slug: 'c1', url: 'https://github.com/c/one', sha: 'a'.repeat(40), slice: 'react-ts' }], practice: { repos: [{ slug: 'p1', url: 'https://github.com/p/one', sha: 'b'.repeat(40), category: 'practice', slice: 'react-ts', cssInJs: false }] } }))
    fs.writeFileSync(path.join(set, 'p1.json'), JSON.stringify({ slug: 'p1', category: 'practice', status: 'ok', engine: 'learned', check: { findings: [{ rule: 'unusual-value', file: 'a.css', line: 3, kind: 'spacing', value: 'padding: 13px → x' }], stepResults: [{ id: 'lint', examined: 2, skipped: [], unread: [] }] } }))
    const labels = path.join(TMP, 'labels7.json')
    fs.writeFileSync(labels, JSON.stringify({ repos: { p1: 'practice' }, labels: [{ slug: 'p1', file: 'a.css', line: 3, rule: 'unusual-value', valueKey: 'padding: 13px', verdict: 'real_drift', reason: 'x', source: 'ai' }] }))
    const { text, engines } = scoreSliceLabels(path.join(cache, 'snapshots'), ['p-learned'], 'react-ts', { corpus, practice: true, labelsFile: labels })
    expect(/\(1 repos in the practice set of corpus7\.json, 0 of them CSS-in-JS\)/.test(text) && engines[0].score.members === 1 && engines[0].score.recall.k === 1, `the practice set is scored on its own repos, named as the practice set (${text.split('\n')[0]})`)
    const { text: t2 } = scoreSliceLabels(path.join(cache, 'snapshots'), ['p-learned'], 'react-ts', { corpus, labelsFile: labels })
    expect(/\(1 repos in corpus\.json,/.test(t2), 'without practice the header is unchanged')
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true })
}

console.log(failures ? `\n✗ corpus-practice: ${failures} failure(s)\n` : '\n✓ corpus-practice: all checks passed\n')
process.exit(failures ? 1 : 0)
