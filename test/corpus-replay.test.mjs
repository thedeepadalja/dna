#!/usr/bin/env node
/**
 * Issue #553 — the corpus runner's replay mode (`run.mjs --replay`) and the replay scorecard
 * (`--score <replay label>[,<label>…]`, test/corpus/score.mjs). Local fixtures only: a small git
 * repo with a few commits, cloned through the runner's test-only `unsafeLocalGit` hook; nothing
 * here uses the network.
 *
 *   1. the commit list: the first-parent commits after t0, oldest first, each with its parent
 *   2. replay end to end on the real dna (both engines): a blocked commit, a commit with nothing
 *      to check, an unsafe commit dna never runs on, a passing commit, a merge replayed as one
 *      commit; the snapshot holds no source line
 *   3. the scorer: commit verdicts, the false-block share, ungraded blocks named, grader priority,
 *      label validation, the committed replay-labels.json
 *   4. `--score` of two replay sets prints both engines; `--compare` of normal snapshots is unchanged
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  makeContext, prepareSandbox, runReplayEntry, replayCommits, replayT0s, classifyReplayCheck, trackedNodeModules,
  isReplaySet, parseArgs, compareLabels, REPLAY_COMMITS, stylePathspecs, STYLE_LINE_RE,
} from './corpus/run.mjs'
import { scoreReplay, validateReplayLabels, commitVerdict, formatReplayScore, replayKey, wilson } from './corpus/score.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CORPUS = path.join(HERE, 'corpus')
const RUNNER = path.join(CORPUS, 'run.mjs')
let failures = 0
const expect = (ok, msg) => { if (ok) console.log(`  ok   ${msg}`); else { failures++; console.log(`  FAIL ${msg}`) } }
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-corpus-replay-')))
const write = (root, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) } }
const tool = (name) => { for (const d of String(process.env.PATH).split(path.delimiter)) { const p = path.join(d, name); try { fs.accessSync(p, fs.constants.X_OK); return p } catch { /* next */ } } return name }
const GIT = tool('git')
const gitEnv = { PATH: process.env.PATH, HOME: TMP, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }
const git = (args, cwd) => spawnSync(GIT, args, { cwd, encoding: 'utf8', env: gitEnv })
const commit = (repo, msg) => { git(['add', '-A'], repo); git(['commit', '-qm', msg], repo); return git(['rev-parse', 'HEAD'], repo).stdout.trim() }
const SIMULATE_NO_SANDBOX = process.env.DNA_CORPUS_TEST_SANDBOX === 'unavailable'
const SANDBOX = SIMULATE_NO_SANDBOX ? { error: 'simulated' } : (() => {
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-corpus-sbx-probe-'))
  try { return prepareSandbox(probe) } finally { fs.rmSync(probe, { recursive: true, force: true }) }
})()
const HAS_SANDBOX = !SANDBOX.error

try {
  // ── 1. the commit list ──────────────────────────────────────────────────────────────────
  console.log('1. the commits replayed: first-parent, after t0, oldest first, each with its parent')
  {
    const fp = ['e', 'd', 'c', 'b', 'a'] // newest first, as `git rev-list --first-parent` prints them
    const r = replayCommits(fp, 'b', 2)
    expect(JSON.stringify(r.commits) === JSON.stringify([{ sha: 'c', parent: 'b' }, { sha: 'd', parent: 'c' }]) && r.available === 3, `the n commits right after t0, each based on the one before (${JSON.stringify(r)})`)
    expect(replayCommits(fp, 'x').error && /not on the first-parent history/.test(replayCommits(fp, 'x').error), 't0 not on the first-parent history: a named error')
    expect(replayCommits(fp, 'e').commits.length === 0, 't0 at the tip: nothing to replay')
    const sub = replayCommits(fp, 'a', 5, new Set(['b', 'd', 'e']))
    expect(JSON.stringify(sub.commits) === JSON.stringify([{ sha: 'b', parent: 'a' }, { sha: 'd', parent: 'c' }, { sha: 'e', parent: 'd' }]) && sub.available === 3, `with a subdir: only the commits that change it, each still based on its own first parent (${JSON.stringify(sub)})`)
    expect(REPLAY_COMMITS === 30, 'the corpus replays 30 commits per repo')
    const t0s = replayT0s(JSON.parse(fs.readFileSync(path.join(CORPUS, 'replay.json'), 'utf8')))
    expect(t0s.size >= 12 && t0s.get('documenso__documenso') === '53b01317', `replay.json gives the replay repos their t0 (${t0s.size})`)
    let threw = false
    try { replayT0s({ repos: [{ slug: 'x', t0_sha: 'HEAD~1' }] }) } catch { threw = true }
    expect(threw, 'a t0 that is not hex is refused')
    expect(JSON.stringify(trackedNodeModules('a.css\0pkg/node_modules/x/i.js\0node_modules_x/y\0')) === '["pkg/node_modules/x/i.js"]', 'a committed node_modules path is found in git\'s own list')
    const p = parseArgs(['--replay', '--engine', 'learned'])
    expect(p.replay === true && p.engine === 'learned' && parseArgs([]).replay === false, '--replay parses; off by default')
    threw = false
    try { parseArgs(['--replay', '--sweep', 'x.json']) } catch { threw = true }
    expect(threw, '--replay with --sweep is refused')
    // #569 — how many commits, and which: every one (all) or only style-touching ones (style)
    const q = parseArgs(['--replay', '--replay-commits', '120', '--replay-select', 'style'])
    expect(q.replayCommits === 120 && q.replaySelect === 'style' && parseArgs(['--replay']).replaySelect === null, '--replay-commits and --replay-select parse')
    for (const bad of [['--replay-commits', '5'], ['--replay', '--replay-commits', '0'], ['--replay', '--replay-select', 'css']]) {
      threw = false
      try { parseArgs(bad) } catch { threw = true }
      expect(threw, `refused: ${bad.join(' ')}`)
    }
    const ps = stylePathspecs('apps/web/')
    expect(ps.files.includes(':(glob,icase)apps/web/**/*.css') && ps.files.includes(':(glob,icase)apps/web/**/*theme*.*') && ps.markup.includes(':(glob)apps/web/**/*.tsx') && stylePathspecs('.').files.includes(':(glob,icase)**/*.scss'), `the style pathspecs sit under the subdir (${ps.files[0]})`)
    // the -G line test on a git-only fixture: a className line counts, a logic-only change does not
    const g = path.join(TMP, 'style-g')
    git(['init', '-q', '-b', 'main', g], TMP)
    write(g, { 'src/x.tsx': 'export const a = 1\n' }) // generic-ok: fixture
    commit(g, 'base')
    write(g, { 'src/x.tsx': 'export const a = 2\n' }) // generic-ok: fixture
    const logic = commit(g, 'logic')
    write(g, { 'src/x.tsx': 'export const a = 2\nexport const B = () => <div className="p-4" />\n' }) // generic-ok: fixture
    const cls = commit(g, 'class')
    write(g, { 'src/x.tsx': 'export const a = 2\nexport const B = () => <div className={cn("p-4")} />\n' }) // generic-ok: fixture
    const cnc = commit(g, 'cn')
    write(g, { 'src/y.ts': 'export const box = css({\n  display: "flex",\n})\n' }) // generic-ok: fixture
    commit(g, 'css base')
    write(g, { 'src/y.ts': 'export const box = css({\n  display: "flex",\n  paddingTop: "10px",\n})\n' }) // generic-ok: a CSS-in-JS property
    const cssp = commit(g, 'css property')
    const hits = git(['log', '--first-parent', '--format=%H', `-G${STYLE_LINE_RE}`, 'HEAD', '--', ...stylePathspecs('.').markup], g).stdout.trim().split('\n')
    expect(hits.includes(cls) && hits.includes(cnc) && hits.includes(cssp) && !hits.includes(logic), `-G picks the commits that change a class line or a CSS-in-JS property, not a logic-only one (${hits.length})`)
    // classify one check run
    const doc = (findings, status = 'fail') => JSON.stringify({ status, findings })
    const err = { rule: 'off-system-near-miss', severity: 'error', file: 'a.css', line: 3, kind: 'color', value: 'color: #123457 → off-system near-miss; to keep it: …', snippet: '.c { color: #123457; }' }
    const b = classifyReplayCheck({ code: 1, stdout: doc([err, { ...err, severity: 'warn' }]), stderr: '' }, 1000)
    expect(b.status === 'blocked' && b.errors === 1 && b.warnings === 1 && b.blocking[0].value === 'color: #123457' && !JSON.stringify(b).includes('.c {'), `exit 1 with an error: blocked, the value without advice, no snippet (${JSON.stringify(b)})`)
    expect(classifyReplayCheck({ code: 2, stdout: doc([], 'no-op'), stderr: '' }, 1000).status === 'nothing-checked' && classifyReplayCheck({ code: 0, stdout: doc([], 'no-op'), stderr: '' }, 1000).status === 'nothing-checked', 'a no-op document (exit 0 in diff mode) or exit 2: nothing checked')
    expect(classifyReplayCheck({ code: 0, stdout: doc([{ ...err, severity: 'warn' }], 'pass'), stderr: '' }, 1000).status === 'warnings-only', 'exit 0 with a warning: warnings only')
    expect(classifyReplayCheck({ code: 1, stdout: doc([]), stderr: 'cannot resolve base' }, 1000).status === 'failed', 'exit 1 with no error finding: failed (named), not a block')
    expect(classifyReplayCheck({ code: 0, stdout: doc([], 'no-identity'), stderr: '' }, 1000).status === 'no-identity', 'no identity: named')
    expect(classifyReplayCheck({ code: 3, stdout: 'x', stderr: 'boom' }, 1000).status === 'crashed' && classifyReplayCheck({ timedOut: true }, 1000).status === 'timeout', 'another exit or no JSON: crashed; a timeout: timeout')
  }

  // ── 2. replay end to end ─────────────────────────────────────────────────────────────────
  console.log('2. replay end to end on the real dna')
  const src = path.join(TMP, 'replay-src')
  const sha = {}
  {
    git(['init', '-q', '-b', 'main', src], TMP)
    for (const [k, v] of [['maintenance.auto', 'false'], ['gc.auto', '0'], ['commit.gpgsign', 'false']]) git(['config', k, v], src)
    write(src, { 'src/tokens.css': ':root { --brand: #123456; }\n', 'src/a.css': '.a { color: var(--brand); }\n.b { color: #123456; }\n' }) // generic-ok: fixture
    sha.t0 = commit(src, 't0')
    write(src, { 'src/a.css': '.a { color: var(--brand); }\n.b { color: #123456; }\n.c { color: #123457; }\n' }) // generic-ok: a near miss
    sha.near = commit(src, 'near miss')
    write(src, { 'README.md': 'docs only\n' })
    sha.docs = commit(src, 'docs')
    write(src, { 'tailwind.config.js': "require('child_process')\nmodule.exports = {}\n" }) // generic-ok: fixture
    sha.unsafe = commit(src, 'unsafe config')
    fs.rmSync(path.join(src, 'tailwind.config.js')) // generic-ok: fixture repo path
    write(src, { 'src/b.css': '.d { color: var(--brand); }\n' }) // generic-ok: fixture repo path
    sha.clean = commit(src, 'clean')
    git(['checkout', '-q', '-b', 'side'], src)
    write(src, { 'src/c.css': '.e { color: #123458; }\n' }) // generic-ok: a near miss on a side branch
    sha.side = commit(src, 'side')
    git(['checkout', '-q', 'main'], src)
    git(['merge', '-q', '--no-ff', '-m', 'merge side', 'side'], src)
    sha.merge = git(['rev-parse', 'HEAD'], src).stdout.trim()
    write(src, { 'README.md': 'after\n' })
    sha.after = commit(src, 'after the limit')
    expect(Object.values(sha).every((s) => /^[0-9a-f]{40}$/.test(s)), 'fixture: 8 commits, one a merge of a side branch')

    const cache = path.join(TMP, 'cache')
    const runs = {}, traces = {}
    for (const engine of ['old', 'learned']) {
      const label = `rp-${engine}`
      const ctx = makeContext(cache, { sandbox: HAS_SANDBOX ? SANDBOX : null, label, snapshots: path.join(cache, 'snapshots', label), timeoutMs: 120000, installTimeoutMs: 60000, engine, replayCommits: 5, unsafeLocalGit: true, traceGit: [] })
      traces[engine] = ctx.traceGit
      runs[engine] = await runReplayEntry({ slug: 'rp', url: src, sha: sha.after, subdir: '.', category: 'fixture', stack: null, t0: sha.t0.slice(0, 9) }, ctx)
    }
    for (const engine of ['old', 'learned']) {
      const s = runs[engine]
      const cs = s.replay?.commits ?? []
      const at = (k) => cs.find((c) => c.sha === sha[k])
      expect(s.status === 'ok' && s.kind === 'replay' && s.engine === engine && s.replay.t0 === sha.t0 && s.replay.t0Requested === sha.t0.slice(0, 9), `[${engine}] replay at t0 (an abbreviated t0 resolved): ${s.status}${s.reason ? `: ${s.reason}` : ''}`)
      expect(JSON.stringify(cs.map((c) => c.sha)) === JSON.stringify([sha.near, sha.docs, sha.unsafe, sha.clean, sha.merge]) && s.replay.commitsAvailable === 6, `[${engine}] the 5 first-parent commits after t0, oldest first; the side commit is not one, the 6th is past the limit (${cs.length} replayed, ${s.replay.commitsAvailable} available)`)
      expect(cs.every((c, i) => c.parent === (i === 0 ? sha.t0 : cs[i - 1].sha)), `[${engine}] each commit is checked against its first parent`)
      // #658 — on the learned engine a colour declaration's near miss is not a confident block: a warning
      const nearStatus = engine === 'learned' ? 'warnings-only' : 'blocked'
      expect(at('near')?.status === nearStatus && (engine === 'learned' ? at('near').warnings === 1 && at('near').errors === 0 : at('near').blocking.some((f) => f.file === 'src/a.css' && f.line === 3 && /#123457/.test(f.value))), `[${engine}] the near miss is ${nearStatus === 'blocked' ? 'blocked, named by file, line and value' : 'a warning (#658: not a confident block)'} (${JSON.stringify(at('near'))})`) // generic-ok: fixture repo path
      expect(at('docs')?.status === 'nothing-checked' && at('docs').docStatus === 'no-op', `[${engine}] a docs-only commit: nothing checked (${at('docs')?.status})`)
      expect(at('unsafe')?.status === 'skipped-unsafe' && /child-process/.test(at('unsafe').reason) && at('unsafe').exit === undefined, `[${engine}] a commit adding an unsafe config is skipped-unsafe; dna never ran on it (${at('unsafe')?.reason})`)
      expect(at('clean')?.status === 'passed', `[${engine}] the next commit runs again and passes (${at('clean')?.status}: ${at('clean')?.reason ?? ''})`)
      expect(at('merge')?.status === nearStatus && (engine === 'learned' || at('merge').blocking.some((f) => f.file === 'src/c.css' && /#123458/.test(f.value))), `[${engine}] the merge is replayed as one commit against its first parent, and ${engine === 'learned' ? 'warns' : 'blocks'} on the side branch's value`) // generic-ok: fixture repo path
      expect(s.replay.summary[nearStatus] === 2 && s.replay.summary.commits === 5, `[${engine}] the summary counts each status (${JSON.stringify(s.replay.summary)})`)
      expect(!JSON.stringify(s).includes('.c { color') && s.check === null, `[${engine}] no source line in the snapshot`)
    }
    // #553 review — git never has the network after repo code ran: every blob is fetched before
    // `dna start` (a diff from t0 and from the parent to each commit), and every git call after
    // it (the checkouts, the per-commit diff, ls-tree) runs with the network off
    for (const engine of ['old', 'learned']) {
      const tr = traces[engine]
      const firstOffline = tr.findIndex((c) => !c.network)
      const commits = runs[engine].replay.commits
      const fetchedBefore = (from, to) => from === to || tr.some((c, i) => i < firstOffline && c.network && c.args[0] === 'diff' && c.args.at(-2) === from && c.args.at(-1) === to)
      expect(firstOffline > 0 && commits.every((c) => fetchedBefore(sha.t0, c.sha) && fetchedBefore(c.parent, c.sha)), `[${engine}] every replayed commit's blobs are fetched (a diff from t0 and from its parent) before dna start (first offline call: ${firstOffline})`)
      const after = tr.slice(firstOffline)
      const denies = (c) => /\(deny network\*\)/.test(c.profile ?? '')
      expect(!HAS_SANDBOX || (tr.slice(0, firstOffline).every((c) => c.profile && !denies(c)) && after.every(denies)), `[${engine}] with the OS sandbox, git runs under a profile that denies the network from dna start on, and only then`)
      expect(after.every((c) => !c.network) && commits.every((k) => after.some((c) => c.args[0] === 'checkout' && c.args.at(-1) === k.sha)) && after.some((c) => c.args[0] === 'ls-tree'), `[${engine}] after dna start no git call has the network: the checkouts, diffs and ls-tree (${after.length} offline calls)`)
    }
    expect(!runs.learned.replay.commits[0].blocking?.length && runs.old.replay.commits[0].blocking.some((f) => f.rule !== 'off-system-near-miss'), 'each engine with its own rules: the old engine blocks, the learned one warns (#658)')
    expect(!fs.existsSync(path.join(cache, 'work', 'rp')) && !fs.existsSync(path.join(cache, 'tmp', 'rp')), 'the clone and tmp dir are removed after the replay')
    expect(isReplaySet(path.join(cache, 'snapshots', 'rp-old')), 'the snapshot set is a replay set')

    // a t0 that is not on the first-parent history (the side commit): a named failure, nothing run
    const bad = await runReplayEntry({ slug: 'rpbad', url: src, sha: sha.after, subdir: '.', category: 'fixture', stack: null, t0: sha.side }, makeContext(cache, { sandbox: HAS_SANDBOX ? SANDBOX : null, label: 'x', snapshots: null, timeoutMs: 60000, installTimeoutMs: 60000, unsafeLocalGit: true }))
    expect(bad.status === 'clone-failed' && /not on the first-parent history/.test(bad.reason) && !bad.steps.start, `a t0 off the first-parent history: named, dna not run (${bad.reason})`)

    // #569 — `replaySelect: 'style'`: only the commits that touch a style file (here by name: the
    // docs commits are left out; the tailwind config and the stylesheets are in)
    const sty = await runReplayEntry({ slug: 'rpstyle', url: src, sha: sha.after, subdir: '.', category: 'fixture', stack: null, t0: sha.t0 }, makeContext(cache, { sandbox: HAS_SANDBOX ? SANDBOX : null, label: 'x', snapshots: null, timeoutMs: 120000, installTimeoutMs: 60000, replayCommits: 5, replaySelect: 'style', unsafeLocalGit: true }))
    expect(sty.status === 'ok' && sty.replay.select === 'style' && JSON.stringify(sty.replay.commits.map((c) => c.sha)) === JSON.stringify([sha.near, sha.unsafe, sha.clean, sha.merge]) && sty.replay.commitsAvailable === 4, `style pick: the stylesheet, config and merge commits, not the docs ones (${sty.replay.commits.length} of ${sty.replay.commitsAvailable})`)
    expect(sty.replay.commits[1].parent === sha.docs && sty.replay.commits.find((c) => c.sha === sha.near)?.status === 'blocked', 'a picked commit is still checked against its own first parent')
    expect(runs.old.replay.select === 'all', 'the default pick is all')

    // #604 — a repo whose screen at t0 finds only what config code would run is replayed with
    // --no-exec-config (start and every check); a commit whose own screen finds only such things is
    // checked, not skipped; a commit adding a linked config is still skipped-unsafe
    {
      const xs = path.join(TMP, 'replay-exec-off')
      git(['init', '-q', '-b', 'main', xs], TMP)
      for (const [k, v] of [['maintenance.auto', 'false'], ['gc.auto', '0'], ['commit.gpgsign', 'false']]) git(['config', k, v], xs)
      write(xs, { 'tailwind.config.js': 'module.exports = { content: ["./src/**/*.css"], x: process.env.X }\n', 'src/tokens.css': ':root { --brand: #123456; }\n', 'src/a.css': '.a { color: var(--brand); }\n.b { color: #123456; }\n' }) // generic-ok: fixture
      const t0 = commit(xs, 't0: a config that reads the environment')
      write(xs, { 'tailwind.config.js': 'require("child_process")\nmodule.exports = { content: ["./src/**/*.css"], x: process.env.X }\n', 'src/a.css': '.a { color: var(--brand); }\n.b { color: #123456; }\n.c { color: #123457; }\n' }) // generic-ok: fixture
      const more = commit(xs, 'more config code and a near miss')
      write(xs, { 'real.js': 'module.exports = {}\n' })
      fs.symlinkSync('real.js', path.join(xs, 'postcss.config.js')) // generic-ok: fixture, a linked config
      const linked = commit(xs, 'a linked config')
      const xr = await runReplayEntry({ slug: 'rpx', url: xs, sha: linked, subdir: '.', category: 'fixture', stack: null, t0 }, makeContext(cache, { bun: null, sandbox: HAS_SANDBOX ? SANDBOX : null, label: 'x', snapshots: null, timeoutMs: 120000, installTimeoutMs: 60000, replayCommits: 5, unsafeLocalGit: true }))
      const at = (k) => xr.replay.commits.find((c) => c.sha === k)
      expect(xr.status === 'ok' && xr.execConfig?.enabled === false && /env-read/.test(xr.execConfig.reason) && /exec disabled/.test(xr.start?.stdout ?? ''), `[#604] the replay runs with --no-exec-config: execConfig recorded, start names the config not loaded (${xr.status}: ${xr.reason ?? ''}; ${JSON.stringify(xr.execConfig)})`)
      expect(at(more)?.status === 'blocked' && at(more).blocking.some((f) => /#123457/.test(f.value)), `[#604] a commit whose screen finds only config code is checked, not skipped (${at(more)?.status}: ${at(more)?.reason ?? ''})`)
      expect(at(linked)?.status === 'skipped-unsafe' && /linked-config/.test(at(linked).reason), `[#604] a commit adding a linked config is still skipped-unsafe (${at(linked)?.status}: ${at(linked)?.reason ?? ''})`)
    }

    // ── 4. --score of both sets; the labels of the fixture ─────────────────────────────────
    console.log('4. --score of two replay sets prints each engine; normal --compare unchanged')
    const near = runs.old.replay.commits[0].blocking.find((f) => /#123457/.test(f.value))
    const lbl = path.join(TMP, 'replay-labels.json')
    fs.writeFileSync(lbl, JSON.stringify({ labels: [
      { slug: 'rp', commit: sha.near, file: near.file, line: near.line, value: near.value, verdict: 'justified', reason: 'near miss of the declared brand colour, new in the commit', grader: 'ai' },
    ] }))
    const out = spawnSync(process.execPath, [RUNNER, '--cache', cache, '--score', 'rp-old,rp-learned', '--replay-labels', lbl], { encoding: 'utf8' })
    expect(out.status === 0 && /engine old/.test(out.stdout) && /engine learned/.test(out.stdout) && /per engine \(TOTAL\)/.test(out.stdout) && /PROVISIONAL/.test(out.stdout) && /history \(0\.2\.30 test/.test(out.stdout), `--score a,b prints each engine, the per-engine total, the provisional note and the 0.2.30 history (exit ${out.status} ${out.stderr})`)
    const sc = JSON.parse(fs.readFileSync(path.join(cache, 'snapshots', 'rp-old', 'score.json'), 'utf8'))
    expect(sc.kind === 'replay' && sc.total.blocked === 2 && sc.total.ungraded >= 1 && sc.ungradedBlocks.some((b) => b.commit === sha.merge), `score.json: the merge block is ungraded and named (${JSON.stringify(sc.total)})`)
    const mixed = spawnSync(process.execPath, [RUNNER, '--cache', cache, '--score', 'rp-old,nope'], { encoding: 'utf8' })
    expect(mixed.status === 1 && /no snapshots at/.test(mixed.stderr), '--score with a missing set fails, named')
    // normal snapshots: --compare reads them as before (a replay key only where a snapshot has one)
    const normal = { schema: 1, slug: 'n', category: 'c', status: 'ok', steps: {}, check: { findings: [] }, coverage: null, identity: null }
    for (const l of ['n1', 'n2']) write(path.join(cache, 'snapshots', l), { 'n.json': JSON.stringify(normal) })
    const cmp = compareLabels(path.join(cache, 'snapshots'), 'n1', 'n2')
    expect(cmp.differences === 0 && !/replay/.test(cmp.text), 'two equal normal sets compare as no differences, with no replay lines')
    const rcmp = compareLabels(path.join(cache, 'snapshots'), 'rp-old', 'rp-learned')
    expect(/engine: old → learned/.test(rcmp.text) && /replay [0-9a-f]{10}: blocked → warnings-only/.test(rcmp.text), 'two replay sets compare per commit (the old engine blocks, the learned one warns: #658)')
    const notReplay = spawnSync(process.execPath, [RUNNER, '--cache', cache, '--score', 'n1,n2'], { encoding: 'utf8' })
    expect(notReplay.status === 1 && /not a replay set/.test(notReplay.stderr), 'several labels in --score must be replay sets')
  }

  // ── 3. the scorer ────────────────────────────────────────────────────────────────────────
  console.log('3. the scorer: commit verdicts, the false-block share, ungraded blocks named')
  {
    expect(commitVerdict(['justified', 'justified']) === 'justified' && commitVerdict(['false']) === 'false' && commitVerdict(['justified', 'false']) === 'partly' && commitVerdict(['partly']) === 'partly' && commitVerdict(['false', null]) === null && commitVerdict([]) === null, 'a commit is justified/false when all its findings are, partly when mixed, ungraded while any finding has no label')
    const C = (n) => n.repeat(40).slice(0, 40)
    const f = (file, line, value, rule = 'off-system-near-miss') => ({ rule, file, line, kind: 'color', value })
    const snap = (slug, category, commits, engine = 'learned') => ({ kind: 'replay', slug, category, engine, status: 'ok', replay: { commits } })
    const snaps = new Map([
      ['a', snap('a', 'cat1', [
        { sha: C('1'), status: 'blocked', blocking: [f('x.css', 3, 'color: #123457')] },
        { sha: C('2'), status: 'blocked', blocking: [f('x.css', 4, 'padding: 13px'), f('y.css', 1, 'color: #fff')] },
        { sha: C('3'), status: 'passed' }, { sha: C('4'), status: 'nothing-checked' }, { sha: C('5'), status: 'skipped-unsafe', reason: 'x' },
      ])],
      ['b', snap('b', 'cat2', [
        { sha: C('6'), status: 'blocked', blocking: [f('z.tsx', 9, 'text-[13px]')] },
        { sha: C('7'), status: 'blocked', blocking: [f('z.tsx', 10, 'text-[11px]')] },
        { sha: C('8'), status: 'warnings-only' },
      ])],
      ['c', { kind: 'replay', slug: 'c', category: 'cat2', status: 'clone-failed', reason: 'replay: t0 x is not on the first-parent history', replay: { commits: [] } }],
    ])
    const labels = validateReplayLabels({ labels: [
      { slug: 'a', commit: C('1'), file: 'x.css', line: 3, value: 'COLOR: #123457', verdict: 'justified', reason: 'new near miss', grader: 'ai' },
      { slug: 'a', commit: C('2'), file: 'x.css', line: 4, value: 'padding: 13px', verdict: 'justified', reason: 'new off-grid value', grader: 'ai' },
      { slug: 'a', commit: C('2'), file: 'y.css', line: 1, value: 'color: #fff', verdict: 'false', reason: 'pre-existing, re-indented', grader: 'ai' },
      { slug: 'b', commit: C('6'), file: 'z.tsx', line: 9, value: 'text-[13px]', verdict: 'justified', reason: 'ai said so', grader: 'ai' },
      { slug: 'b', commit: C('6'), file: 'z.tsx', line: 9, value: 'text-[13px]', verdict: 'false', reason: 'the project uses 13px in 40 files', grader: 'founder' },
      { slug: 'zz', commit: C('9'), file: 'q.css', line: 1, value: 'x', verdict: 'false', reason: 'not in this run', grader: 'ai' },
    ] })
    expect(labels.length === 5, `one label per key, the founder's over the ai's (${labels.length})`)
    const s = scoreReplay({ snapshots: snaps, labels })
    expect(s.total.commits === 8 && s.total.blocked === 4 && s.total.ran === 7 && s.total.notRun === 1 && s.total.warningsOnly === 1 && s.total.nothingChecked === 1, `counts: 8 commits, 7 ran, 4 blocked (${JSON.stringify(s.total)})`)
    expect(s.total.graded === 3 && s.total.justified === 1 && s.total.partly === 1 && s.total.false === 1 && s.total.ungraded === 1, 'graded 3 (1 justified, 1 partly, 1 false), 1 ungraded')
    expect(Math.abs(s.total.falseBlockShare - 1 / 3) < 1e-9 && Math.abs(s.total.blockedShare - 4 / 7) < 1e-9, `false-block share = false / graded = 1/3 (${s.total.falseBlockShare})`)
    expect(s.categories.cat1.falseBlockShare === 0 && s.categories.cat2.falseBlockShare === 1 && s.categories.cat2.ungraded === 1, 'per category')
    expect(s.ungradedBlocks.length === 1 && s.ungradedBlocks[0].slug === 'b' && s.ungradedBlocks[0].commit === C('7') && s.ungradedBlocks[0].ungraded[0].value === 'text-[11px]', 'the ungraded block is named with its finding, never guessed')
    expect(s.notReplayed.c && /first-parent/.test(s.notReplayed.c), 'a repo with no replayed commit is named with why')
    expect(s.labels.used === 4 && s.labels.byGrader.founder === 1 && s.labels.byGrader.ai === 3, `labels used by grader (${JSON.stringify(s.labels)})`)
    const text = formatReplayScore([{ ...s, label: 'x' }], null)
    expect(/ungraded blocks: 1/.test(text) && /33\.3%/.test(text) && /PROVISIONAL/.test(text), 'the scorecard prints the share, the ungraded blocks and that ai grades are provisional')
    // #553 review — the sample size and its interval are printed with every share
    const w = wilson(14, 17)
    expect(Math.abs(w[0] - 0.5897) < 1e-3 && Math.abs(w[1] - 0.9381) < 1e-3 && wilson(0, 0) === null && wilson(0, 5)[0] === 0, `the 95% Wilson interval (14/17: ${w.map((x) => x.toFixed(4)).join('–')})`)
    expect(s.total.gradedRepos === 2 && s.categories.cat1.gradedRepos === 1 && /rests on 3 graded blocked commit\(s\) from 2 repo\(s\), out of 8 commits replayed; 95% interval 6\.1%–79\.2%/.test(text), `the scorecard says how many graded blocks, from how many repos, the share rests on, with its interval (${text.split('\n').find((l) => /rests on/.test(l))})`)
    expect(/no graded blocked commit, so no share/.test(formatReplayScore([{ ...scoreReplay({ snapshots: new Map(), labels: [] }), label: 'e' }], null)), 'with no graded block the scorecard says there is no share')
    expect(replayKey('a', C('1'), 'x.css', 3, 'Color: #123457 → advice') === replayKey('a', C('1'), 'x.css', 3, 'color: #123457'), 'the key ignores dna\'s advice and case')
    for (const [bad, why] of [
      [{ slug: 'a', commit: 'abc', file: 'x', line: 1, value: 'v', verdict: 'false', reason: 'r', grader: 'ai' }, 'a short commit'],
      [{ slug: 'a', commit: C('1'), file: 'x', line: 1, value: 'v', verdict: 'wrong', reason: 'r', grader: 'ai' }, 'an unknown verdict'],
      [{ slug: 'a', commit: C('1'), file: 'x', line: 1, value: 'v', verdict: 'false', reason: 'r', grader: 'bot' }, 'an unknown grader'],
      [{ slug: 'a', commit: C('1'), file: 'x', line: 1, value: 'v', verdict: 'false', reason: 'two\nlines', grader: 'ai' }, 'a reason of two lines'],
      [{ slug: 'a', commit: C('1'), file: 'x', line: 1, value: 'v', verdict: 'false', reason: 'r', grader: 'ai', snippet: 'x' }, 'an unknown key (a snippet)'],
    ]) { let threw = false; try { validateReplayLabels({ labels: [bad] }) } catch { threw = true } expect(threw, `a label with ${why} is refused`) }
    let dup = false
    try { validateReplayLabels({ labels: [labels[0], { ...labels[0] }] }) } catch { dup = true }
    expect(dup, 'two labels of one grader on one key are refused')
    // the committed labels file
    const committed = JSON.parse(fs.readFileSync(path.join(CORPUS, 'replay-labels.json'), 'utf8'))
    const ok = (() => { try { return validateReplayLabels(committed) } catch (e) { return e } })()
    expect(Array.isArray(ok) && ok.length > 0, `replay-labels.json is valid (${Array.isArray(ok) ? `${ok.length} labels` : ok.message})`)
    expect(typeof committed.criteria?.justified === 'string' && typeof committed.criteria?.partly === 'string' && typeof committed.criteria?.false === 'string', 'replay-labels.json writes the grading criteria down')
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true })
}

console.log(failures ? `\n✗ corpus-replay: ${failures} failure(s)\n` : '\n✓ corpus-replay: all checks passed\n')
process.exit(failures ? 1 : 0)
