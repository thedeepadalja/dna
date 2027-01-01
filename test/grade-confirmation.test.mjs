#!/usr/bin/env node
/**
 * Issue #605 — confirmed grading: the `confirmation` schema (score.mjs), the readiness bar's
 * "grades confirmed" row, the blind packets (test/corpus/grade-packets.mjs) and the merge of the
 * graders' results (test/corpus/grade-merge.mjs). Synthetic data only: no network, no dna run.
 *
 *   1. schema: what a confirmation may hold, per kind; existing labels without one still validate
 *   2. confirmationState: founder, confirmed, disputed, a stale confirmation
 *   3. the readiness row: all confirmed PASS, one short MISS, one disputed MISS, no replay set MISS
 *   4. packets: blind items, stable ids, one item per key, the audit sample, batches, snippets
 *   5. merge: refusals, confirmed / disputed / agreed-other (never a silent flip), --adopt, the
 *      audit, --settle (#621), the report, and the label files written back in their own format
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { validateLabels, validateReplayLabels, confirmationState, scoreSlice, formatSlice, SLICE_READINESS } from './corpus/score.mjs'
import { collectTargets, selectItems, batchItems, blindItem, snippetOf, hunkAround, labelItemId, replayItemId, idIndex, labelCriteria, replayCriteria, FORBIDDEN_ITEM_KEYS } from './corpus/grade-packets.mjs'
import { readResults, readSettlements, mergeGrades, formatReport, serialiseLabels, serialiseReplayLabels } from './corpus/grade-merge.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CORPUS = path.join(HERE, 'corpus')
let failures = 0
const expect = (ok, msg) => { if (ok) console.log(`  ok   ${msg}`); else { failures++; console.log(`  FAIL ${msg}`) } }
const throws = (fn, re) => { try { fn(); return false } catch (e) { return re.test(e.message) } }

const label = (o) => ({ slug: 'a', file: 'x.tsx', line: 10, rule: 'off-grid-spacing', valueKey: null, verdict: 'real_drift', reason: 'r', source: 'ai', ...o })
const C = (n) => n.repeat(40)
const rgrade = (o) => ({ slug: 'a', commit: C('1'), file: 'x.tsx', line: 1, value: 'p-[13px]', verdict: 'justified', reason: 'r', grader: 'ai', ...o })
const ga = (verdict, reason = 'because') => ({ verdict, reason })
const conf = (status, a, b, o = {}) => ({ status, a: ga(a), b: ga(b), ...o })

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-grade-605-')))
try {
  console.log('1. schema')
  {
    expect(validateLabels([label(), label({ confirmation: conf('confirmed', 'real_drift', 'real_drift') })]).length === 2, 'a label with and one without a confirmation both validate (backward compatible)')
    expect(validateReplayLabels({ labels: [rgrade({ confirmation: conf('disputed', 'justified', 'false') })] }).length === 1, 'a replay grade may carry a confirmation (its keys are otherwise closed)')
    expect(throws(() => validateReplayLabels({ labels: [rgrade({ snippet: 'x' })] }), /unknown key "snippet"/), '...any other new key is still refused')
    expect(throws(() => validateLabels([label({ confirmation: { ...conf('confirmed', 'real_drift', 'real_drift'), status: 'ok' } })]), /status "ok"/), 'an unknown status is refused')
    expect(throws(() => validateLabels([label({ confirmation: conf('confirmed', 'justified', 'justified') })]), /a verdict "justified"/), 'a label confirmation with a replay verdict is refused')
    expect(throws(() => validateReplayLabels({ labels: [rgrade({ confirmation: conf('confirmed', 'real_drift', 'real_drift') })] }), /a verdict "real_drift"/), '...and a replay one with a label verdict')
    expect(throws(() => validateLabels([label({ confirmation: conf('confirmed', 'real_drift', 'intentional') })]), /confirmed, but a/), '"confirmed" with A and B differing is refused')
    expect(throws(() => validateLabels([label({ confirmation: { status: 'disputed', a: ga('real_drift') } })]), /b must be/), 'disputed needs both graders')
    expect(validateLabels([label({ source: 'ai', confirmation: { status: 'founder', note: 'settled 2026-11-20' } })]).length === 1, 'a founder settlement needs no graders')
    expect(throws(() => validateLabels([label({ confirmation: { ...conf('disputed', 'real_drift', 'real_drift'), agreed: 'intentional' } })]), /agreed must be/), '"agreed" must be the verdict both gave')
    expect(throws(() => validateLabels([label({ confirmation: { ...conf('confirmed', 'real_drift', 'real_drift'), audit: { verdict: 'real_drift', reason: 'r' } } })]), /seed/), 'an audit without its seed is refused')
    expect(throws(() => validateLabels([label({ confirmation: conf('confirmed', 'real_drift', 'real_drift', { a: { verdict: 'real_drift', reason: 'two\nlines' } }) })]), /one line/), 'a two-line reason is refused')
    expect(throws(() => validateLabels([label({ confirmation: { ...conf('confirmed', 'real_drift', 'real_drift'), source: 'x' } })]), /unknown key "source"/), 'an unknown confirmation key is refused')
  }

  console.log('2. confirmationState')
  {
    expect(confirmationState(label()) === 'unconfirmed' && confirmationState(label({ source: 'reviewer' })) === 'unconfirmed', 'an ai or reviewer label with no confirmation is unconfirmed (a reviewer grade is one grader)')
    expect(confirmationState(label({ source: 'founder' })) === 'founder' && confirmationState(rgrade({ grader: 'founder' })) === 'founder', 'a founder label or replay grade is confirmed as it is')
    expect(confirmationState(label({ confirmation: conf('confirmed', 'real_drift', 'real_drift') })) === 'confirmed', 'A and B agree on the verdict: confirmed')
    expect(confirmationState(label({ verdict: 'intentional', confirmation: conf('confirmed', 'real_drift', 'real_drift') })) === 'unconfirmed', 'the verdict changed after A and B agreed on another: no longer confirmed')
    expect(confirmationState(label({ confirmation: conf('disputed', 'real_drift', 'intentional') })) === 'disputed' && confirmationState(label({ confirmation: { status: 'founder' } })) === 'founder', 'disputed; founder-settled')
  }

  console.log('3. the readiness row "grades confirmed"')
  {
    expect(SLICE_READINESS.confirmed === 1, 'the bar: every grade confirmed (1)')
    const members = new Map(['a', 'b'].map((s) => [s, { cssInJs: false }]))
    const ok = conf('confirmed', 'real_drift', 'real_drift')
    const labs = (extra = {}) => [label({ slug: 'a', confirmation: ok }), label({ slug: 'b', line: 40, confirmation: ok }), label({ slug: 'b', line: 70, source: 'founder' }), label({ slug: 'z', line: 5 }), { ...label({ slug: 'a', line: 90, confirmation: ok }), ...extra }]
    const blocked = (slug, i) => ({ sha: C(String(i)), parent: C('f'), status: 'blocked', blocking: [{ rule: 'off-system-near-miss', file: 'x.tsx', line: i, value: 'p-[13px] → off-system near-miss' }] })
    const rset = new Map(['a', 'b'].map((slug) => [slug, { slug, kind: 'replay', status: 'ok', category: 'c', replay: { commits: [blocked(slug, 1), blocked(slug, 2), { sha: C('3'), status: 'passed' }] } }]))
    const rconf = conf('confirmed', 'justified', 'justified')
    const rl = (o2 = {}) => ['a', 'b'].flatMap((slug) => [1, 2].map((i) => rgrade({ slug, commit: C(String(i)), line: i, confirmation: rconf, ...(slug === 'b' && i === 2 ? o2 : {}) }))).concat([rgrade({ slug: 'a', commit: C('9'), line: 9 })])
    const sc = (labels, replayLabels, replay = rset) => scoreSlice({ members, labels, snapshots: null, replaySnapshots: replay, replayLabels: validateReplayLabels({ labels: replayLabels }) })
    const all = sc(labs(), rl())
    expect(all.readiness.confirmed.pass && all.confirmation.total === 8 && all.confirmation.confirmed === 8 && all.confirmation.labels.total === 4 && all.confirmation.replay.total === 4, `every slice label (4, the one outside the slice not counted) and every used replay grade (4; the grade of no blocked commit not counted) confirmed: PASS (${JSON.stringify(all.confirmation)})`)
    const short = sc(labs({ confirmation: undefined }), rl())
    expect(!short.readiness.confirmed.pass && short.readiness.confirmed.measured && short.confirmation.confirmed === 7 && short.confirmation.disputed === 0, 'one label short: MISS (7/8)')
    const shortReplay = sc(labs(), rl({ confirmation: undefined, grader: 'reviewer' }))
    expect(!shortReplay.readiness.confirmed.pass && shortReplay.confirmation.replay.confirmed === 3, 'one replay grade short (a reviewer grade with no two graders): MISS')
    const disputed = sc(labs({ confirmation: conf('disputed', 'real_drift', 'intentional') }), rl())
    expect(!disputed.readiness.confirmed.pass && disputed.confirmation.disputed === 1 && disputed.confirmation.confirmed === 7, 'one disputed: MISS, and counted as disputed')
    const founderReplay = sc(labs(), rl({ confirmation: undefined, grader: 'founder' }))
    expect(founderReplay.readiness.confirmed.pass, 'a founder replay grade counts as confirmed')
    const noReplay = sc(labs(), rl(), null)
    expect(!noReplay.readiness.confirmed.pass && !noReplay.readiness.confirmed.measured, 'no replay set: not measurable, a MISS (the replay grades are part of it)')
    const superseded = sc([...labs(), label({ slug: 'a', line: 90, source: 'reviewer', verdict: 'intentional', confirmation: conf('confirmed', 'intentional', 'intentional') })], rl())
    expect(superseded.readiness.confirmed.pass && superseded.confirmation.labels.total === 4, 'an ai label a reviewer label replaces is not counted; the reviewer label is')
    const text = formatSlice('react-ts', [{ engine: 'learned', normal: null, replay: 'r', score: disputed }])
    expect(/^grades confirmed — bar /m.test(text) && /learned +MISS {2}7\/8 confirmed · 1 disputed \(labels 3\/4, replay grades 4\/4\)/.test(text) && /^bar: grades confirmed +MISS$/m.test(text), 'the scorecard prints confirmed/total and the disputed count, and the row in the bar table')
  }

  console.log('4. packets')
  {
    const entries = [{ slug: 'a', url: 'https://example.invalid/a', sha: C('a'), subdir: 'app', slice: 'react-ts' }, { slug: 'o', url: 'https://example.invalid/o', sha: C('b'), subdir: '.', slice: 'other' }]
    const labelsDoc = { labels: [label({ slug: 'a', reason: 'SECRET-REASON' }), label({ slug: 'a', verdict: 'intentional' }), label({ slug: 'a', line: 30, source: 'reviewer', origin: 'hand-check', aiVerdict: 'real_drift' }), label({ slug: 'o', line: 5, origin: '598-new-finding' }), label({ slug: 'o', line: 6 }), label({ slug: 'a', line: 50, source: 'founder' })] }
    const replayDoc = { criteria: { justified: 'j', partly: 'p', false: 'f' }, labels: [rgrade({ commit: C('1'), line: 1, reason: 'SECRET-REASON' }), rgrade({ commit: C('2'), line: 2, grader: 'founder' })] }
    const rset = new Map([['a', { slug: 'a', kind: 'replay', replay: { commits: [{ sha: C('1'), parent: C('0'), status: 'blocked', blocking: [{ rule: 'off-system-near-miss', file: 'x.tsx', line: 1, value: 'p-[13px] → near miss' }] }, { sha: C('2'), parent: C('1'), status: 'blocked', blocking: [{ rule: 'unusual-value', file: 'x.tsx', line: 2, value: 'p-[13px]' }] }] } }]])
    const nset = new Map([['a', { slug: 'a', check: { findings: [{ rule: 'off-grid-spacing', file: 'x.tsx', line: 11, value: 'p-[13px] → use 12px' }] } }]])
    const t = collectTargets({ labelsDoc, replayDoc, entries, replaySets: [rset], normalSets: [nset] })
    expect(t.label.length === 4 && t.label.find((i) => i.line === 10).entries.length === 2, 'the slice labels (the founder one too, filtered at selection) and the 598 label outside the slice; two labels with one key are one item; another label outside the slice is not taken')
    expect(t.label.some((i) => i.slug === 'o' && i.line === 5) && !t.label.some((i) => i.slug === 'o' && i.line === 6), '...the --origin label is taken whatever its repo')
    expect(t.replay.length === 2 && t.replay[0].rules.join() === 'off-system-near-miss', 'every used replay grade (the founder one is filtered at selection)')
    const chosen = selectItems([...t.label, ...t.replay])
    expect(!chosen.some((i) => i.entries.some((l) => l.source === 'founder' || l.grader === 'founder')) && chosen.length === 4, 'founder grades get no item (the founder label at line 50, the founder replay grade)')
    const it10 = t.label.find((i) => i.line === 10)
    expect(it10.id === labelItemId(labelsDoc.labels[0]) && it10.id === labelItemId({ ...labelsDoc.labels[0], verdict: 'false_positive', reason: 'other' }) && it10.flagged?.[0] === '11: p-[13px]', 'the id is the key (no verdict or reason in it); a label with no valueKey gets the flagged value, without dna\'s advice')
    expect(t.replay[0].id === replayItemId({ ...replayDoc.labels[0], value: 'P-[13px]' }), 'a replay id normalises the value as the scorecard does')
    const crit = { label: labelCriteria(), replay: replayCriteria(replayDoc) }
    expect(/^Grading rubric\./.test(crit.label) && /near-miss of a declared value is drift/.test(crit.label) && /- justified: j/.test(crit.replay), 'the criteria are copied from the README rubric and replay-labels.json')
    const blind = chosen.map((i) => blindItem({ ...i, snippet: { from: 1, to: 2, line: 1, text: 'x' } }, crit[i.kind]))
    expect(blind.every((b) => FORBIDDEN_ITEM_KEYS.every((k) => !(k in b))) && !JSON.stringify(blind).includes('SECRET-REASON') && !JSON.stringify(blind).includes('hand-check') && !/"(intentional|real_drift)"/.test(JSON.stringify(blind.map(({ criteria, ...x }) => x))), 'items are blind: no verdict, reason, source, grader or origin, and no trace of them')
    expect(blind.find((b) => b.kind === 'label' && b.line === 10).places === 2 && blind.find((b) => b.kind === 'replay').commit === C('1') && blind.find((b) => b.kind === 'replay').parent === C('0'), 'an item says how many labels it stands for; a replay item names its commit and parent')
    // the audit: confirmed items only, deterministic by seed
    const many = Array.from({ length: 50 }, (_, i) => ({ id: `id${i}`, slug: 'a', entries: [label({ line: i, confirmation: conf('confirmed', 'real_drift', 'real_drift') })] }))
    const pool = [...many, { id: 'dis', slug: 'a', entries: [label({ confirmation: conf('disputed', 'real_drift', 'intentional') })] }, { id: 'un', slug: 'a', entries: [label()] }]
    const s1 = selectItems(pool, { sample: 10, seed: '7' }), s2 = selectItems(pool, { sample: 10, seed: '7' }), s3 = selectItems(pool, { sample: 10, seed: '8' })
    expect(s1.length === 5 && JSON.stringify(s1.map((x) => x.id)) === JSON.stringify(s2.map((x) => x.id)) && JSON.stringify(s1.map((x) => x.id)) !== JSON.stringify(s3.map((x) => x.id)) && !s1.some((x) => ['dis', 'un'].includes(x.id)), `--sample 10 --seed: 10% of the 50 confirmed items (never a disputed or unconfirmed one), the same for the same seed, another for another seed (${s1.map((x) => x.id).join(',')})`)
    expect(selectItems(pool).map((x) => x.id).join() === 'un' && selectItems(pool, { all: true }).length === 52, 'by default only items with an unconfirmed entry; --all every one')
    // batches
    const items = (spec) => spec.flatMap(([slug, n]) => Array.from({ length: n }, (_, i) => ({ id: `${slug}${i}`, slug })))
    const sizes = (spec) => batchItems(items(spec)).map((b) => b.length)
    const big = sizes([['a', 40], ['b', 35], ['c', 90], ['d', 20], ['e', 61], ['f', 5], ['g', 100]])
    expect(big.every((n) => n >= 60 && n <= 80) && big.reduce((x, y) => x + y, 0) === 351, `batches of 60-80 (${big.join(',')})`)
    const cuts = batchItems(items([['a', 40], ['b', 35], ['c', 60], ['d', 70]]))
    expect(cuts.every((b) => new Set(b.map((x) => x.slug)).size <= 2) && cuts.map((b) => b.length).join() === '75,60,70', `cuts move to repo boundaries when they can (${cuts.map((b) => b.map((x) => x.slug)[0] + b.length).join(',')})`)
    expect(sizes([['a', 12]]).join() === '12' && batchItems([]).length === 0, 'fewer than a batch: one batch; none: none')
    // snippets and hunks
    const src = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n')
    const sn = snippetOf(src, { line: 10, path: 'x.tsx' })
    expect(sn.snippet.from === 2 && sn.snippet.to === 18 && /^10> line 10$/m.test(sn.snippet.text) && /^ 9  line 9$/m.test(sn.snippet.text), '±8 lines, the line marked ">"')
    const tok = snippetOf(':root {\n  --a: 1px;\n  --brand: red;\n}', { line: 0, value: '--brand', path: 'g.css' })
    expect(tok.snippet.line === 3 && /declares --brand/.test(tok.note) && snippetOf('x', { line: 0, value: '--nope', path: 'g.css' }).noLine, 'a line-0 token label is shown where its file declares the token, or named as having no line')
    expect(/past the end/.test(snippetOf('a\nb', { line: 9, path: 'x' }).unreadable), 'a line past the end of the file is named unreadable')
    const minified = snippetOf(`${'a'.repeat(5000)}font-size:16px${'b'.repeat(5000)}`, { line: 1, value: 'font-size:16px', path: 'm.css' })
    expect(minified.snippet.text.length < 600 && /font-size:16px/.test(minified.snippet.text), 'a minified line is cut to a window around the value')
    const diff = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n-a\n+b\n c\n@@ -20,3 +20,4 @@ f\n d\n+e\n f\n g\n'
    expect(hunkAround(diff, 21).covers && /^@@ -20/.test(hunkAround(diff, 21).text) && hunkAround(diff, 1).text.startsWith('@@ -1') && hunkAround('', 3) === null, 'the hunk around the line (the covering one), none when there is no diff')
    // #607 review — a hunk longer than 80 lines: the window is centred on the flagged line, not its first 80 lines
    const long = ['@@ -1,0 +1,200 @@', ...Array.from({ length: 200 }, (_, i) => `+row ${i + 1}`)].join('\n')
    const hl = hunkAround(long, 150), hlLines = hl.text.split('\n')
    expect(hl.covers && hlLines[0] === '@@ -1,0 +1,200 @@' && hlLines.includes('+row 150') && hlLines.includes('… (110 lines above)') && hlLines.at(-1) === '… (11 more lines)' && hlLines.length === 82, `a long hunk shows 79 lines around the flagged one, the header and the counts left out (${hlLines[1]} … ${hlLines.at(-2)})`)
    const mixed = ['@@ -1,100 +1,100 @@', ...Array.from({ length: 100 }, (_, i) => (i === 59 ? '-old 60' : ` row ${i + 1}`)), '+new 60'].join('\n')
    expect(hunkAround(mixed, 100).text.split('\n').includes('+new 60'), 'removed lines do not count as new-side lines')
    expect(hunkAround(long, 2).text.split('\n')[1] === '+row 1' && hunkAround(long, 199).text.split('\n').includes('+row 200'), 'near either end the window stops at the hunk edge')
    const short = '@@ -1,2 +1,3 @@\n a\n-b\n+c\n+d'
    expect(hunkAround(short, 2).text === short && hunkAround(short, 2).covers, 'a hunk of 80 lines or fewer is shown whole, as before')
    // the command: --no-fetch names every item it cannot read; the packets are refused inside the repository
    const cache = path.join(TMP, 'cache'), sd = path.join(cache, 'snapshots', 'r1')
    fs.mkdirSync(sd, { recursive: true })
    fs.writeFileSync(path.join(sd, 'a.json'), JSON.stringify(rset.get('a')))
    const lf = path.join(TMP, 'labels.json'), rf = path.join(TMP, 'replay-labels.json'), cf = path.join(TMP, 'corpus.json')
    fs.writeFileSync(lf, JSON.stringify(labelsDoc)); fs.writeFileSync(rf, JSON.stringify(replayDoc)); fs.writeFileSync(cf, JSON.stringify({ repos: entries }))
    const out = path.join(TMP, 'packets')
    const run = (args) => spawnSync(process.execPath, [path.join(CORPUS, 'grade-packets.mjs'), '--labels', lf, '--replay-labels', rf, '--corpus', cf, '--cache', cache, '--no-fetch', ...args], { encoding: 'utf8' })
    const r = run(['--out', out, '--replay-sets', 'r1'])
    const m = r.status === 0 && JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'))
    const lines = m ? fs.readFileSync(path.join(out, 'batch-001.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x)) : []
    expect(m && m.counts.total === 4 && m.unreadable.length === 4 && m.unreadable.every((u) => /--no-fetch/.test(u.why)) && /unreadable: 4/.test(r.stdout), `--no-fetch: every item with no clone is named unreadable (${r.stderr.trim() || r.stdout.split('\n')[0]})`)
    expect(m && m.batches.length === 2 && m.batches[0].kind === 'label' && lines.length === 3 && lines.every((x) => x.unreadable && x.criteria && !('verdict' in x)), 'one batch per kind here, every item carries its criteria and no verdict')
    const inside = run(['--out', path.join(CORPUS, 'packets-test-should-not-exist')])
    fs.rmSync(path.join(CORPUS, 'packets-test-should-not-exist'), { recursive: true, force: true })
    expect(inside.status === 1 && /inside this repository/.test(inside.stderr), 'packets inside the repository are refused')
    expect(run(['--out', out, '--sample', '10']).status === 1, '--sample without --seed is refused')
  }

  console.log('5. merge')
  {
    const labelsDoc = { labels: [label({ slug: 'a', line: 1 }), label({ slug: 'a', line: 2, verdict: 'intentional' }), label({ slug: 'a', line: 3 }), label({ slug: 'a', file: 'f.tsx', line: 4, source: 'founder' }), label({ slug: 'a', line: 5 })] }
    const replayDoc = { schema: 1, criteria: { justified: 'j', partly: 'p', false: 'f' }, labels: [rgrade({ commit: C('1') }), rgrade({ commit: C('2'), verdict: 'false' })] }
    const index = idIndex(labelsDoc, replayDoc)
    const id = (i) => labelItemId(labelsDoc.labels[i]), rid = (i) => replayItemId(replayDoc.labels[i])
    const jl = (rows) => rows.map((x) => JSON.stringify(x)).join('\n') + '\n'
    expect(throws(() => readResults(jl([{ id: 'nope', verdict: 'real_drift', reason: 'r' }]), index, 'A'), /unknown id/), 'an unknown id is refused')
    expect(throws(() => readResults(jl([{ id: id(0), verdict: 'justified', reason: 'r' }]), index, 'A'), /not a label verdict/) && throws(() => readResults(jl([{ id: rid(0), verdict: 'real_drift', reason: 'r' }]), index, 'A'), /not a replay verdict/), 'a verdict of the other kind is refused, both ways')
    expect(throws(() => readResults(jl([{ id: id(0), verdict: 'real_drift', reason: 'r' }, { id: id(0), verdict: 'real_drift', reason: 'r' }]), index, 'A'), /twice/), 'an id twice in one file is refused')
    expect(throws(() => readResults(jl([{ id: id(0), verdict: 'real_drift', reason: 'r', source: 'ai' }]), index, 'A'), /unknown key "source"/) && throws(() => readResults(jl([{ id: id(0), verdict: 'real_drift', reason: '' }]), index, 'A'), /one line/), 'another key, or an empty reason, is refused')
    const A = readResults(jl([{ id: id(0), verdict: 'real_drift', reason: 'a0' }, { id: id(1), verdict: 'real_drift', reason: 'a1' }, { id: id(2), verdict: 'real_drift', reason: 'a2' }, { id: id(3), verdict: 'intentional', reason: 'a3' }, { id: id(4), verdict: 'unclear', reason: 'a4' }, { id: rid(0), verdict: 'justified', reason: 'ra' }, { id: rid(1), verdict: 'partly', reason: 'ra1' }]), index, 'A')
    const B = readResults(jl([{ id: id(0), verdict: 'real_drift', reason: 'b0' }, { id: id(1), verdict: 'real_drift', reason: 'b1' }, { id: id(2), verdict: 'intentional', reason: 'b2 | pipe' }, { id: id(3), verdict: 'intentional', reason: 'b3' }, { id: rid(0), verdict: 'justified', reason: 'rb' }, { id: rid(1), verdict: 'partly', reason: 'rb1' }]), index, 'B')
    const res = mergeGrades({ index, A, B })
    const L = labelsDoc.labels
    expect(L[0].confirmation.status === 'confirmed' && L[0].confirmation.a.reason === 'a0' && L[0].confirmation.b.reason === 'b0' && confirmationState(L[0]) === 'confirmed', 'A and B agree on the verdict: confirmed, both reasons kept')
    expect(L[1].verdict === 'intentional' && L[1].confirmation.status === 'disputed' && L[1].confirmation.agreed === 'real_drift', 'A and B agree on ANOTHER verdict: the verdict is not flipped; disputed, with agreed')
    expect(L[2].confirmation.status === 'disputed' && !L[2].confirmation.agreed, 'A and B differ: disputed')
    expect(!L[3].confirmation && L[4].confirmation === undefined && res.rows.find((r) => r.id === id(4)).outcome === 'half', 'a founder label is never touched; an id only A graded is left alone')
    expect(replayDoc.labels[0].confirmation.status === 'confirmed' && replayDoc.labels[1].verdict === 'false' && replayDoc.labels[1].confirmation.agreed === 'partly', 'replay grades the same way')
    const report = formatReport(res)
    expect(/\| label \| 4 \| 3 \| 75\.0% \| 1 \|/.test(report) && /\| replay \| 2 \| 2 \| 100\.0% \| 0 \|/.test(report) && /\| all \| 6 \| 5 \| 83\.3% \| 1 \|/.test(report), `agreement per kind and overall (founder items count as graded; ${report.split('\n').filter((l) => /^\| (label|replay|all) /.test(l)).join(' ; ')})`)
    expect(/## For the founder: A and B disagree \(1\)/.test(report) && /\| a x\.tsx:3 \| off-grid-spacing \| real_drift \| real_drift \| a2 \| intentional \| b2 \\\| pipe \| {2}\|$/m.test(report), 'the founder table: file:line, current verdict, both verdicts and reasons, a blank recommendation (pipes escaped)')
    expect(/## For the founder: A and B agree on another verdict than the current one \(2\)/.test(report), 'agreement on another verdict is listed for a decision, not applied')
    // --adopt: the deliberate change
    const res2 = mergeGrades({ index, A, B, adopt: new Set([id(1)]) })
    expect(L[1].verdict === 'real_drift' && L[1].confirmation.status === 'confirmed' && L[1].confirmation.adoptedFrom === 'intentional' && /^Adopted \(#605/.test(L[1].reason) && res2.rows.find((r) => r.id === id(1)).outcomes[0] === 'adopted', '--adopt changes the verdict to the agreed one, keeps the old in adoptedFrom, and confirms')
    expect(throws(() => mergeGrades({ index, A, B, adopt: new Set([id(2)]) }), /must both grade it, with one verdict/), '--adopt of a disagreement is refused')
    mergeGrades({ index, A, B })
    expect(L[1].confirmation.status === 'confirmed' && L[1].confirmation.adoptedFrom === 'intentional', 'a later merge keeps an adopted verdict confirmed')
    // the audit
    const Cr = readResults(jl([{ id: id(0), verdict: 'false_positive', reason: 'c0' }, { id: rid(0), verdict: 'justified', reason: 'rc' }]), index, 'C')
    expect(throws(() => mergeGrades({ index, A, B, C: Cr }), /--seed/), 'the audit needs its seed')
    expect(throws(() => mergeGrades({ index, A, B, C: readResults(jl([{ id: id(2), verdict: 'real_drift', reason: 'c' }]), index, 'C'), seed: '7' }), /not confirmed/), 'an audit of an entry that is not confirmed is refused')
    const res3 = mergeGrades({ index, A, B, C: Cr, seed: '605' })
    expect(L[0].confirmation.audit.verdict === 'false_positive' && L[0].confirmation.audit.seed === '605' && confirmationState(L[0]) === 'confirmed', 'the audit grade is stored with its seed and does not change the status')
    expect(/2 confirmed item\(s\) audited; C disagrees on 1: disagreement rate 50\.0%/.test(formatReport(res3, { seed: '605' })), 'the audit disagreement rate is reported')
    mergeGrades({ index, A, B })
    expect(L[0].confirmation.audit?.seed === '605', 'a later merge keeps the audit')
    expect(validateLabels(L) && validateReplayLabels(replayDoc).length === 2, 'what the merge writes validates')
    // #605 review — an ai label and the reviewer label that replaces it share one key (one id). The
    // packets and the audit sample see only the reviewer label (the one scored); the merge must too:
    // A and B agree with the reviewer, so it is confirmed, the replaced ai label is left alone, the id
    // is not put to the founder, and the audit drawn from it is accepted.
    {
      const corpusEntries = [{ slug: 'a', url: 'https://example.invalid/a', sha: C('a'), subdir: '.', slice: 'react-ts' }]
      const sup = { labels: [label({ slug: 'a', line: 102, verdict: 'unclear' }), label({ slug: 'a', line: 102, verdict: 'intentional', source: 'reviewer', origin: 'hand-check' }), label({ slug: 'a', line: 7, verdict: 'unclear' }), label({ slug: 'a', line: 8, verdict: 'unclear', source: 'reviewer', origin: 'hand-check' })] }
      const sr = { schema: 1, criteria: replayDoc.criteria, labels: [] }
      const six = idIndex(sup, sr)
      const [ai, rev, ai7, rev8] = sup.labels
      const sid = labelItemId(rev), id7 = labelItemId(ai7)
      expect(six.get(sid).entries.length === 1 && six.get(sid).entries[0] === rev && six.get(sid).superseded[0] === ai && six.get(id7).entries.length === 0 && six.get(id7).superseded[0] === ai7, 'the index: an id stands for the labels the scorecard uses; a replaced ai label (same key, or a nearby line) is superseded')
      const tgt = collectTargets({ labelsDoc: sup, replayDoc: sr, entries: corpusEntries })
      expect(tgt.label.find((i) => i.id === sid).entries.length === 1 && !tgt.label.some((i) => i.id === id7), '...the same entries the packets give that id')
      const one = (v, r) => readResults(jl([{ id: sid, verdict: v, reason: r }, { id: id7, verdict: 'real_drift', reason: r }]), six, 'X')
      const sres = mergeGrades({ index: six, A: one('intentional', 'a'), B: one('intentional', 'b') })
      expect(confirmationState(rev) === 'confirmed' && ai.confirmation === undefined && ai.verdict === 'unclear' && ai7.confirmation === undefined && rev8.confirmation === undefined, 'the merge confirms the reviewer label and never touches the replaced ai labels')
      const srep = formatReport(sres)
      expect(sres.rows.find((r) => r.id === sid).outcomes.join() === 'confirmed' && sres.rows.find((r) => r.id === id7).outcome === 'superseded' && /## For the founder: A and B agree on another verdict than the current one \(0\)/.test(srep) && /every label of their key is replaced by a higher-source label \(never scored\): 1\./.test(srep), 'not put to the founder; an id that stands only for replaced labels is counted as superseded')
      const drawn = selectItems(collectTargets({ labelsDoc: sup, replayDoc: sr, entries: corpusEntries }).label, { sample: 100, seed: '605' })
      expect(drawn.map((i) => i.id).join() === sid, 'the audit sampler draws it as confirmed')
      const ares = mergeGrades({ index: six, A: one('intentional', 'a'), B: one('intentional', 'b'), C: readResults(jl([{ id: sid, verdict: 'false_positive', reason: 'c' }]), six, 'C'), seed: '605' })
      expect(ares.audit.length === 1 && !ares.audit[0].agrees && rev.confirmation.audit.seed === '605' && ai.confirmation === undefined, '...and the merge accepts that audit, measured against the scored verdict')
      expect(throws(() => mergeGrades({ index: six, A: one('intentional', 'a'), B: one('intentional', 'b'), C: readResults(jl([{ id: id7, verdict: 'real_drift', reason: 'c' }]), six, 'C'), seed: '605' }), /stands for no label the scorecard uses/), 'an audit of an id with only replaced labels is refused')
    }
    // #621 — --settle: the founder's verdicts, any of the kind, on disputed (or agreed-other) ids
    {
      const sd = { labels: [label({ slug: 's', line: 1, verdict: 'intentional' }), label({ slug: 's', line: 2, verdict: 'real_drift' }), label({ slug: 's', line: 3, verdict: 'intentional' }), label({ slug: 's', line: 4 }), label({ slug: 's', file: 'f.tsx', line: 5, verdict: 'unclear', source: 'founder' }), label({ slug: 's', line: 6 }), label({ slug: 's', line: 70, verdict: 'unclear' }), label({ slug: 's', line: 71, verdict: 'unclear', source: 'reviewer', origin: 'hand-check' })] }
      const sr = { schema: 1, criteria: replayDoc.criteria, labels: [rgrade({ commit: C('3'), verdict: 'partly' })] }
      const six = idIndex(sd, sr)
      const sid = (i) => labelItemId(sd.labels[i]), srid = replayItemId(sr.labels[0])
      const SA = readResults(jl([{ id: sid(0), verdict: 'real_drift', reason: 'a0' }, { id: sid(1), verdict: 'intentional', reason: 'a1' }, { id: sid(2), verdict: 'false_positive', reason: 'a2' }, { id: sid(3), verdict: 'real_drift', reason: 'a3' }, { id: sid(4), verdict: 'unclear', reason: 'a4' }, { id: sid(5), verdict: 'real_drift', reason: 'a5' }, { id: sid(6), verdict: 'real_drift', reason: 'a6' }, { id: srid, verdict: 'false', reason: 'ra' }]), six, 'A')
      const SB = readResults(jl([{ id: sid(0), verdict: 'real_drift', reason: 'b0' }, { id: sid(1), verdict: 'false_positive', reason: 'b1' }, { id: sid(2), verdict: 'real_drift', reason: 'b2' }, { id: sid(3), verdict: 'real_drift', reason: 'b3' }, { id: sid(4), verdict: 'unclear', reason: 'b4' }, { id: sid(6), verdict: 'real_drift', reason: 'b6' }, { id: srid, verdict: 'false', reason: 'rb' }]), six, 'B')
      const note = 'founder accepted Lead rec 2026-11-14 (#621)'
      const st = (rows) => readSettlements(jl(rows), six, 'S')
      expect(six.get(sid(6)).entries.length === 0, '(setup: the line-70 ai label is replaced by the line-71 reviewer one, so its id is superseded)')
      expect(throws(() => st([{ id: 'nope', verdict: 'unclear', note }]), /unknown id/), '--settle: an unknown id is refused')
      expect(throws(() => st([{ id: sid(0), verdict: 'false', note }]), /not a label verdict/) && throws(() => st([{ id: srid, verdict: 'unclear', note }]), /not a replay verdict/), '...a verdict of the other kind, both ways')
      expect(throws(() => st([{ id: sid(0), verdict: 'unclear', note }, { id: sid(0), verdict: 'unclear', note }]), /settled twice/) && throws(() => st([{ id: sid(0), verdict: 'unclear', note, reason: 'r' }]), /unknown key "reason"/), '...an id twice, another key')
      expect(throws(() => st([{ id: sid(0), verdict: 'unclear' }]), /note must be/) && throws(() => st([{ id: sid(0), verdict: 'unclear', note: 'two\nlines' }]), /note must be/), '...no note, or a two-line one')
      expect(throws(() => mergeGrades({ index: six, A: SA, B: SB, settle: st([{ id: sid(5), verdict: 'real_drift', note }]) }), /A and B must both grade it/), '...an id only A graded')
      expect(throws(() => mergeGrades({ index: six, A: SA, B: SB, settle: st([{ id: sid(6), verdict: 'real_drift', note }]) }), /superseded/), '...a superseded id (every label of its key replaced by a higher-source one)')
      expect(throws(() => mergeGrades({ index: six, A: SA, B: SB, adopt: new Set([sid(0)]), settle: st([{ id: sid(0), verdict: 'real_drift', note }]) }), /also passed to --adopt/), '...an id also passed to --adopt')
      const untouched = JSON.stringify([sd, sr])
      expect(throws(() => mergeGrades({ index: six, A: SA, B: SB, settle: st([{ id: sid(0), verdict: 'real_drift', note }, { id: sid(4), verdict: 'real_drift', note }]) }), /already the founder's/) && JSON.stringify([sd, sr]) === untouched, '...an entry the founder holds with another verdict; a refused settlement changes nothing')
      const settle = st([{ id: sid(0), verdict: 'real_drift', note }, { id: sid(1), verdict: 'unclear', note }, { id: sid(2), verdict: 'false_positive', note }, { id: sid(3), verdict: 'real_drift', note }, { id: sid(4), verdict: 'unclear', note }, { id: srid, verdict: 'false', note }])
      const sres = mergeGrades({ index: six, A: SA, B: SB, settle })
      const [l0, l1, l2, l3, l4] = sd.labels, r0 = sr.labels[0]
      expect(l0.verdict === 'real_drift' && l0.confirmation.status === 'founder' && l0.confirmation.adoptedFrom === 'intentional' && l0.confirmation.note === note && l0.confirmation.a.reason === 'a0' && l0.confirmation.b.reason === 'b0' && l0.reason === 'Settled by the founder: a0' && confirmationState(l0) === 'founder', 'agreed-other: the A=B verdict is set, founder-settled, A and B kept, the old verdict in adoptedFrom, the note stored')
      expect(l1.verdict === 'unclear' && l1.confirmation.adoptedFrom === 'real_drift' && /A \(intentional\), B \(false_positive\) and the earlier grade \(real_drift\) all differ/.test(l1.reason), 'a verdict neither grader gave (all three differ): set, and the reason says so')
      expect(l2.verdict === 'false_positive' && l2.confirmation.adoptedFrom === 'intentional' && l2.reason === 'Settled by the founder: a2', 'a disagreement settled on A\'s verdict: the reason is that grader\'s')
      expect(l3.verdict === 'real_drift' && l3.confirmation.status === 'founder' && !('adoptedFrom' in l3.confirmation) && l3.reason === 'r', 'a settlement on the current verdict: founder-settled, no adoptedFrom, the reason kept')
      expect(l4.confirmation === undefined && l4.source === 'founder' && l4.verdict === 'unclear', 'a founder label settled with its own verdict is left alone')
      expect(r0.verdict === 'false' && r0.confirmation.status === 'founder' && r0.confirmation.adoptedFrom === 'partly' && r0.reason === 'Settled by the founder: ra', 'a replay grade the same way')
      expect(sres.rows.find((r) => r.id === sid(0)).outcomes.join() === 'settled' && sres.rows.find((r) => r.id === sid(4)).outcomes.join() === 'founder', 'outcomes: settled; founder for the one it already held')
      expect(validateLabels(sd.labels) && validateReplayLabels(sr).length === 1, 'what --settle writes validates')
      const srep = formatReport(sres)
      expect(/## Settled by the founder \(5\)/.test(srep) && /4 verdict\(s\) changed/.test(srep) && /## For the founder: A and B disagree \(0\)/.test(srep) && /## For the founder: A and B agree on another verdict than the current one \(0\)/.test(srep) && /settled = set by the founder/.test(srep), `the report lists the settled ids, and no settled id stays in the founder tables`)
      const once = JSON.stringify([sd, sr])
      mergeGrades({ index: six, A: SA, B: SB, settle })
      const plain = formatReport(mergeGrades({ index: six, A: SA, B: SB }))
      expect(JSON.stringify([sd, sr]) === once, 'settling again, or a later merge without --settle, changes nothing')
      expect(!/Settled by the founder|settled =/.test(plain), 'without --settle the report has no settled section')
      // #631 — the practice set: the earlier grade is A's own, so a no-majority verdict is not "all differ"
      const pd = { labels: [label({ slug: 'p', line: 1, verdict: 'intentional' })] }, pr = { schema: 1, criteria: replayDoc.criteria, labels: [] }
      const pix = idIndex(pd, pr), pid = labelItemId(pd.labels[0])
      mergeGrades({ index: pix, A: readResults(jl([{ id: pid, verdict: 'intentional', reason: 'pa' }]), pix, 'A'), B: readResults(jl([{ id: pid, verdict: 'false_positive', reason: 'pb' }]), pix, 'B'), settle: readSettlements(jl([{ id: pid, verdict: 'unclear', note }]), pix, 'S') })
      expect(pd.labels[0].verdict === 'unclear' && pd.labels[0].confirmation.adoptedFrom === 'intentional' && /neither A \(intentional\) nor B \(false_positive\) gave it; no majority/.test(pd.labels[0].reason) && !/all differ/.test(pd.labels[0].reason), '#631: a no-majority verdict when the earlier grade is A\'s says so, not "all differ"')
    }
    // written back in each file's own format: the committed files round-trip byte for byte
    for (const [f, ser] of [['labels.json', serialiseLabels], ['replay-labels.json', serialiseReplayLabels]]) {
      const text = fs.readFileSync(path.join(CORPUS, f), 'utf8')
      expect(ser(JSON.parse(text)) === text, `${f} is written back byte-identical when nothing changed`)
    }
    // the command, end to end, on copies
    const lf = path.join(TMP, 'm-labels.json'), rf = path.join(TMP, 'm-replay.json'), af = path.join(TMP, 'A.jsonl'), bf = path.join(TMP, 'B.jsonl'), rep = path.join(TMP, 'report.md')
    const fresh = { labels: [label({ slug: 'a', line: 1 })] }, freshR = { schema: 1, criteria: replayDoc.criteria, labels: [rgrade({ commit: C('1') })] }
    fs.writeFileSync(lf, serialiseLabels(fresh)); fs.writeFileSync(rf, serialiseReplayLabels(freshR))
    fs.writeFileSync(af, jl([{ id: labelItemId(fresh.labels[0]), verdict: 'real_drift', reason: 'a' }, { id: replayItemId(freshR.labels[0]), verdict: 'justified', reason: 'a' }]))
    fs.writeFileSync(bf, jl([{ id: labelItemId(fresh.labels[0]), verdict: 'real_drift', reason: 'b' }, { id: replayItemId(freshR.labels[0]), verdict: 'justified', reason: 'b' }]))
    const merge = (args) => spawnSync(process.execPath, [path.join(CORPUS, 'grade-merge.mjs'), '--labels', lf, '--replay-labels', rf, '--a', af, '--b', bf, ...args], { encoding: 'utf8' })
    const dry = merge(['--dry-run'])
    expect(dry.status === 0 && /dry run: nothing written/.test(dry.stdout) && !JSON.parse(fs.readFileSync(lf, 'utf8')).labels[0].confirmation, '--dry-run reports and writes nothing')
    const wet = merge(['--report', rep])
    expect(wet.status === 0 && JSON.parse(fs.readFileSync(lf, 'utf8')).labels[0].confirmation.status === 'confirmed' && JSON.parse(fs.readFileSync(rf, 'utf8')).labels[0].confirmation.status === 'confirmed' && /# #605 confirmed grading/.test(fs.readFileSync(rep, 'utf8')), `the merge writes both files and the report (${wet.stderr.trim()})`)
    // --settle end to end (#621): a bad settlement writes nothing; a good one makes the entry the founder's
    const sf = path.join(TMP, 'S.jsonl'), lid = labelItemId(fresh.labels[0])
    fs.writeFileSync(sf, jl([{ id: lid, verdict: 'intentional', note: 'n' }, { id: 'ffffffffffffffffffff', verdict: 'unclear', note: 'n' }]))
    const pre = fs.readFileSync(lf, 'utf8'), badS = merge(['--settle', sf])
    expect(badS.status === 1 && /unknown id/.test(badS.stderr) && fs.readFileSync(lf, 'utf8') === pre, '--settle with an unknown id stops the merge with nothing written')
    fs.writeFileSync(sf, jl([{ id: lid, verdict: 'intentional', note: 'founder, test' }]))
    const okS = merge(['--settle', sf]), sl = JSON.parse(fs.readFileSync(lf, 'utf8')).labels[0]
    expect(okS.status === 0 && sl.verdict === 'intentional' && sl.confirmation.status === 'founder' && sl.confirmation.adoptedFrom === 'real_drift' && sl.confirmation.note === 'founder, test' && /## Settled by the founder \(1\)/.test(okS.stdout), `--settle writes the founder's verdict (${okS.stderr.trim()})`)
    fs.writeFileSync(bf, jl([{ id: 'ffffffffffffffffffff', verdict: 'real_drift', reason: 'b' }]))
    const before = fs.readFileSync(lf, 'utf8'), bad = merge([])
    expect(bad.status === 1 && /unknown id/.test(bad.stderr) && fs.readFileSync(lf, 'utf8') === before, 'an unknown id stops the merge with nothing written')
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true })
}

console.log(failures ? `\n✗ grade-confirmation: ${failures} failure(s)\n` : '\n✓ grade-confirmation: all checks passed\n')
process.exit(failures ? 1 : 0)
