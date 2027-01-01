#!/usr/bin/env node
/**
 * Issue #691 — two branches each added a status component next to Badge (area C, run c2: StatusChip
 * on one, StateBadge on the other). Each branch alone passed, both merged, and dna said nothing at
 * the merge. On a merge, `dna similar` (the hook's similar step) now compares the library
 * components each side ADDED since the merge base with each other, and names the one to keep.
 *
 *   [wrappers]   both sides wrap Badge: one advisory line naming both, keep Badge (never blocks);
 *   [rebuilds]   both sides copy Badge: keep Badge; `similar.block: true` blocks;
 *   [keep]       two new near-identical components with no library twin: keep the one on HEAD;
 *   [conflict]   a merge that conflicted and was resolved (`git commit` with MERGE_HEAD) is compared too;
 *   [hook]       the real pre-merge-commit hook refuses the merge with `similar.block: true`;
 *   [diff]       a diff whose head is a merge commit (`--base HEAD^1`) is compared; a plain diff vs
 *                HEAD, and a commit that is no merge, run no merge pass;
 *   [unrelated]  a component one side added that is not like the other side's is not reported;
 *   [batch]      the base is read once for every library pair, not with 2 git processes per pair.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runSimilar } from '../core/index.mjs'
import { withOutputSink } from '../core/output.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
const tmps = []
const gitCfg = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-691-gitcfg-')), 'gitconfig'); tmps.push(path.dirname(gitCfg)); fs.writeFileSync(gitCfg, '')
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: gitCfg, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }
const git = (root, ...a) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: root, encoding: 'utf8', env: ENV })
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const similar = async (root, opts = {}) => { const lines = []; const result = await withOutputSink((a) => { lines.push(a.map(String).join(' ')) }, () => runSimilar({ root, ...opts })); return { result, out: lines.join('\n') } }

const BADGE = `import type { ReactNode } from 'react'
export type BadgeTone = 'neutral' | 'ok' | 'bad'
const tones: Record<BadgeTone, string> = { neutral: 'bg-gray-100 text-gray-700', ok: 'bg-green-50 text-green-700', bad: 'bg-red-50 text-red-700' }
export function Badge({ tone = 'neutral', children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={\`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium \${tones[tone]}\`}>{children}</span>
}
`
const CARD = `export function Card({ children }: { children: React.ReactNode }) {\n  return <div className="rounded-xl border bg-white p-6 shadow-sm">{children}</div>\n}\n`
// what each chat wrote (c2's dna arms): a thin wrapper around Badge
const WRAP = (name, prop) => `import { Badge, type BadgeTone } from './Badge'
const map: Record<string, BadgeTone> = { a: 'ok', b: 'bad', c: 'neutral' }
export function ${name}({ ${prop} }: { ${prop}: string }) {
  return <Badge tone={map[${prop}]}>{${prop}}</Badge>
}
`
// what each chat wrote (c2's control arms): a hand-built copy of Badge
const COPY = (name, extra = '') => `import type { ReactNode } from 'react'
export function ${name}({ ok, children }: { ok: boolean; children: ReactNode }) {
  return <span className={\`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium${extra} \${ok ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}\`}>{children}</span>
}
`
// a net-new shape (no library twin), written twice under two names
const PANEL = (name, extra = '') => `export function ${name}({ title, body }: { title: string; body: string }) {
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4${extra}">
      <h3 className="text-sm font-semibold text-amber-900">{title}</h3>
      <p className="text-sm text-amber-800">{body}</p>
      <button className="self-start rounded-md bg-amber-600 px-3 py-1 text-white">OK</button>
    </section>
  )
}
`
function project(name, files, similarCfg) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-691-${name}-`))); tmps.push(root)
  w(root, '.dna/identity.yaml', 'palette:\n  brand: { value: "#0055aa", from: code }\nscales:\n  spacing: 4\n')
  w(root, 'app/index.css', ':root { --brand: #0055aa; }\n')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['app'], tokenSources: ['app/index.css'], inventory: { dirs: ['app/components'] }, rules: { 'color-family-allowlist': { severity: 'off' } }, ...(similarCfg ? { similar: similarCfg } : {}) }))
  w(root, '.gitignore', 'node_modules\n.dna/log.jsonl\n.dna/state.json\n.dna/decisions.jsonl\n')
  w(root, 'app/components/Badge.tsx', BADGE)
  w(root, 'app/components/Card.tsx', CARD)
  for (const [f, c] of Object.entries(files ?? {})) w(root, f, c)
  git(root, 'init', '-q', '-b', 'main'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'init')
  return root
}
// two chats on two branches off main; `a` is merged first (as c2 did, --no-ff), `b` is merged now
function twoBranches(root, a, b) {
  for (const [br, files] of [['a', a], ['b', b]]) {
    git(root, 'checkout', '-q', '-b', br, 'main')
    for (const [f, c] of Object.entries(files)) w(root, f, c)
    git(root, 'add', '-A'); git(root, 'commit', '-qm', br, '--no-verify')
  }
  git(root, 'checkout', '-q', 'main')
  git(root, 'merge', '-q', '--no-ff', '--no-verify', '-m', 'merge a', 'a')
}
const startMerge = (root) => git(root, 'merge', '-q', '--no-ff', '--no-commit', 'b')
const head = (root) => git(root, 'rev-parse', 'HEAD').stdout.trim()

try {
  console.log('\n[wrappers] both sides wrap Badge (c2\'s dna arms)')
  for (const block of [false, true]) {
    const root = project(`wrap-${block}`, null, block ? { block: true } : undefined)
    twoBranches(root, { 'app/components/StatusChip.tsx': WRAP('StatusChip', 'status') }, { 'app/components/StateBadge.tsx': WRAP('StateBadge', 'state') })
    const m = startMerge(root)
    expect(m.status === 0 && fs.existsSync(path.join(root, '.git/MERGE_HEAD')), `[wrappers] the merge stops before its commit, MERGE_HEAD present (block ${block})`, m.stderr)
    const { result, out } = await similar(root, { staged: true })
    const f = result.mergeFindings ?? []
    expect(f.length === 1 && f[0].via === 'wrapper' && f[0].keep.name === 'Badge' && f[0].keep.path === 'app/components/Badge.tsx' && f[0].keep.why === 'library', `[wrappers] one merge finding: both wrap Badge, keep Badge (block ${block}; ${JSON.stringify(f)})`, out)
    expect(f[0]?.components.map((c) => `${c.component}@${c.side}:${c.file}`).join(' ') === 'StatusChip@HEAD:app/components/StatusChip.tsx StateBadge@MERGE_HEAD:app/components/StateBadge.tsx', '[wrappers] both components, their files and their sides are named', JSON.stringify(f[0]?.components))
    expect(/app\/components\/StatusChip\.tsx:4 {2}StatusChip \(HEAD\) and app\/components\/StateBadge\.tsx:4 {2}StateBadge \(MERGE_HEAD\): both wrap <Badge> \(app\/components\/Badge\.tsx\); keep <Badge>, the existing component/.test(out), '[wrappers] the line names both paths and the one to keep', out)
    expect(result.code === 0 && !f[0]?.blocking, `[wrappers] advisory: exit 0 (block ${block})`, JSON.stringify({ code: result.code, blocking: f[0]?.blocking }))
    expect(/ℹ merge: library components each side added since [0-9a-f]{7} — HEAD 1, MERGE_HEAD 1 — compared with each other/.test(out) && result.merge?.sides?.length === 2, '[wrappers] the merge pass says what it compared', out)
  }
  {
    // the record of why one exists (similar.exclude) silences the pair
    const root = project('wrap-exclude', null, { exclude: ['StateBadge'] })
    twoBranches(root, { 'app/components/StatusChip.tsx': WRAP('StatusChip', 'status') }, { 'app/components/StateBadge.tsx': WRAP('StateBadge', 'state') })
    startMerge(root)
    const { result, out } = await similar(root, { staged: true })
    expect(!(result.mergeFindings ?? []).length, '[wrappers] a wrapper listed in similar.exclude is not paired', out)
  }

  console.log('\n[rebuilds] both sides copy Badge (c2\'s control arms)')
  for (const block of [false, true]) {
    const root = project(`copy-${block}`, null, block ? { block: true } : undefined)
    twoBranches(root, { 'app/components/StatusChip.tsx': COPY('StatusChip') }, { 'app/components/StateBadge.tsx': COPY('StateBadge', ' whitespace-nowrap') })
    startMerge(root)
    const { result, out } = await similar(root, { staged: true })
    const f = result.mergeFindings ?? []
    expect(f.length === 1 && f[0].keep.name === 'Badge' && f[0].components[0].component === 'StatusChip' && f[0].components[1].component === 'StateBadge', `[rebuilds] one merge finding naming both copies, keep Badge (block ${block}; ${JSON.stringify(f)})`, out)
    if (block) expect(result.code === 1 && f[0]?.blocking === true && /✗ similar — 1 duplicate\(s\) across the sides of this merge .* similar\.block: true, 1 of them blocks/.test(out), '[rebuilds] similar.block: true — the duplicate blocks, exit 1', out)
    if (block) expect(/keep <Badge>, the existing component, and use it in place of both, or record why both exist: add its name to similar\.exclude/.test(out) && /the merge is not committed yet: once the duplicate is removed or listed in similar\.exclude, `git add` the change and run `git commit` to conclude the merge/.test(out), '[rebuilds] a blocking duplicate names the way past it (similar.exclude) and how to conclude the merge', out)
    else expect(result.code === 0 && f[0]?.blocking === undefined && /⚠ similar — 1 duplicate\(s\) across the sides of this merge/.test(out), '[rebuilds] without similar.block: a warning, exit 0', out)
  }
  {
    // one side wraps Badge, the other copies it (c2's shadcn control arm): both stand for Badge
    const root = project('mixed')
    twoBranches(root, { 'app/components/StatusChip.tsx': COPY('StatusChip') }, { 'app/components/StateBadge.tsx': WRAP('StateBadge', 'state') })
    startMerge(root)
    const { result, out } = await similar(root, { staged: true })
    const f = result.mergeFindings ?? []
    expect(f.length === 1 && f[0].via === 'wrapper-and-copy' && f[0].keep.name === 'Badge' && /both stand for <Badge> .*one wraps it, the other is a copy of it/.test(out), `[rebuilds] a wrapper and a copy of Badge: both stand for Badge (${JSON.stringify(f)})`, out)
  }

  console.log('\n[keep] two new near-identical components, no library twin: keep the one already on HEAD')
  {
    const root = project('keep', null, { block: true })
    twoBranches(root, { 'app/components/Notice.tsx': PANEL('Notice') }, { 'app/components/Callout.tsx': PANEL('Callout', ' shadow-sm') })
    startMerge(root)
    const { result, out } = await similar(root, { staged: true })
    const f = result.mergeFindings ?? []
    expect(f.length === 1 && f[0].keep.name === 'Notice' && f[0].keep.why === 'first-side' && f[0].keep.path === 'app/components/Notice.tsx', `[keep] keep Notice, the one on HEAD (${JSON.stringify(f)})`, out)
    expect(/Notice \(HEAD\) and app\/components\/Callout\.tsx:\d+ {2}Callout \(MERGE_HEAD\): nearly identical \(\d+%\); keep Notice, already on HEAD, and use it in place of Callout, or record why both exist: add "Callout" to similar\.exclude/.test(out) && result.code === 1, '[keep] the line says which to keep and why, and how to record why both exist; similar.block blocks', out)
  }

  console.log('\n[unrelated] components the sides added that are not alike are not reported')
  {
    const root = project('unrelated')
    twoBranches(root, { 'app/components/Notice.tsx': PANEL('Notice') }, { 'app/components/StateBadge.tsx': WRAP('StateBadge', 'state') })
    startMerge(root)
    const { result, out } = await similar(root, { staged: true })
    expect(!(result.mergeFindings ?? []).length && result.merge?.sides?.[0]?.added?.join() === 'Notice' && result.merge.sides[1].added.join() === 'StateBadge', '[unrelated] a panel and a Badge wrapper: compared, no pair', out)
  }

  console.log('\n[conflict] a merge that conflicted, resolved and concluded with git commit')
  {
    const root = project('conflict', { 'app/components/index.ts': "export { Badge } from './Badge'\n" })
    twoBranches(root,
      { 'app/components/StatusChip.tsx': WRAP('StatusChip', 'status'), 'app/components/index.ts': "export { Badge } from './Badge'\nexport { StatusChip } from './StatusChip'\n" },
      { 'app/components/StateBadge.tsx': WRAP('StateBadge', 'state'), 'app/components/index.ts': "export { Badge } from './Badge'\nexport { StateBadge } from './StateBadge'\n" })
    const m = startMerge(root)
    expect(m.status !== 0 && /CONFLICT/.test(m.stdout + m.stderr), '[conflict] the merge conflicts in index.ts', m.stdout + m.stderr)
    w(root, 'app/components/index.ts', "export { Badge } from './Badge'\nexport { StatusChip } from './StatusChip'\nexport { StateBadge } from './StateBadge'\n")
    git(root, 'add', '-A')
    const { result, out } = await similar(root, { staged: true })
    const f = result.mergeFindings ?? []
    expect(f.length === 1 && f[0].via === 'wrapper' && f[0].components.map((c) => c.component).join() === 'StatusChip,StateBadge', `[conflict] resolved and staged: the pair is found (${JSON.stringify(f)})`, out)
  }

  console.log('\n[hook] the real pre-merge-commit hook')
  {
    const root = project('hook', null, { block: true })
    w(root, 'node_modules/.bin/dna', `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`); fs.chmodSync(path.join(root, 'node_modules/.bin/dna'), 0o755)
    const inst = spawnSync(process.execPath, [BIN, 'hook', 'install'], { cwd: root, encoding: 'utf8', env: ENV })
    expect(inst.status === 0 && fs.existsSync(path.join(root, '.git/hooks/pre-merge-commit')), '[hook] dna hook install writes pre-commit and pre-merge-commit', inst.stdout + inst.stderr)
    twoBranches(root, { 'app/components/Notice.tsx': PANEL('Notice') }, { 'app/components/Callout.tsx': PANEL('Callout', ' shadow-sm') })
    const before = head(root)
    const m = git(root, 'merge', '--no-ff', '-m', 'merge b', 'b')
    const out = m.stdout + m.stderr
    // (git writes MERGE_HEAD after pre-merge-commit: the side merged in is named as git was given it)
    expect(m.status !== 0 && head(root) === before && /Notice \(HEAD\) and app\/components\/Callout\.tsx:\d+ {2}Callout \(b\): nearly identical/.test(out), '[hook] git merge: the merge that brings a second copy in is refused, both named', out)
  }

  console.log('\n[blocked-plain] a blocked run that is no in-progress merge says "blocked" and no "advisory (exit 0)" (review of #691)')
  {
    const root = project('plainblock', { 'app/components/Notice.tsx': PANEL('Notice') }, { block: true })
    w(root, 'node_modules/.bin/dna', `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`); fs.chmodSync(path.join(root, 'node_modules/.bin/dna'), 0o755)
    spawnSync(process.execPath, [BIN, 'hook', 'install'], { cwd: root, encoding: 'utf8', env: ENV })
    w(root, 'app/components/Callout.tsx', PANEL('Callout', ' shadow-sm')); git(root, 'add', '-A')
    const before = head(root)
    const c = git(root, 'commit', '-qm', 'add callout')
    const out = c.stdout + c.stderr
    expect(c.status !== 0 && head(root) === before && /blocked \(similar\.block: true\)/.test(out) && !/advisory \(exit 0\)/.test(out) && !/the merge is not committed yet/.test(out), '[blocked-plain] a plain commit blocked by a rebuild: blocked, no advisory (exit 0) line', out)
  }
  {
    const root = project('diffblock', null, { block: true })
    twoBranches(root, { 'app/components/Notice.tsx': PANEL('Notice') }, { 'app/components/Callout.tsx': PANEL('Callout', ' shadow-sm') })
    git(root, 'merge', '-q', '--no-ff', '--no-verify', '-m', 'merge b', 'b')
    const d = await similar(root, { base: 'HEAD^1' })
    expect(d.result.code === 1 && /blocked \(similar\.block: true\)/.test(d.out) && !/advisory \(exit 0\)/.test(d.out), '[blocked-plain] --base HEAD^1 on a merge commit, blocked: no advisory (exit 0) line', d.out)
  }

  console.log('\n[together] a pair one branch already held before the merge is not this merge\'s (review of #691)')
  {
    // b's commit (Callout) cherry-picked onto main, which had merged a (Notice): merging b brings
    // nothing new, and the real hook lets it land under similar.block: true
    const root = project('cherry', null, { block: true })
    w(root, 'node_modules/.bin/dna', `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`); fs.chmodSync(path.join(root, 'node_modules/.bin/dna'), 0o755)
    spawnSync(process.execPath, [BIN, 'hook', 'install'], { cwd: root, encoding: 'utf8', env: ENV })
    twoBranches(root, { 'app/components/Notice.tsx': PANEL('Notice') }, { 'app/components/Callout.tsx': PANEL('Callout', ' shadow-sm') })
    const cp = git(root, 'cherry-pick', 'b')
    expect(cp.status === 0, '[together] b\'s commit is cherry-picked onto main', cp.stdout + cp.stderr)
    const before = head(root)
    const m = git(root, 'merge', '--no-ff', '-m', 'merge b', 'b')
    const out = m.stdout + m.stderr
    expect(m.status === 0 && head(root) !== before && !/duplicate\(s\) across the sides/.test(out) && /1 like pair\(s\) already together on one side before this merge, not this merge's \(Notice ~ Callout\)/.test(out), '[together] cherry-picked: the merge lands, the pair is named as not this merge\'s', out)
  }
  {
    // a stacked branch b (Callout, on top of a's Notice) after a was squash-merged into main
    const root = project('squash')
    git(root, 'checkout', '-q', '-b', 'a')
    w(root, 'app/components/Notice.tsx', PANEL('Notice')); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'a', '--no-verify')
    git(root, 'checkout', '-q', '-b', 'b')
    w(root, 'app/components/Callout.tsx', PANEL('Callout', ' shadow-sm')); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'b', '--no-verify')
    git(root, 'checkout', '-q', 'main')
    git(root, 'merge', '-q', '--squash', 'a'); git(root, 'commit', '-qm', 'squash a', '--no-verify')
    startMerge(root)
    const { result, out } = await similar(root, { staged: true })
    expect(!(result.mergeFindings ?? []).length && result.merge?.alreadyTogether?.[0]?.components?.join() === 'Notice,Callout', `[together] squash-merged stack: Notice and Callout were together on b, not this merge's (${JSON.stringify(result.merge)})`, out)
  }

  console.log('\n[diff] a diff whose head is a merge commit; a diff and a commit that are no merge')
  {
    const root = project('diff')
    twoBranches(root, { 'app/components/StatusChip.tsx': WRAP('StatusChip', 'status') }, { 'app/components/StateBadge.tsx': WRAP('StateBadge', 'state') })
    git(root, 'merge', '-q', '--no-ff', '--no-verify', '-m', 'merge b', 'b')
    const d = await similar(root, { base: 'HEAD^1' })
    const f = d.result.mergeFindings ?? []
    expect(f.length === 1 && f[0].components.map((c) => `${c.component}@${c.side}`).join() === 'StatusChip@HEAD^1,StateBadge@HEAD^2', `[diff] --base HEAD^1 on a merge commit: the sides are its parents (${JSON.stringify(f)})`, d.out)
    const plain = await similar(root, {})
    expect(!plain.result.mergeFindings && !plain.result.merge && !/ℹ merge:/.test(plain.out), '[diff] a diff vs HEAD (the merge is in its base): no merge pass', plain.out)
    w(root, 'app/components/Other.tsx', WRAP('Other', 'kind')); git(root, 'add', '-A')
    const st = await similar(root, { staged: true })
    expect(!st.result.mergeFindings && !st.result.merge && !/ℹ merge:/.test(st.out), '[diff] a staged commit that is no merge: no merge pass', st.out)
  }

  console.log('\n[batch] one base read for every library pair (area F: 2 git processes per pair before)')
  {
    // 16 near-identical library components; an edit to one makes it compared with the other 15,
    // every pair judged at the base
    const files = {}
    for (let i = 0; i < 16; i++) files[`app/components/Tile${i}.tsx`] = `export function Tile${i}({ a, b }: { a: string; b: string }) {\n  return (\n    <div className="flex flex-col gap-1 rounded-lg border bg-white p-4 shadow-sm">\n      <span className="text-xs font-semibold uppercase text-gray-500">{a}</span>\n      <span className="text-lg font-bold text-gray-900">{b}</span>\n    </div>\n  )\n}\n`
    const root = project('batch', files)
    w(root, 'app/components/Tile0.tsx', files['app/components/Tile0.tsx'].replace('{b}</span>', '{b}!</span>'))
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-691-gitbin-')); tmps.push(bin)
    const log = path.join(bin, 'calls.log')
    const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
    w(bin, 'git', `#!/bin/sh\necho x >> "${log}"\nexec "${realGit}" "$@"\n`); fs.chmodSync(path.join(bin, 'git'), 0o755)
    const r = spawnSync(process.execPath, [BIN, 'similar'], { cwd: root, encoding: 'utf8', env: { ...ENV, PATH: `${bin}${path.delimiter}${ENV.PATH}` } })
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length : -1
    expect(/1 pair\(s\) of library components were already nearly identical before this change .*Tile0 ~ Tile1/.test(r.stdout + r.stderr), '[batch] the edited Tile0 is judged against its twins at the base (a twin before the change: not reported)', r.stdout + r.stderr)
    expect(calls > 0 && calls <= 12, `[batch] ${calls} git process(es) for 15 pairs (≤ 12; 2 per pair was 30+)`, r.stdout + r.stderr)
  }
} finally {
  for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
}
console.log(failures ? `\n✗ similar-merge-691 — ${failures} failure(s)` : '\n✓ similar-merge-691 — duplicates the sides of a merge added are found, with the one to keep; the base is read once')
process.exit(failures ? 1 : 0)
