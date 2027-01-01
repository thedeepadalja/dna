#!/usr/bin/env node
/**
 * Issue #496 — the corpus scorecard (test/corpus/score.mjs, `run.mjs --score`).
 * Synthetic snapshots only: nothing here uses the network or runs dna on a repo.
 *
 *   1. matching: ±3 lines, same file and rule, one finding per label, valueKey
 *   2. founder labels override AI labels (nearest, once each, added when about nothing)
 *   3. a label that cannot be matched is listed as unmatched, with its cause
 *   4. canary classification (caught / named-unread / silent), and the canary fixtures
 *   5. the committed data: its counts, and the test's precision and false-block arithmetic
 *   6. reviewer labels (founder > reviewer > ai), ungraded labels, unplaceable labels, value skips
 *   7. `run.mjs --score` writes score.json, and --compare ignores it
 *   8. the React/TS slice (#585): corpus.json's `slice` and `cssInJs`, the slice gates, `--score … --slice`
 *   9. ghost-tokens labels doctor names (#590)
 *  10. #606 — `--compare` reports a change in the check document's capability fields
 *      (`typescript` and the others), with the same findings on both sides
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { matchLabels, resolveLabels, validateLabels, scoreSnapshots, formatScore, classifyCanary, replayScore, normaliseValueKey, LINE_TOLERANCE, VERDICTS, SLICES, SLICE_GATES, SLICE_READINESS, sliceHonesty, scoreSlice, formatSlice, unreadStylingOf, doctorCovers } from './corpus/score.mjs'
import { validateEntry, loadCorpus, DEFAULT_CORPUS, unusedTokensOf, compareLabels, diffSnapshots, CAPABILITY_FIELDS } from './corpus/run.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CORPUS = path.join(HERE, 'corpus')
const RUNNER = path.join(CORPUS, 'run.mjs')
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))
let failures = 0
const expect = (ok, msg) => { if (ok) console.log(`  ok   ${msg}`); else { failures++; console.log(`  FAIL ${msg}`) } }
const near = (x, want, tol) => typeof x === 'number' && Math.abs(x - want) <= tol

const label = (o) => ({ slug: 'r', file: 'a.css', line: 10, rule: 'off-grid-spacing', valueKey: null, verdict: 'real_drift', reason: 'x', source: 'ai', ...o })
const finding = (o) => ({ rule: 'off-grid-spacing', file: 'a.css', line: 10, value: 'padding: 13px', ...o })
const snap = (slug, findings, o = {}) => ({ slug, category: 'cat', status: 'ok', check: { findings, stepResults: [{ id: 'lint', examined: 3, skipped: [], unread: [] }] }, ...o })
const score = (labels, findings, extra = {}) => scoreSnapshots({ labels, snapshots: new Map([['r', snap('r', findings)]]), ...extra })

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-corpus-score-')))
try {
  console.log('1. matching')
  {
    expect(LINE_TOLERANCE === 3, 'the tolerance is 3 lines')
    const at = (line) => matchLabels([label({ line: 10 })], [finding({ line })])[0]
    expect(at(10) === 0 && at(13) === 0 && at(7) === 0, 'a finding 0, +3 and -3 lines away matches')
    expect(at(14) === -1 && at(6) === -1, 'a finding 4 lines away does not')
    expect(matchLabels([label()], [finding({ file: 'b.css' })])[0] === -1, 'another file does not match')
    expect(matchLabels([label()], [finding({ rule: 'arbitrary-values' })])[0] === -1, 'another rule does not match')
    expect(matchLabels([label(), label()], [finding()]).filter((j) => j >= 0).length === 1, 'one finding matches one label only')
    // review of #540 — a label of an old value rule matches the learned verdict's finding on its value
    const learnedF = (rule, value) => finding({ rule, value })
    expect(matchLabels([label({ valueKey: 'padding: 13px' })], [learnedF('unusual-value', 'padding: 13px → unusual value; to keep it: dna allow spacing 13')])[0] === 0 && matchLabels([label({ valueKey: 'padding: 13px' })], [learnedF('off-system-near-miss', 'padding: 13px → off-system near-miss')])[0] === 0, 'a label of an old value rule matches a verdict finding (unusual-value, off-system-near-miss) on the same value')
    expect(matchLabels([label({ valueKey: 'padding: 13px' })], [learnedF('unusual-value', 'padding: 13px → x'), finding({ value: 'padding: 13px → use 12px' })])[0] === 1, '...its own rule first')
    expect(matchLabels([label()], [{ ...learnedF('unusual-value', '#123 → unusual value'), kind: 'color' }])[0] === -1 && matchLabels([label()], [{ ...learnedF('unusual-value', 'padding: 13px → unusual value'), kind: 'spacing' }])[0] === 0, '...only a finding about a value of the kind the old rule judged (a colour is no off-grid-spacing)')
    expect(matchLabels([label({ rule: 'ghost-tokens', valueKey: '--a' })], [learnedF('unusual-value', '--a')])[0] === -1 && matchLabels([label({ rule: 'prefer-semantic' })], [learnedF('unusual-value', 'padding: 13px')])[0] === -1, '...a label of any other rule never does')
    expect(matchLabels([label({ rule: 'prefer-token-class' })], [{ ...learnedF('off-system-near-miss', 'text-[13px] → off-system near-miss'), kind: 'fontSize' }])[0] === 0, '...prefer-token-class (a value only observed, legal on the old engine) matches the verdict on the same value')
    expect(matchLabels([label(), label()], [finding(), finding()]).every((j) => j >= 0), 'two findings on one line match two labels on it')
    expect(matchLabels([label({ line: 10 }), label({ line: 12 })], [finding({ line: 12 }), finding({ line: 10 })]).join() === '1,0', 'the nearest line is taken first')
    expect(matchLabels([label({ valueKey: 'padding: 13px' })], [finding({ value: 'padding: 13px → use 12px' })])[0] === 0, 'a valueKey matches the value before the advice')
    expect(matchLabels([label({ valueKey: 'padding: 13px' })], [finding({ value: 'padding: 15px' })])[0] === -1, 'a different value does not match a valueKey')
    const ghost = label({ rule: 'ghost-tokens', file: 'g.css', line: 0, valueKey: '--c-brand' })
    expect(matchLabels([ghost], [{ rule: 'ghost-tokens', file: null, line: null, value: '--c-brand' }])[0] === 0, 'a valueKey label matches a finding with no file or line')
    expect(matchLabels([ghost], [{ rule: 'ghost-tokens', file: null, line: null, value: '--c-ink' }])[0] === -1, '… and not another token')
    expect(normaliseValueKey('--c-brand (unused)', 'ghost-tokens') === '--c-brand' && normaliseValueKey('Padding:  13px → x') === 'padding: 13px', 'normaliseValueKey')
    const a = matchLabels([label(), label({ line: 11 })], [finding({ line: 11 }), finding({ line: 10 })]), b = matchLabels([label(), label({ line: 11 })], [finding({ line: 11 }), finding({ line: 10 })])
    expect(a.join() === b.join(), 'the same input gives the same match')
  }

  console.log('2. founder labels override AI labels')
  {
    const ai = label({ verdict: 'false_positive' }), founder = label({ verdict: 'real_drift', source: 'founder', line: 12 })
    const r = resolveLabels([ai, founder])
    expect(r.labels.length === 1 && r.labels[0].verdict === 'real_drift' && r.labels[0].source === 'founder' && r.replaced.length === 1, 'a founder label within 3 lines replaces the AI label')
    const r2 = resolveLabels([founder, ai])
    expect(r2.labels.length === 1 && r2.labels[0].source === 'founder', 'the order in the file does not matter')
    const far = resolveLabels([ai, label({ verdict: 'intentional', source: 'founder', line: 40 })])
    expect(far.labels.length === 2 && far.added.length === 1 && far.replaced.length === 0, 'a founder label about no AI label is added')
    const two = resolveLabels([label({ line: 10 }), label({ line: 11 }), label({ verdict: 'unclear', source: 'founder', line: 11 })])
    expect(two.labels.length === 2 && two.labels.filter((l) => l.verdict === 'unclear').length === 1 && two.labels[1].source === 'founder', 'it replaces the nearest AI label, one only')
    const keyed = resolveLabels([label({ line: 10 }), label({ line: 13, valueKey: 'b' }), label({ verdict: 'intentional', source: 'founder', line: 10, valueKey: 'b' })])
    expect(keyed.labels[1].source === 'founder' && keyed.labels[0].source === 'ai', 'an equal valueKey is preferred over a nearer label with none')
    const other = resolveLabels([label({ slug: 's2' }), label({ rule: 'x' }), label({ file: 'z' }), label({ source: 'founder', verdict: 'intentional' })])
    expect(other.labels.length === 4 && other.added.length === 1, 'another repo, rule or file is never replaced')
    // #524: two reviewer labels with a null valueKey (the saas-starter ghost-tokens pair) pair with the
    // AI labels the same way whatever order the file lists them in
    {
      const g = (o) => label({ rule: 'ghost-tokens', file: '', line: 0, ...o })
      const ais = [g({ verdict: 'real_drift', reason: 'ai-a' }), g({ verdict: 'false_positive', reason: 'ai-b' })]
      const revs = [g({ source: 'reviewer', verdict: 'intentional', reason: 'rev-1' }), g({ source: 'reviewer', verdict: 'unclear', reason: 'rev-2' })]
      const pairing = (all) => resolveLabels(all).replaced.map((x) => `${x.by.reason}>${x.replaces.reason}`).sort().join(' ')
      const want = pairing([...ais, ...revs])
      const orders = [[...ais, ...revs], [...ais, ...revs.slice().reverse()], [...ais.slice().reverse(), ...revs], [...ais.slice().reverse(), ...revs.slice().reverse()], [...revs, ...ais], [revs[1], ais[1], revs[0], ais[0]]]
      expect(want === 'rev-1>ai-b rev-2>ai-a' && orders.every((o) => pairing(o) === want), `null-valueKey reviewer labels pair the same in every file order (got ${want})`)
      const withAi = revs.map((r, k) => ({ ...r, aiVerdict: k === 0 ? 'real_drift' : 'false_positive' }))
      expect([[...ais, ...withAi], [...withAi.slice().reverse(), ...ais.slice().reverse()]].every((o) => pairing(o) === 'rev-1>ai-a rev-2>ai-b'), 'the aiVerdict a reviewer label records picks the AI label it replaces, in either file order')
    }
    // the verdict used by the score is the founder's
    const s = score([ai, founder], [finding()])
    expect(s.total.byVerdict.real_drift.matched === 1 && s.total.byVerdict.false_positive.total === 0 && s.labels.founderReplaced === 1, 'the score counts the founder verdict')
    let threw = false
    try { resolveLabels([label({ verdict: 'maybe' })]) } catch { threw = true }
    expect(threw, 'an unknown verdict is an error, not a dropped label')
  }

  console.log('3. unmatched labels are reported')
  {
    const labels = [label({ line: 10 }), label({ line: 50, verdict: 'false_positive' }), label({ slug: 'gone', verdict: 'real_drift' }), label({ slug: 'bad' }), label({ rule: 'ghost-tokens', line: 0 })]
    const s = scoreSnapshots({ labels, snapshots: new Map([['r', snap('r', [finding({ line: 11 })])], ['bad', snap('bad', [], { status: 'install-failed', check: null })]]) })
    const by = (c) => s.unmatched.filter((u) => u.cause === c).length
    expect(s.labels.total === 5 && s.unmatched.length === 4, `every label that is not matched is listed (${s.unmatched.length} of 5; one matched)`)
    expect(by('not-reported') === 1 && by('repo-not-run') === 1 && by('repo-install-failed') === 1 && by('unlocatable') === 1, 'with the cause of each')
    const gh = scoreSnapshots({ labels: [label({ rule: 'ghost-tokens', line: 7 }), label({ rule: 'ghost-tokens', line: 7, valueKey: '--a' })], snapshots: new Map([['r', snap('r', [{ rule: 'ghost-tokens', file: null, line: null, value: '--a' }])]]) })
    expect(gh.unmatched.length === 1 && gh.unmatched[0].cause === 'unlocatable' && gh.total.labels === 1 && gh.total.matched === 1, 'a ghost-tokens label with a line and no valueKey is unlocatable, not not-reported')
    const sc = scoreSnapshots({ labels: [label()], snapshots: new Map([['r', snap('r', [])]]), conflicts: 4 })
    expect(sc.labelConflicts === 4 && /4 label conflicts settled by reviewer labels/.test(formatScore(sc)), 'the scorecard prints the label conflicts as settled by reviewer labels')
    expect(s.total.byVerdict.false_positive.total === 1 && s.total.falsePositivesRemoved === 1 && s.total.recallRealDrift === 1, 'only labels of scored repos are in the ratios')
    expect(s.repos.scored === 1 && s.repos.unscored.gone === 'repo-not-run' && s.repos.unscored.bad === 'repo-install-failed', 'the repos not scored are named')
    const t = s.total
    const full = score([label({ verdict: 'real_drift', line: 1 }), label({ verdict: 'intentional', line: 20 }), label({ verdict: 'false_positive', line: 30 }), label({ verdict: 'false_positive', line: 40 }), label({ verdict: 'unclear', line: 50 })], [finding({ line: 1 }), finding({ line: 20 }), finding({ line: 30 }), finding({ line: 99 })])
    expect(near(full.total.precisionStrict, 1 / 3, 1e-9) && near(full.total.precisionLenient, 2 / 3, 1e-9) && full.total.falsePositivesRemoved === 0.5 && full.total.unlabelled === 1, 'strict, lenient, fp removed and unlabelled findings on a small case')
    expect(t.recallRealDrift === 1, 'recall')
  }

  console.log('4. canaries')
  {
    const c = { slug: 'c', construct: 'x', file: 'lib/a.tsx', value: '#ff00aa', expect: 'caught' }
    const cs = (findings, skipped = [], o = {}) => ({ slug: 'c', status: 'ok', check: { findings, stepResults: [{ id: 'lint', examined: 1, skipped, unread: [] }] }, ...o })
    expect(classifyCanary(c, cs([{ file: 'lib/a.tsx', line: 1, value: 'color: #FF00AA' }])).result === 'caught', 'caught: a finding in the file holds the value')
    expect(classifyCanary(c, cs([{ file: 'lib/b.tsx', line: 1, value: 'color: #ff00aa' }])).result === 'silent', 'a finding in another file does not count')
    expect(classifyCanary(c, cs([], [{ file: 'lib/a.tsx', reason: 'no-resolver' }])).result === 'named-unread', 'named-unread: the file is in lint\'s skipped list')
    expect(classifyCanary(c, cs([])).result === 'silent', 'silent: neither')
    expect(classifyCanary(c, undefined).result === 'not-run' && classifyCanary(c, cs([], [], { status: 'timeout' })).result === 'not-run', 'no snapshot or a failed run: not-run')
    const rows = [c, { ...c, slug: 'd', expect: 'named-unread' }, { ...c, slug: 'e', expect: 'named-unread' }, { ...c, slug: 'f' }]
    const snaps = new Map([['c', cs([{ file: 'lib/a.tsx', line: 1, value: '#ff00aa' }])], ['d', { ...cs([], [{ file: 'lib/a.tsx' }]), slug: 'd' }], ['e', { ...cs([]), slug: 'e' }]])
    const s = scoreSnapshots({ labels: [], snapshots: new Map(), canaries: rows, canarySnapshots: snaps })
    expect(s.canaries.caught === 1 && s.canaries.namedUnread === 1 && s.canaries.silent === 1 && s.canaries.notRun === 1 && s.canaries.meetExpectation === 2, 'the canary totals')
    expect(s.silentPasses.canaries === 1 && s.silentPasses.total === 1, 'a silent canary is a silent pass')
    // the fixtures
    const doc = readJson(path.join(CORPUS, 'canaries', 'canaries.json'))
    const list = readJson(path.join(CORPUS, 'canaries', 'corpus.json')).repos
    expect(doc.canaries.length === 16 && list.length === 16 && doc.canaries.every((x) => list.some((r) => r.slug === x.slug && r.category === 'canary')), '16 canaries, each in the corpus list')
    const constructs = ['css-decl', 'class', 'arbitrary-class', 'style-object', 'template-literal', 'styled-components', 'jsx-colour-prop', 'mui-sx', 'chakra-prop', 'vue-template', 'vue-style', 'svelte', 'astro', 'liquid', 'erb', 'html']
    expect(constructs.every((k) => doc.canaries.some((x) => x.construct === k)), 'every construct the issue names is planted')
    expect(doc.canaries.every((x) => ['caught', 'named-unread'].includes(x.expect)), 'each expects caught or named-unread')
    const planted = doc.canaries.every((x) => { try { return fs.readFileSync(path.join(CORPUS, 'canaries', x.slug, x.file), 'utf8').includes(x.value) } catch { return false } })
    expect(planted, 'each planted value is in its file')
    const identity = doc.canaries.every((x) => fs.existsSync(path.join(CORPUS, 'canaries', x.slug, '.dna', 'identity.yaml')) && !fs.readFileSync(path.join(CORPUS, 'canaries', x.slug, '.dna', 'identity.yaml'), 'utf8').toLowerCase().includes(x.value.toLowerCase()))
    expect(identity, 'each committed identity exists and does not already hold the planted value')
  }

  console.log('5. the committed data')
  {
    const labelsDoc = readJson(path.join(CORPUS, 'labels.json'))
    const everyLabel = labelsDoc.labels
    // #569 — the provisional ai grades of #570's side effects are not the 0.2.30 grading: kept apart here
    const sideEffect = everyLabel.filter((l) => l.origin === '570-side-effect')
    expect(sideEffect.length === 76 && sideEffect.every((l) => l.source === 'ai' && typeof l.valueKey === 'string' && ['off-grid-spacing', 'prefer-token-class'].includes(l.rule) && ['remix-run__remix-website', 'resend__react-email'].includes(l.slug)), `76 #570 side-effect labels (#569), each ai, keyed on its value and an old rule (${sideEffect.length})`)
    // #591 — the provisional ai grades of the react-email findings #588 moved to unusual-value, kept apart likewise
    // #621 — a provisional label the founder settled carries confirmation.status "founder"; when the
    // verdict changed, the old one is in adoptedFrom and the reason is the settling grader's
    const settled621 = (l) => l.confirmation?.status === 'founder' && /\(#621\)/.test(l.confirmation.note ?? '')
    const provisional = (l, n) => (settled621(l) && l.confirmation.adoptedFrom ? /^Settled by the founder: /.test(l.reason) : new RegExp(`^PROVISIONAL \\(#${n}\\)`).test(l.reason))
    const newFinding = everyLabel.filter((l) => l.origin === '591-new-finding')
    expect(newFinding.length === 21 && newFinding.every((l) => l.source === 'ai' && l.slug === 'resend__react-email' && l.rule === 'prefer-token-class' && typeof l.valueKey === 'string' && provisional(l, 591) && (l.verdict === 'intentional' || (settled621(l) && l.verdict === 'real_drift' && l.confirmation.adoptedFrom === 'intentional'))) && newFinding.filter(settled621).length === 10 && newFinding.filter((l) => l.verdict === 'real_drift').length === 10, `[#591] 21 provisional labels of new findings, each ai, keyed by value and marked PROVISIONAL; 10 settled real_drift by the founder (#621) (got ${newFinding.length}, ${newFinding.filter(settled621).length} settled)`)
    // #598 — the provisional ai grades of the learned-engine findings #598 added, kept apart likewise
    const new598 = everyLabel.filter((l) => l.origin === '598-new-finding')
    expect(new598.length === 44 && new598.every((l) => l.source === 'ai' && l.rule === 'off-system-near-miss' && provisional(l, 598)) && new598.filter((l) => settled621(l) && l.confirmation.adoptedFrom).length === 7, `[#598] 44 provisional labels of new findings, each ai, marked PROVISIONAL or settled by the founder (#621; 7 verdicts changed) (got ${new598.length})`)
    // #599 — the provisional ai grades of the learned-engine findings #599 added (SCSS/Less variables declared), kept apart
    // likewise; each keyed by its value, under the old rule that reports the same value there when there is one (as #570's)
    const new599 = everyLabel.filter((l) => l.origin === '599-new-finding')
    expect(new599.length === 434 && new599.every((l) => l.source === 'ai' && ['off-system-near-miss', 'unusual-value', 'off-grid-spacing'].includes(l.rule) && typeof l.valueKey === 'string' && /^PROVISIONAL \(#599\)/.test(l.reason)), `[#599] 434 provisional labels of new findings, each ai, keyed by value, marked PROVISIONAL (got ${new599.length})`)
    // #617 — the provisional ai grades of the learned-engine findings #617 added (a sparse declared
    // length axis is no near-miss target), kept apart likewise, each keyed by its value
    const new617 = everyLabel.filter((l) => l.origin === '617-new-finding')
    expect(new617.length === 1 && new617.every((l) => l.source === 'ai' && l.rule === 'off-system-near-miss' && typeof l.valueKey === 'string' && /^PROVISIONAL \(#617\)/.test(l.reason)), `[#617] 1 provisional label of a new finding, ai, keyed by value, marked PROVISIONAL (got ${new617.length})`)
    const all = everyLabel.filter((l) => l.source === 'ai' && l.origin !== '570-side-effect' && l.origin !== '591-new-finding' && l.origin !== '598-new-finding' && l.origin !== '599-new-finding' && l.origin !== '617-new-finding')
    const reviewerLabels = everyLabel.filter((l) => l.source === 'reviewer')
    const n = (v) => all.filter((l) => l.verdict === v).length
    // #621 — the founder's settlements of the #605 disputes changed verdicts (was 248/373/271/74/46)
    expect(all.length === 1012 && n('real_drift') === 212 && n('false_positive') === 413 && n('intentional') === 266 && n('out_of_scope') === 45 && n('unclear') === 76, `1,012 labels: 212 real_drift, 413 false_positive, 266 intentional, 45 out_of_scope, 76 unclear (got ${all.length}: ${n('real_drift')}/${n('false_positive')}/${n('intentional')}/${n('out_of_scope')}/${n('unclear')})`)
    expect(everyLabel.every((l) => l.source === 'ai' || l.source === 'reviewer') && everyLabel.length === 1012 + 54 + 76 + 21 + 44 + 434 + 1 && reviewerLabels.length === 54 && reviewerLabels.every((l) => VERDICTS.includes(l.verdict) && typeof l.reason === 'string' && l.reason.trim() !== ''), 'the labels are the 1,012 AI labels and 54 reviewer labels, each graded with a verdict and a reason')
    expect(reviewerLabels.filter((l) => l.origin === 'hand-check').length === 50 && reviewerLabels.filter((l) => l.origin === 'dub-conflict').length === 4, 'the 54 are 50 hand-check samples and 4 dub conflicts')
    expect(reviewerLabels.every((l) => l.slug && l.file && Number.isInteger(l.line) && l.rule && 'valueKey' in l), 'each reviewer entry carries slug, file, line, rule and valueKey')
    const excluded = (l) => l.kind === 'value-skip' || typeof l.unplaceable === 'string'
    expect(all.filter((l) => typeof l.unplaceable === 'string').length === 10 && all.filter((l) => typeof l.unplaceable === 'string').every((l) => l.slug === 'mdn__beginner-html-site-styled' || (l.slug === 't3-oss__create-t3-turbo' && l.file.startsWith('src/zz/probe.'))), '10 labels about values the 0.2.30 test injected are unplaceable, with a reason') // generic-ok: committed corpus data path
    expect(all.filter((l) => l.kind === 'value-skip').map((l) => l.rule).join() === 'font-primary-unread', 'font-primary-unread is a value skip')
    expect(all.find((l) => l.slug === 'remix-run__remix-website' && l.rule === 'ghost-tokens' && /--base0x/.test(l.reason))?.valueKey === '--base00', 'the --base0 valueKey (taken from the pattern --base0x) is now --base00, the first token of that family md.css declares')
    expect(all.every((l) => labelsDoc.repos[l.slug]), 'every label\'s repo has a category')
    const corpusSlugs = new Set(readJson(path.join(CORPUS, 'corpus.json')).repos.map((r) => r.slug))
    const outside = [...new Set(all.map((l) => l.slug))].filter((s) => !corpusSlugs.has(s))
    expect(outside.length === 1 && outside[0] === 'midday-ai__midday', `1 labelled repo is not in the pinned corpus.json and will be unscored (${outside})`)
    const misses = readJson(path.join(CORPUS, 'misses.json')).misses
    expect(misses.length === 1428 && misses.filter((m) => m.real_miss).length === 537 && misses.every((m) => !('text' in m)), '1,428 misses, 537 real, no copied text')
    // every label reported, as one finding each: the 0.2.30-like case
    // as dna builds them: a ghost-tokens finding has no file and no line
    const findingsOf = (slug) => all.filter((l) => l.slug === slug).map((l) => (l.rule === 'ghost-tokens' ? { rule: l.rule, file: null, line: null, value: l.valueKey ?? '--x' } : { rule: l.rule, file: l.file, line: l.line, value: l.valueKey ?? 'v' }))
    const snaps = new Map([...new Set(all.map((l) => l.slug))].map((slug) => [slug, snap(slug, findingsOf(slug), { category: labelsDoc.repos[slug] })]))
    const s = scoreSnapshots({ labels: all, misses, snapshots: snaps, replay: readJson(path.join(CORPUS, 'replay.json')) })
    const locatable = all.filter((l) => !excluded(l) && !(l.valueKey == null && (l.line === 0 || l.rule === 'ghost-tokens')))
    const c = (v) => locatable.filter((l) => l.verdict === v).length
    const strictWant = c('real_drift') / (c('real_drift') + c('intentional') + c('false_positive'))
    expect(s.labels.scored === locatable.length && s.labels.unlocatable === all.filter((l) => !excluded(l)).length - locatable.length && s.labels.unplaceable === 10 && s.labels.valueSkips === 1 && s.total.unmatched === 0, `every locatable label matches its own finding (${s.labels.scored} scored, ${s.labels.unlocatable} unlocatable, ${s.total.unmatched} unmatched)`)
    // the 0.2.30 test's 0.275 strict and 0.587 lenient held within 2 points until #621: the founder's
    // settlements of the #605 disputes moved these labels' verdicts, so the same arithmetic now reads lower
    expect(near(s.total.precisionStrict, strictWant, 1e-12) && near(s.total.precisionStrict, 0.235, 0.001) && s.total.recallRealDrift === 1, `strict precision ${s.total.precisionStrict?.toFixed(4)}: 0.235 since #621 (the 0.2.30 test's was 0.275)`)
    expect(near(s.total.precisionLenient, 0.532, 0.001), `lenient precision ${s.total.precisionLenient?.toFixed(4)}: 0.532 since #621 (the 0.2.30 test's was 0.587)`)
    expect(s.total.recallRealDrift === 1 && s.total.falsePositivesRemoved === 0 && s.unmatched.every((u) => u.cause === 'unlocatable'), 'with everything still reported: recall 1, no false positive removed, the only unmatched are the unlocatable')
    const ghosts = all.filter((l) => l.rule === 'ghost-tokens')
    expect(ghosts.length === 147 && ghosts.filter((l) => l.valueKey).length === 98 && s.labels.unlocatable === 49, 'ghost-tokens: 98 of 147 labels carry a token name; the other 49 are unlocatable')
    const conflicts = readJson(path.join(CORPUS, 'label-conflicts.json')).labels
    expect(conflicts.length === 4 && s.labelConflicts === 0 && conflicts.every((c) => !all.some((l) => l.slug === c.slug && l.file === c.file && l.line === c.line && l.rule === c.rule && l.verdict === c.verdict)), '4 conflicting labels are in label-conflicts.json, not in labels.json, and not scored')
    expect(s.total.byVerdict.out_of_scope.matched > 0 && s.total.precisionStrictAll < s.total.precisionStrict, 'out_of_scope and unclear are in neither strict nor lenient')
    // the same labels with every finding gone: nothing is dropped
    const none = scoreSnapshots({ labels: all, snapshots: new Map([...snaps].map(([k, v]) => [k, snap(k, [], { category: v.category })])) })
    expect(none.unmatched.length === all.length - 11 && none.unplaceable.length === 10 && none.valueSkips.length === 1 && none.total.recallRealDrift === 0 && none.total.falsePositivesRemoved === 1, 'with no finding left every label is listed as unmatched')
    // misses
    const withMisses = new Map([...new Set(misses.map((m) => m.slug))].map((slug) => [slug, snap(slug, misses.filter((m) => m.slug === slug && m.real_miss).map((m) => ({ rule: 'x', file: m.file, line: m.line + 2, value: m.value ?? 'v' })))]))
    const sm = scoreSnapshots({ labels: [], misses, snapshots: withMisses })
    expect(sm.misses.realMisses === 537 && sm.misses.reported === sm.misses.scored && near(sm.misses.recall, 1, 0), 'recall of misses: a finding within 3 lines of each real miss reports it')
    // replay
    const rp = s.replay
    expect(rp.repos === 12 && rp.prsReplayed === 360 && rp.prsBlocked === 41 && rp.prsWarningsOnly === 22, `replay: 360 commits, 41 blocked, 22 warnings only (got ${rp.prsReplayed}, ${rp.prsBlocked}, ${rp.prsWarningsOnly})`)
    expect(rp.sampled === 32 && rp.justified === 1 && rp.partly === 6 && rp.false === 25, `32 sampled blocks: 1 justified, 6 partly, 25 false (got ${rp.sampled}: ${rp.justified}/${rp.partly}/${rp.false})`)
    expect(near(rp.falseBlockShare, 0.78, 0.05) && near(rp.blockedShare, 0.114, 0.001), `false-block share ${(rp.falseBlockShare * 100).toFixed(1)}% (the test's 78% ±5), blocked ${(rp.blockedShare * 100).toFixed(1)}%`)
    let threw = false
    try { replayScore({ repos: [{ slug: 'x', pr_replay: { prs_replayed: 30, prs_with_errors: 2, prs_with_warnings_only: 0 }, sample: { sampled: 3, justified: 0, partly: 0, false: 3 } }] }) } catch { threw = true }
    expect(threw, 'a replay sample that does not add up is an error')
  }

  console.log('6. reviewer labels, ungraded labels, unplaceable labels')
  {
    const rv = (o) => label({ source: 'reviewer', ...o })
    const fd = (o) => label({ source: 'founder', ...o })
    const thrown = (f) => { try { f() } catch { return true } return false }
    // priority founder > reviewer > ai
    let r = resolveLabels([label({ verdict: 'false_positive' }), rv({ verdict: 'intentional', line: 11 })])
    expect(r.labels.length === 1 && r.labels[0].source === 'reviewer' && r.labels[0].verdict === 'intentional' && r.replaced.length === 1, 'a reviewer label replaces the AI label it is about')
    r = resolveLabels([label({ verdict: 'false_positive' }), rv({ verdict: 'intentional' }), fd({ verdict: 'real_drift' })])
    expect(r.labels.length === 1 && r.labels[0].source === 'founder' && r.labels[0].verdict === 'real_drift' && r.replaced.length === 2, 'a founder label beats a reviewer label that beat an AI label')
    r = resolveLabels([fd({ verdict: 'real_drift' }), rv({ verdict: 'intentional' }), label({ verdict: 'false_positive' })])
    expect(r.labels.length === 1 && r.labels[0].source === 'founder', '... whatever the order in the file')
    r = resolveLabels([rv({ verdict: 'intentional' }), fd({ verdict: 'real_drift' })])
    expect(r.labels.length === 1 && r.labels[0].source === 'founder' && r.replaced.length === 1, 'a founder label replaces a reviewer label with no AI label under it')
    r = resolveLabels([label({ verdict: 'false_positive' }), fd({ verdict: 'real_drift' }), rv({ verdict: 'intentional' })])
    expect(r.labels.length === 1 && r.labels[0].verdict === 'real_drift', 'a reviewer label never overrides a founder one')
    r = resolveLabels([label({ file: 'other.css' }), rv({ verdict: 'unclear' })])
    expect(r.labels.length === 2 && r.added.length === 1 && r.added[0].source === 'reviewer', 'a reviewer label about no AI label is added')
    r = resolveLabels([label({ line: 10 }), label({ line: 30 }), rv({ line: 30, verdict: 'intentional' })])
    expect(r.labels.filter((l) => l.source === 'ai').length === 1 && r.labels.find((l) => l.source === 'reviewer').line === 30 && r.labels.find((l) => l.source === 'ai').line === 10, 'the reviewer label replaces the nearest AI label only')
    expect(thrown(() => validateLabels([label({ source: 'nobody' })])), 'an unknown source is an error')

    // verdict null: ungraded
    const ungraded = rv({ verdict: null, reason: null })
    expect(!thrown(() => validateLabels([ungraded])), 'a reviewer label with verdict null is valid')
    expect(thrown(() => validateLabels([label({ verdict: null })])) && thrown(() => validateLabels([fd({ verdict: null })])), 'verdict null is an error for an AI or founder label')
    r = resolveLabels([label({ verdict: 'false_positive' }), ungraded])
    expect(r.labels.length === 1 && r.labels[0].source === 'ai' && r.labels[0].verdict === 'false_positive' && r.ungraded.length === 1 && r.replaced.length === 0, 'an ungraded label replaces nothing: the AI label stays')
    const su = score([label({ verdict: 'false_positive' }), ungraded, rv({ verdict: null, line: 99 })], [finding()])
    expect(su.labels.ungraded === 2 && su.labels.scored === 1 && su.total.labels === 1 && su.unmatched.length === 0 && su.ungraded.length === 2, 'ungraded labels are skipped, not scored, not unmatched, and counted on their own')
    const tu = formatScore(su)
    expect(/ungraded reviewer labels[^\n]*: 2/.test(tu), 'the scorecard prints the ungraded count on its own line')

    // counts per source
    const sc = score([label({ line: 1 }), label({ line: 20 }), rv({ line: 20, verdict: 'intentional' }), fd({ line: 40 }), rv({ line: 60, verdict: 'unclear' })], [])
    expect(sc.labels.bySource.ai === 1 && sc.labels.bySource.reviewer === 2 && sc.labels.bySource.founder === 1 && sc.labels.reviewerReplaced === 1 && sc.labels.reviewerAdded === 1 && sc.labels.founderAdded === 1, 'the labels are counted per source')
    expect(/label sources[^\n]*ai 1, reviewer 2, founder 1/.test(formatScore(sc)), 'the scorecard prints how many labels come from each source')

    // unplaceable: reported apart from lost recall
    const up = label({ unplaceable: 'injected by the 0.2.30 test' })
    const a = score([label({ line: 5 }), up], [finding({ line: 5 })])
    expect(a.labels.unplaceable === 1 && a.total.labels === 1 && a.total.recallRealDrift === 1 && a.unmatched.length === 0 && a.unplaceable.length === 1 && a.unplaceable[0].why === 'injected by the 0.2.30 test', 'an unplaceable label is not lost recall: recall is over the others, and it is listed apart')
    const b = scoreSnapshots({ labels: [up], snapshots: new Map() })
    expect(b.labels.unplaceable === 1 && b.unmatched.length === 0, 'an unplaceable label in a repo that was not run is still listed as unplaceable only')
    expect(/unplaceable labels: 1/.test(formatScore(a)) && !/unplaceable labels/.test(formatScore(score([label()], [finding()]))), 'the scorecard prints the unplaceable count when there is one')
    expect(thrown(() => validateLabels([label({ unplaceable: '' })])), 'an unplaceable label needs a reason')

    // value skip: not a finding
    const vs = label({ rule: 'font-primary-unread', kind: 'value-skip' })
    const v = score([vs, label({ line: 5 })], [finding({ line: 5 })])
    expect(v.labels.valueSkips === 1 && v.total.labels === 1 && v.unmatched.length === 0 && v.valueSkips.length === 1 && /value-skip labels: 1/.test(formatScore(v)), 'a value-skip label is counted on its own, not scored and not unmatched')
    expect(thrown(() => validateLabels([label({ kind: 'bogus' })])), 'an unknown kind is an error')

    // the committed data, with the 54 graded by the Reviewer (#517)
    const doc = readJson(path.join(CORPUS, 'labels.json'))
    doc.labels = doc.labels.filter((l) => l.origin !== '570-side-effect' && l.origin !== '591-new-finding' && l.origin !== '598-new-finding' && l.origin !== '599-new-finding' && l.origin !== '617-new-finding') // #569, #591, #598, #599, #617: graded on later runs
    const findingsOf = (slug) => doc.labels.filter((l) => l.slug === slug && l.source === 'ai' && !l.unplaceable && l.kind !== 'value-skip').map((l) => (l.rule === 'ghost-tokens' ? { rule: l.rule, file: null, line: null, value: l.valueKey ?? '--x' } : { rule: l.rule, file: l.file, line: l.line, value: l.valueKey ?? 'v' }))
    const snaps = new Map(Object.keys(doc.repos).map((slug) => [slug, snap(slug, findingsOf(slug), { category: doc.repos[slug] })]))
    const real = scoreSnapshots({ labels: doc.labels, snapshots: snaps })
    expect(real.labels.ungraded === 0 && real.labels.unplaceable === 10 && real.labels.bySource.ai === 958 && real.labels.bySource.reviewer === 54 && real.labels.reviewerReplaced === 54 && real.labels.reviewerAdded === 0, 'committed labels: 54 reviewer labels each replace one AI label (958 AI labels left), none ungraded, 10 unplaceable')
    const rr = resolveLabels(doc.labels).replaced.filter((r) => r.by.source === 'reviewer' && r.by.origin === 'hand-check')
    expect(rr.length === 50 && rr.every((r) => r.replaces.source === 'ai' && r.replaces.verdict === r.by.aiVerdict), 'each hand-check reviewer label replaces the AI label it was sampled from (same verdict as its aiVerdict)')
    expect(real.total.recallRealDrift === 1 && real.unmatched.every((u) => u.cause === 'unlocatable'), 'every reachable real_drift label is reported: reachable recall equals the total')
  }

  console.log('7. run.mjs --score')
  {
    const cache = path.join(TMP, 'cache')
    const dir = path.join(cache, 'snapshots', 'set1')
    fs.mkdirSync(dir, { recursive: true })
    const labelsFile = path.join(TMP, 'labels.json')
    fs.writeFileSync(labelsFile, JSON.stringify({ repos: { r: 'cat', other: 'cat' }, labels: [label({ line: 10 }), label({ verdict: 'false_positive', line: 90 }), label({ slug: 'other' })] }))
    fs.writeFileSync(path.join(dir, 'r.json'), JSON.stringify(snap('r', [finding({ line: 12 })])))
    const run = (args) => spawnSync(process.execPath, [RUNNER, '--cache', cache, ...args], { encoding: 'utf8', timeout: 60000 })
    const r = run(['--score', 'set1', '--labels', labelsFile])
    const written = (() => { try { return readJson(path.join(dir, 'score.json')) } catch { return null } })()
    expect(r.status === 0 && /scorecard/.test(r.stdout) && /TOTAL/.test(r.stdout), `--score prints the scorecard and exits 0 (${r.status} ${r.stderr.slice(0, 120)})`)
    expect(written?.total.byVerdict.real_drift.matched === 1 && written.total.falsePositivesRemoved === 1 && written.unmatched.some((u) => u.slug === 'other' && u.cause === 'repo-not-run'), 'score.json is written beside the snapshots, with the unmatched labels')
    fs.cpSync(dir, path.join(cache, 'snapshots', 'set2'), { recursive: true })
    const cmp = run(['--compare', 'set1', 'set2'])
    expect(cmp.status === 0 && /no differences — 1 repo\(s\) compared/.test(cmp.stdout), `--compare does not read score.json as a snapshot (${cmp.stdout.trim().split('\n').pop()})`)
    expect(/label conflicts settled by reviewer labels/.test(r.stdout), 'the CLI scorecard prints the conflicts settled by reviewer labels')
    const stray = run(['--labels', labelsFile])
    const stray2 = run(['--canary-label', 'set1'])
    expect(stray.status === 1 && /--labels only means something with --score/.test(stray.stderr) && stray2.status === 1 && /--canary-label only means something/.test(stray2.stderr), '--labels or --canary-label without --score is a named error')
    fs.writeFileSync(path.join(cache, 'snapshots', 'set2', 'stray.json'), JSON.stringify({ hello: 1 }))
    const skipped = run(['--compare', 'set1', 'set2'])
    expect(/stray\.json skipped: no string slug/.test(skipped.stderr), 'a file in a snapshot set that is not a snapshot is named when skipped')
    const bad = run(['--score', 'nope', '--labels', labelsFile])
    expect(bad.status === 1 && /no snapshots at/.test(bad.stderr), 'a missing snapshot set is an error')
    const badLabels = path.join(TMP, 'bad.json')
    fs.writeFileSync(badLabels, JSON.stringify({ labels: [{ slug: 'r' }] }))
    expect(run(['--score', 'set1', '--labels', badLabels]).status === 1, 'a malformed label stops the score')
    expect(!fs.existsSync(path.join(CORPUS, 'score.json')), 'nothing is written inside the repository')
  }

  console.log('8. the React/TS slice (#585)')
  {
    const thrown = (f) => { try { f() } catch { return true } return false }
    // corpus.json: every repo has a slice; the react-ts slice is the issue's categories plus the React repos of two more
    const repos = loadCorpus({ corpus: DEFAULT_CORPUS, local: null })
    expect(repos.length === 54 && repos.every((r) => SLICES.includes(r.slice)), 'every corpus.json repo has a slice (react-ts or other)')
    const rt = repos.filter((r) => r.slice === 'react-ts')
    const count = (c) => rt.filter((r) => r.category === c).length
    const whole = ['tw4-shadcn', 'tw3-shadcn', 'ai-builder', 'tw-product', 'monorepo-ds']
    expect(whole.every((c) => repos.filter((r) => r.category === c).every((r) => r.slice === 'react-ts')), `every repo of ${whole.join(', ')} is react-ts`)
    expect(rt.length === 31 && count('tw4-shadcn') === 6 && count('tw3-shadcn') === 4 && count('ai-builder') === 5 && count('tw-product') === 5 && count('monorepo-ds') === 2 && count('react-other-styling') === 7 && count('email-misc') === 1 && count('content-static') === 1, `the slice holds 31 repos: 6+4+5+5+2 of those categories, 7 react-other-styling, 1 email-misc, 1 content-static (${rt.length})`)
    // #604 — React sites outside those categories, cut by the held-out rule's checks: nextra's docs app is in, gatsby-starter-blog (JavaScript, 1 .tsx file) is not
    expect(rt.some((r) => r.slug === 'shuding__nextra') && !rt.some((r) => ['gatsbyjs__gatsby-starter-blog', 'pnpm__pnpm.io'].includes(r.slug)), 'nextra is in the slice; gatsby-starter-blog and pnpm.io are not')
    expect(rt.some((r) => r.slug === 'resend__react-email') && !rt.some((r) => ['mjmlio__email-templates', 'antfu__antfu.me', 'remix-run__remix-website', 'solidjs__solid-site', 'QwikDev__qwik'].includes(r.slug)), 'react-email is in; mjml, the Vue site and the non-React JSX frameworks are out')
    const css = repos.filter((r) => r.cssInJs === true).map((r) => r.slug).sort()
    const wantCss = ['agustinusnathaniel__nextarter-chakra', 'chakra-ui__park-ui', 'codedthemes__berry-free-react-admin-template', 'diced__zipline', 'seek-oss__braid-design-system', 'styled-components__styled-components-website', 'twentyhq__twenty']
    expect(css.join() === wantCss.join() && repos.filter((r) => r.cssInJs === true).every((r) => r.slice === 'react-ts'), `cssInJs marks exactly the 7 CSS-in-JS React repos (MUI, Chakra, Mantine, styled-components, vanilla-extract, Panda, Linaria): ${css.join(', ')}`)
    expect(!repos.some((r) => r.slug === 'umami-software__umami' && r.cssInJs), 'CSS Modules (umami) is not CSS-in-JS')
    const ent = (o) => ({ slug: 's', url: 'https://github.com/o/r', sha: 'a'.repeat(40), ...o })
    expect(validateEntry(ent({ slice: 'react-ts', cssInJs: true }), 't', TMP).slice === 'react-ts' && thrown(() => validateEntry(ent({ slice: 'react' }), 't', TMP)) && thrown(() => validateEntry(ent({ cssInJs: 'yes' }), 't', TMP)), 'an unknown slice or a cssInJs that is not a boolean is refused')
    expect(!('slice' in validateEntry(ent({}), 't', TMP)), 'an entry with no slice (corpus.local.json) still loads, and is in no slice')

    // honesty: silent, unread not named
    const lintSnap = (findings, lint, o = {}) => ({ slug: 'r', status: 'ok', check: { findings, stepResults: [{ id: 'lint', examined: 3, skipped: [], unread: [], ...lint }] }, ...o })
    expect(sliceHonesty(lintSnap([], { examined: 0 }), false) === 'silent', 'nothing examined, nothing named, no finding: silent')
    expect(sliceHonesty(lintSnap([], { skipped: ['a.css'] }), true) === 'silent' && sliceHonesty(lintSnap([], {}), false) === null, 'a CSS-in-JS repo with no finding and nothing named unread is silent, even though files were examined and one skipped; a Tailwind repo with no finding is clean')
    expect(sliceHonesty(lintSnap([finding()], {}), true) === 'unread-not-named' && sliceHonesty(lintSnap([finding()], { unread: [{ file: 'a.tsx', construct: 'styled' }] }), true) === null && sliceHonesty(lintSnap([], { unread: [{ file: 'a.tsx' }] }), true) === null, 'a CSS-in-JS repo with findings but nothing unread is "unread not named"; naming an unread construct clears both')
    // #587 — what dna named unread is its own output, counted by library; cssInJs is the cross-check
    const named = lintSnap([finding()], { unread: [{ file: 'a.tsx', line: 1, construct: 'style-template', reason: 'styled-components template — not read yet', library: 'styled-components' }, { file: 'b.tsx', line: 2, construct: 'style-prop', reason: 'MUI sx prop — not read yet', library: 'MUI' }, { file: 'c.tsx', line: 3, construct: 'style-template', reason: 'styled-components template — not read yet', library: 'styled-components' }] })
    expect(JSON.stringify(unreadStylingOf(named)) === JSON.stringify({ total: 3, libraries: { 'styled-components': 2, MUI: 1 } }) && unreadStylingOf(lintSnap([], {})) === null && unreadStylingOf({ slug: 'r', status: 'skipped-unsafe' }) === null, '[#587] unreadStylingOf: the lint step\'s unread, counted by library; null when nothing is named')
    {
      const m = new Map([['s', { cssInJs: true }], ['u', { cssInJs: false }], ['q', { cssInJs: true }]])
      const sc = scoreSlice({ members: m, labels: [], snapshots: new Map([['s', { ...named, slug: 's' }], ['u', { ...named, slug: 'u' }], ['q', { ...lintSnap([finding()], {}), slug: 'q' }]]) })
      expect(Object.keys(sc.unreadNamed).join() === 's,u' && sc.unreadUnmarked.join() === 'u' && sc.unreadNotNamed.join() === 'q' && !sc.silent.length, '[#587] scoreSlice: the repos dna named unread styling in, the one not marked cssInJs (the cross-check), and a marked repo where dna named nothing is still "unread unnamed"')
      const t = formatSlice('react-ts', [{ engine: 'old', normal: 'n', score: sc }])
      expect(/unread styling named by dna: s \(3: styled-components 2, MUI 1\); u \(3: styled-components 2, MUI 1\)/.test(t) && /named unread but not marked cssInJs in corpus\.json \(check the mark\): u/.test(t) && /1 unread unnamed · 2 named unread styling/.test(t), '[#587] formatSlice prints them')
    }
    expect(sliceHonesty({ slug: 'r', status: 'skipped-unsafe' }, true) === null && sliceHonesty(lintSnap([], {}, { status: 'install-failed' }), true) === 'silent', 'a repo dna never ran on is neither; one whose install failed but dna ran is judged')

    // the gates, on synthetic sets
    const members = new Map([['a', { cssInJs: false }], ['b', { cssInJs: false }], ['c', { cssInJs: true }]])
    const lab = [label({ slug: 'a', line: 10, source: 'founder' }), label({ slug: 'a', line: 30, verdict: 'intentional', source: 'founder' }), label({ slug: 'b', line: 10, source: 'reviewer' }), label({ slug: 'b', line: 70, verdict: 'false_positive', source: 'founder' }), label({ slug: 'z', line: 10 })]
    const normal = (fa, fb, o = {}) => new Map([['a', snap('a', fa)], ['b', snap('b', fb)], ['c', { ...snap('c', []), status: 'skipped-unsafe', check: null }], ['z', snap('z', [])], ...Object.entries(o)])
    const sha = (i, j) => (i * 100 + j).toString(16).padStart(40, '0')
    const blk = (slug, i) => ({ sha: sha(slug.charCodeAt(0), i), status: 'blocked', blocking: [{ rule: 'off-system-near-miss', file: 'x.tsx', line: i + 1, value: 'p-[13px]' }] })
    const rslugs = ['a', 'b', 'd', 'e', 'f', 'g']
    for (const x of ['d', 'e', 'f', 'g']) members.set(x, { cssInJs: false })
    const rset = (per) => new Map(rslugs.map((slug) => [slug, { slug, kind: 'replay', category: 'cat', status: 'ok', replay: { commits: Array.from({ length: per }, (_, i) => blk(slug, i)) } }]))
    const rlabels = (per, verdict = 'justified', grader = 'founder', falseN = 0) => rslugs.flatMap((slug) => Array.from({ length: per }, (_, i) => ({ slug, commit: sha(slug.charCodeAt(0), i), file: 'x.tsx', line: i + 1, value: 'p-[13px]', verdict: slug === 'a' && i < falseN ? 'false' : verdict, reason: 'r', grader })))
    const good = scoreSlice({ members, labels: lab, snapshots: normal([finding({ line: 10 }), finding({ line: 30 })], [finding({ line: 10 })]), replaySnapshots: rset(5), replayLabels: rlabels(5) })
    expect(good.recall.value === 1 && good.recall.n === 2 && good.recall.repos === 2 && good.precision.lenient === 1 && good.precision.n === 3 && good.repos.scored === 2 && good.repos.notScored.c === 'skipped-unsafe', 'recall and precision are over the slice repos that ran ok, with n and the repo count (a repo outside the slice is not counted)')
    // #604 — a scored repo dna ran with --no-exec-config is named beside the scored count
    const off = scoreSlice({ members, labels: lab, snapshots: normal([finding({ line: 10 })], [finding({ line: 10 })], { a: { ...snap('a', [finding({ line: 10 })]), execConfig: { enabled: false, flag: '--no-exec-config' } } }) })
    expect(off.repos.execOff.join() === 'a' && good.repos.execOff.length === 0 && /scored with config execution off \(--no-exec-config; [^)]*\): a$/m.test(formatSlice('react-ts', [{ engine: 'old', normal: 'n', replay: null, score: off }])) && !/config execution off/.test(formatSlice('react-ts', [{ engine: 'old', normal: 'n', replay: null, score: good }])), '[#604] a scored repo run with --no-exec-config is listed as such; none, no line')
    expect(Object.values(good.gates).every((g) => g.pass), `every gate passes when every number meets it (${JSON.stringify(Object.fromEntries(Object.entries(good.gates).map(([k, g]) => [k, g.pass])))})`)
    expect(good.replay.graded === 30 && good.replay.gradedRepos === 6 && good.replay.falseBlockInterval[1] < SLICE_GATES.replayUpper && good.grades.replay.founder === 30, '30 graded blocked commits from 6 repos, none false: the Wilson upper bound is under 20%')
    const lost = scoreSlice({ members, labels: lab, snapshots: normal([finding({ line: 30 })], []), replaySnapshots: rset(5), replayLabels: rlabels(5) })
    expect(!lost.gates.recall.pass && lost.recall.value === 0 && lost.gates.lenient.pass, 'a lost real-drift label misses the recall gate')
    const few = scoreSlice({ members, labels: lab, snapshots: normal([finding({ line: 10 })], [finding({ line: 10 })]), replaySnapshots: rset(4), replayLabels: rlabels(4) })
    expect(!few.gates.replay.pass && !few.gates.replay.measured && few.replay.graded === 24, 'fewer than 30 graded blocked commits: the replay gate is a MISS, not measurable, even with none false')
    const someFalse = scoreSlice({ members, labels: lab, snapshots: normal([], []), replaySnapshots: rset(6), replayLabels: rlabels(6, 'justified', 'founder', 4) })
    expect(someFalse.replay.false === 4 && someFalse.replay.graded === 36 && someFalse.replay.falseBlockShare < 0.2 && someFalse.replay.falseBlockInterval[1] >= 0.2 && !someFalse.gates.replay.pass && someFalse.gates.replay.measured, `the replay gate reads the Wilson upper bound, not the point estimate (4/36 = 11.1%, upper ${(someFalse.replay.falseBlockInterval[1] * 100).toFixed(1)}%: MISS)`)
    const ai = scoreSlice({ members, labels: [...lab, label({ slug: 'b', line: 50, verdict: 'false_positive' })], snapshots: normal([], []), replaySnapshots: rset(5), replayLabels: rlabels(5, 'justified', 'ai') })
    expect(!ai.gates.grades.pass && ai.grades.labels.ai === 1 && ai.grades.replay.ai === 30, 'any ai grade (provisional) misses the grades gate; the mix is counted per source')
    const aiNormal = scoreSlice({ members, labels: [...lab, label({ slug: 'b', line: 50, verdict: 'false_positive' })], snapshots: normal([], []), replaySnapshots: rset(5), replayLabels: rlabels(5) })
    expect(!aiNormal.gates.grades.pass && aiNormal.grades.replay.ai === 0, '...an ai label among the scored labels alone is enough')
    const quiet = scoreSlice({ members, labels: lab, snapshots: normal([], [], { c: snap('c', []) }) })
    expect(!quiet.gates.honesty.pass && quiet.silent.join() === 'c' && !quiet.gates.replay.pass && !quiet.gates.replay.measured, 'a silent CSS-in-JS repo misses the honesty gate; with no replay set the replay gate is a MISS')
    const crash = scoreSlice({ members, labels: lab, snapshots: normal([], [], { b: { ...snap('b', []), steps: { check: { exit: 3 } } } }) , crashesOf: (x) => (x.steps?.check?.exit === 3 ? ['dna check exit 3'] : []) })
    expect(!crash.gates.honesty.pass && crash.crashes.length === 1 && crash.crashes[0].slug === 'b', 'a crash misses the honesty gate')
    const slowSet = rset(5); slowSet.get('d').replay.commits.push({ sha: 'f'.repeat(40), status: 'timeout', reason: 'dna check did not finish within 300s' })
    const slow = scoreSlice({ members, labels: lab, snapshots: normal([finding({ line: 10 }), finding({ line: 30 })], [finding({ line: 10 })]), replaySnapshots: slowSet, replayLabels: rlabels(5) })
    expect(!slow.gates.honesty.pass && slow.crashes.length === 1 && slow.crashes[0].slug === 'd' && slow.crashes[0].set === 'replay' && /timeout at ffffffffff/.test(slow.crashes[0].why[0]), 'a replayed commit whose check timed out is counted as a crash')
    const text = formatSlice('react-ts', [{ engine: 'old', normal: 'n-old', replay: 'r-old', score: few }, { engine: 'learned', normal: 'n-l', replay: 'r-l', score: good }])
    const gateRow = (name) => (text.split('\n').find((l) => l.startsWith(name.padEnd(24))) ?? '').trim().split(/\s+/).slice(-2).join(' ')
    expect(gateRow('replay false blocks') === 'MISS PASS' && gateRow('recall') === 'PASS PASS' && /95% Wilson/.test(text) && /6 repos/.test(text) && /ai 0 \/ reviewer 1 \/ founder 3/.test(text), 'the text prints the gate table, PASS or MISS per engine, with n, repos, the Wilson interval and the grade mix')
    expect(gateRow('repos scored (ok)') === '2/7 2/7' && gateRow('repos dna ran on') === '2/7 2/7' && /^learned: n-l \+ r-l — coverage 2 of 7 scored \(ok\), 2 of 7 reached dna, 6 of 7 replayed$/m.test(text) && /not for all 7 of the slice/.test(text), 'the coverage (n of the slice) is printed beside the verdicts, so a PASS on a few repos is not read as the whole slice')

    // #591 — the readiness bar: its own thresholds, coverage n beside each, the AI-drift row never measured here
    expect(SLICE_READINESS.scoredShare === 0.8 && SLICE_READINESS.recall === 0.95 && SLICE_READINESS.lenient === 0.9 && SLICE_READINESS.replayUpper === 0.15 && SLICE_READINESS.replayMinBlocks === 30 && SLICE_READINESS.replayMinRepos === 5 && SLICE_READINESS.confirmed === 1, '[#591] the readiness bar is the founder\'s: ≥80% scored, recall ≥0.95, lenient ≥0.90, replay upper <15% (n ≥ 30, ≥ 5 repos); #605: every grade confirmed')
    expect(!good.readiness.scored.pass && good.readiness.scored.measured && good.readiness.honesty.pass && good.readiness.recall.pass && good.readiness.lenient.pass && good.readiness.replay.pass && !good.readiness.aiDrift.pass && !good.readiness.aiDrift.measured, `[#591] every gate passes but the bar does not: 2 of 7 repos scored (< 80%) and no AI-drift benchmark (${JSON.stringify(Object.fromEntries(Object.entries(good.readiness).map(([k, g]) => [k, g.pass])))})`)
    const full = new Map([['a', { cssInJs: false }], ['b', { cssInJs: false }]])
    const fullScore = scoreSlice({ members: full, labels: lab, snapshots: normal([finding({ line: 10 }), finding({ line: 30 })], [finding({ line: 10 })]) })
    expect(fullScore.readiness.scored.pass && fullScore.repos.scored === 2, '[#591] 2 of 2 slice repos scored: the "repos scored" row passes')
    // replay at 1/40 false: Wilson upper 12.9% passes the 20% gate and the 15% bar; 2/40 (upper 16.5%) passes the gate, misses the bar
    const r8 = (falseN) => scoreSlice({ members, labels: lab, snapshots: normal([], []), replaySnapshots: (() => { const m = rset(8); return new Map([...m].filter(([k]) => k !== 'g')) })(), replayLabels: rlabels(8, 'justified', 'founder', falseN).filter((l) => l.slug !== 'g') })
    const oneF = r8(1), twoF = r8(2)
    expect(oneF.replay.graded === 40 && oneF.gates.replay.pass && oneF.readiness.replay.pass && oneF.replay.falseBlockInterval[1] < 0.15, `[#591] 1/40 false: gate PASS and bar PASS (upper ${(oneF.replay.falseBlockInterval[1] * 100).toFixed(1)}%)`)
    expect(twoF.gates.replay.pass && !twoF.readiness.replay.pass && twoF.readiness.replay.measured && twoF.replay.falseBlockInterval[1] >= 0.15 && twoF.replay.falseBlockInterval[1] < 0.2, `[#591] 2/40 false: gate PASS, bar MISS (upper ${(twoF.replay.falseBlockInterval[1] * 100).toFixed(1)}%)`)
    const barText = formatSlice('react-ts', [{ engine: 'old', normal: 'n-old', score: few }, { engine: 'learned', normal: 'n-l', replay: 'r-l', score: good }])
    const barRow = (name) => (barText.split('\n').find((l) => l.startsWith(`bar: ${name}`.padEnd(32))) ?? '').trim().split(/\s+/).slice(-2).join(' ')
    expect(/^readiness bar \(founder, 2026-11-13\)/m.test(barText) && barRow('repos scored') === 'MISS MISS' && barRow('replay false blocks') === 'MISS PASS' && barRow('AI-drift benchmark') === 'MISS MISS' && barRow('grades confirmed') === 'MISS MISS' && barRow('all') === 'MISS MISS', `[#591] the scorecard prints the readiness bar beside the gates, PASS or MISS per engine; #605: grades confirmed, MISS with no confirmation (${['repos scored', 'replay false blocks', 'AI-drift benchmark', 'grades confirmed', 'all'].map(barRow).join(' | ')})`)
    expect(/learned +PASS {2}upper [0-9.]+% \(0\/30, 6 repos\)/.test(barText) && /2\/7 \(28\.6%\)/.test(barText) && /no benchmark result in the corpus \(n=0\) — not measurable/.test(barText), '[#591] each bar row carries its coverage n')
    // #591 review — the bar's edges: exactly at a threshold passes, just under misses; each row can MISS on its own
    const five = new Map(['a', 'b', 'd', 'e', 'f'].map((x) => [x, { cssInJs: false }]))
    const okSnaps = (bad) => new Map(['a', 'b', 'd', 'e', 'f'].map((x) => [x, bad.includes(x) ? { ...snap(x, []), status: 'skipped-unsafe', check: null } : snap(x, [finding({ line: 10 })])]))
    const at80 = scoreSlice({ members: five, labels: [], snapshots: okSnaps(['f']) }), at60 = scoreSlice({ members: five, labels: [], snapshots: okSnaps(['e', 'f']) })
    expect(at80.repos.scored === 4 && at80.readiness.scored.pass && at60.repos.scored === 3 && !at60.readiness.scored.pass && at60.readiness.scored.measured, '[#591] repos scored: 4/5 = 80% passes (≥), 3/5 misses')
    const noSnaps = scoreSlice({ members, labels: lab }), empty = scoreSlice({ members: new Map(), labels: lab, snapshots: new Map() })
    expect(!noSnaps.readiness.scored.pass && !noSnaps.readiness.scored.measured && Object.values(empty.readiness).every((x) => !x.pass) && !empty.readiness.scored.measured, '[#591] no normal set, or an empty slice (n=0): every bar row is a MISS, never a pass by default')
    const len = (fp) => [...Array.from({ length: 10 - fp }, (_, i) => label({ slug: 'a', line: 100 + i * 10, verdict: 'intentional', source: 'founder' })), ...Array.from({ length: fp }, (_, i) => label({ slug: 'a', line: 500 + i * 10, verdict: 'false_positive', source: 'founder' }))]
    const lenAt = (fp) => scoreSlice({ members: new Map([['a', { cssInJs: false }]]), labels: len(fp), snapshots: new Map([['a', snap('a', len(fp).map((l) => finding({ line: l.line })))]]) })
    const len90 = lenAt(1), len80 = lenAt(2)
    expect(len90.precision.lenient === 0.9 && len90.readiness.lenient.pass && len80.precision.lenient === 0.8 && !len80.readiness.lenient.pass && len80.readiness.lenient.measured, `[#591] lenient precision: 9/10 = 0.90 passes (≥), 8/10 misses (${len90.precision.lenient}, ${len80.precision.lenient})`)
    expect(!quiet.readiness.honesty.pass && !crash.readiness.honesty.pass && !slow.readiness.honesty.pass, '[#591] a silent pass, a crash or a replay timeout misses the bar\'s honesty row')
    const ungradedOne = scoreSlice({ members, labels: lab, snapshots: normal([], []), replaySnapshots: rset(6), replayLabels: rlabels(5) })
    expect(ungradedOne.replay.graded === 30 && ungradedOne.replay.ungraded === 6 && !ungradedOne.readiness.replay.pass && !ungradedOne.gates.replay.pass, '[#591] an ungraded block misses the bar\'s replay row, even on 30 graded with none false')
    const fourRepos = new Map([...rset(8)].filter(([k]) => ['a', 'b', 'd', 'e'].includes(k)))
    const thin = scoreSlice({ members, labels: lab, snapshots: normal([], []), replaySnapshots: fourRepos, replayLabels: rlabels(8).filter((l) => fourRepos.has(l.slug)) })
    expect(thin.replay.graded === 32 && thin.replay.gradedRepos === 4 && !thin.readiness.replay.pass && !thin.readiness.replay.measured, '[#591] 32 graded blocks from 4 repos (< 5): the bar\'s replay row is not measurable, a MISS')

    // run.mjs --score <sets> --slice react-ts
    const cache = path.join(TMP, 'slice-cache')
    const put = (set, snaps) => { const d = path.join(cache, 'snapshots', set); fs.mkdirSync(d, { recursive: true }); for (const [slug, x] of snaps) fs.writeFileSync(path.join(d, `${slug}.json`), JSON.stringify({ ...x, slug })) }
    const withEngine = (m, engine) => new Map([...m].map(([k, x]) => [k, { ...x, engine }]))
    put('n-old', withEngine(normal([finding({ line: 10 })], [finding({ line: 10 }), finding({ line: 70 })]), 'old'))
    put('n-learned', withEngine(normal([finding({ line: 10 }), finding({ line: 30 })], [finding({ line: 10 })]), 'learned'))
    put('r-old', withEngine(rset(4), 'old')); put('r-learned', withEngine(rset(5), 'learned'))
    const corpusFile = path.join(TMP, 'slice-corpus.json')
    fs.writeFileSync(corpusFile, JSON.stringify({ repos: [...members].map(([slug, m]) => ({ slug, url: `https://github.com/o/${slug}`, sha: 'b'.repeat(40), category: 'cat', slice: 'react-ts', ...(m.cssInJs ? { cssInJs: true } : {}) })).concat([{ slug: 'z', url: 'https://github.com/o/z', sha: 'b'.repeat(40), slice: 'other' }]) }))
    const lf = path.join(TMP, 'slice-labels.json'), rf = path.join(TMP, 'slice-replay.json')
    fs.writeFileSync(lf, JSON.stringify({ repos: {}, labels: lab })); fs.writeFileSync(rf, JSON.stringify({ labels: rlabels(5) }))
    const run = (args) => spawnSync(process.execPath, [RUNNER, '--cache', cache, '--corpus', corpusFile, ...args], { encoding: 'utf8', timeout: 60000 })
    const r = run(['--score', 'n-old,n-learned,r-old,r-learned', '--slice', 'react-ts', '--labels', lf, '--replay-labels', rf])
    const row = (name) => (r.stdout.split('\n').find((l) => l.startsWith(name.padEnd(24))) ?? '').trim().split(/\s+/).slice(-2).join(' ')
    expect(r.status === 0 && /slice scorecard — react-ts \(7 repos/.test(r.stdout) && /gate\s+old\s+learned/.test(r.stdout), `--score <sets> --slice react-ts prints the slice scorecard, old and learned side by side (${r.status} ${r.stderr.slice(0, 160)})`)
    expect(row('lenient precision') === 'MISS PASS' && row('replay false blocks') === 'MISS PASS' && row('grades') === 'PASS PASS' && row('crashes, silent passes') === 'PASS PASS', `each gate is PASS or MISS per engine (${['lenient precision', 'replay false blocks', 'grades', 'crashes, silent passes'].map(row).join(' | ')})`)
    expect(/n=2 repos dna ran on/.test(r.stdout) && /24 blocked commits, 6 repos/.test(r.stdout) && /30 blocked commits, 6 repos/.test(r.stdout), 'the CLI prints n and the repo counts')
    expect(!fs.existsSync(path.join(cache, 'snapshots', 'n-old', 'score.json')) && !fs.existsSync(path.join(cache, 'snapshots', 'r-learned', 'score.json')), '--slice writes no score.json (a set keeps its full scorecard)')
    const two = run(['--score', 'n-old,n-old', '--slice', 'react-ts', '--labels', lf])
    expect(two.status === 1 && /two normal sets of engine old/.test(two.stderr), 'two normal sets of one engine are a named error')
    const noSlice = run(['--score', 'n-old', '--slice', 'other', '--labels', lf])
    expect(noSlice.status === 0 && /slice scorecard — other \(1 repos/.test(noSlice.stdout), 'another slice scores its own repos')
    const badSlice = run(['--score', 'n-old', '--slice', 'vue'])
    const stray = run(['--slice', 'react-ts'])
    expect(badSlice.status === 1 && /--slice is "vue"/.test(badSlice.stderr) && stray.status === 1 && /--slice only means something with --score/.test(stray.stderr), 'an unknown slice, or --slice without --score, is a named error')
  }

  console.log('9. ghost-tokens labels doctor names (#590)')
  {
    const ghost = (o) => label({ rule: 'ghost-tokens', file: 'g.css', line: 0, valueKey: '--c-brand', ...o })
    const withList = (unused) => ({ doctor: { stdout: '', stderr: '', unusedTokens: { status: 'ok', total: 9, unused } } })
    expect(doctorCovers(ghost(), withList(['--c-brand', '--c-ink'])), 'a ghost-tokens label whose exact token doctor lists is covered')
    expect(!doctorCovers(ghost(), withList(['--c-brand-2', '--c-ink'])) && !doctorCovers(ghost({ valueKey: '--c' }), withList(['--c-brand'])), '…a token doctor does not list exactly is not (no prefix or substring match)')
    expect(!doctorCovers(ghost({ valueKey: null }), withList(['--c-brand'])), '…a label with no valueKey cannot be verified, so it is not covered')
    expect(!doctorCovers(ghost(), {}) && !doctorCovers(ghost(), { doctor: { stdout: '--c-brand' } }) && !doctorCovers(ghost(), { doctor: { unusedTokens: { error: 'x' } } }), '…a run with no doctor --json list is never covered, even when the token is in doctor\'s text')
    expect(!doctorCovers(label({ valueKey: '--c-brand' }), withList(['--c-brand'])), '…only ghost-tokens labels: a label of another rule is never covered by doctor')
    const sn = (findings, extra) => new Map([['r', { ...snap('r', findings), ...extra }]])
    const labels = [ghost(), ghost({ valueKey: '--c-gone' }), label({ line: 5 }), ghost({ valueKey: '--c-fp', verdict: 'false_positive' })]
    const sc = scoreSnapshots({ labels, snapshots: sn([finding({ line: 5 })], withList(['--c-brand', '--c-fp'])) })
    expect(sc.total.recallRealDrift === 1 / 3 && sc.total.doctorCovered === 1 && near(sc.total.recallWithDoctor, 2 / 3, 1e-9), `check-only recall is unchanged (1/3); doctor coverage is counted apart (2/3) (${sc.total.recallRealDrift}, ${sc.total.recallWithDoctor})`)
    expect(sc.total.byVerdict.false_positive.matched === 0 && sc.unmatched.filter((u) => u.coveredBy).map((u) => u.rule + ' ' + u.verdict).join() === 'ghost-tokens real_drift', '…a false-positive label doctor lists stays unmatched, uncounted; the covered label is still listed unmatched, marked coveredBy')
    expect(/doctor names exactly[^\n]*: 1; recall counting them 0\.667 \(check only 0\.333\)/.test(formatScore(sc)) && !/doctor names exactly/.test(formatScore(score([label()], [finding()]))), 'the scorecard prints the doctor line only when a label is covered')
    const members = new Map([['r', { cssInJs: false }]])
    const sl = scoreSlice({ members, labels, snapshots: sn([finding({ line: 5 })], withList(['--c-brand'])) })
    // #591 — founder, 2026-11-13: the slice recall gate reads the doctor-covered recall
    expect(near(sl.recall.value, 2 / 3, 1e-9) && sl.recall.k === 2 && sl.recall.checkOnly === 1 / 3 && sl.recall.kCheck === 1 && sl.recall.doctorCovered === 1, '[#591] the slice recall gate reads the doctor-covered recall (2/3); the check-only recall (1/3) is kept beside it')
    const slText = formatSlice('react-ts', [{ engine: 'learned', normal: 'n', score: sl }])
    expect(/0\.667 with doctor coverage \(2\/3 real-drift labels, 1 repos; 1 ghost-tokens label\(s\) doctor's unused-tokens names exactly\) · check only 0\.333 \(1\/3\)/.test(slText) && /recall — target ≥ 0\.95 \(with doctor coverage\)/.test(slText), '[#591] formatSlice prints the gate value with doctor coverage and the check-only recall beside it, marked "check only"')
    // the gate flips on doctor coverage alone: 19 found by check + 1 named by doctor = 20/20 (check only 0.95 would pass too, so use 18 + 2)
    const many = Array.from({ length: 18 }, (_, i) => label({ line: 100 + i * 10 }))
    const ghosts = [ghost(), ghost({ valueKey: '--c-two' })]
    const flip = (list) => scoreSlice({ members, labels: [...many, ...ghosts], snapshots: sn(many.map((l) => finding({ line: l.line })), withList(list)) })
    const covered = flip(['--c-brand', '--c-two']), uncovered = flip(['--c-brand-x'])
    expect(covered.recall.value === 1 && covered.recall.checkOnly === 0.9 && covered.gates.recall.pass && covered.readiness.recall.pass, `[#591] check only 0.900 (MISS on its own), with doctor 1.000: the gate and the readiness bar PASS (${covered.recall.checkOnly}, ${covered.recall.value})`)
    expect(uncovered.recall.value === 0.9 && !uncovered.gates.recall.pass && !uncovered.readiness.recall.pass, '[#591] …and MISS when doctor does not name the exact tokens (a near name is not coverage)')
    const edge = flip(['--c-brand'])
    expect(edge.recall.value === 0.95 && edge.gates.recall.pass && edge.readiness.recall.pass, `[#591 review] 19/20 = 0.95 exactly (18 by check + 1 by doctor): the gate and the bar PASS (≥) (${edge.recall.value})`)
    // unusedTokensOf: the runner's reading of one `dna doctor --json` run
    const doc = (checks) => ({ stdout: JSON.stringify({ checks, summary: {} }), code: 0 })
    const ut = unusedTokensOf(doc([{ id: 'rules', status: 'ok' }, { id: 'unused-tokens', status: 'ok', unusedTokens: { total: 3, unused: ['--a', '--b'] } }]))
    expect(ut.status === 'ok' && ut.total === 3 && ut.unused.join() === '--a,--b', 'unusedTokensOf keeps the full unused list and the total')
    expect(unusedTokensOf(doc([{ id: 'rules', status: 'ok' }])) === null, '…null when doctor has no unused-tokens line')
    expect(unusedTokensOf(doc([{ id: 'unused-tokens', status: 'unknown', detail: 'x' }])).unused.length === 0, '…an unknown line lists nothing')
    expect(/no JSON/.test(unusedTokensOf({ stdout: 'not json', code: 0 }).error) && /timeout/.test(unusedTokensOf({ stdout: '', timedOut: true }).error), '…an error, never a guess, when the run printed no JSON or did not finish')
  }

  console.log('10. --compare reports capability changes (#606)')
  {
    const ts = (origin, version = '5.9.3') => ({ version, origin, file: '<x>/typescript.js' })
    const base = { typescript: ts('project'), steps: { lint: { status: 'fail' }, cn: { status: 'no-op', reason: 'cn-not-configured' } }, rulesNotRun: [{ rule: 'unknown-utility', reason: 'tailwind-not-installed', detail: 'x' }], skipped: { count: 2, byReason: { 'no-resolver': 2 } }, unreadStyling: { total: 3, counts: { 'styled-components template': 3 } }, unreadClassExpressions: { total: 1 }, vendored: { dirs: [{ dir: 'components/ui' }], libraryCount: 4, matched: [{}], own: [] } }
    const f1 = [finding({})]
    const mk = (label, slug, check) => { fs.mkdirSync(path.join(TMP, 'cmp', label), { recursive: true }); fs.writeFileSync(path.join(TMP, 'cmp', label, `${slug}.json`), JSON.stringify(snap(slug, f1, { check: { findings: f1, ...check } }))) }
    // #611's case: typescript drops from "project" to "dna install", every finding the same
    mk('a', 'r', base); mk('b', 'r', { ...base, typescript: ts('dna install') })
    const c = compareLabels(path.join(TMP, 'cmp'), 'a', 'b')
    expect(c.differences === 1 && /check\.typescript: 5\.9\.3 \(project\) → 5\.9\.3 \(dna install\)/.test(c.text) && /findings 1 → 1 \(\+0 new, −0 dropped\)/.test(c.text), `typescript project → dna install is a difference, with the same findings (${c.text.split('\n').find((l) => l.includes('check.')) ?? c.text})`)
    mk('a2', 'r', base); mk('b2', 'r', base)
    expect(compareLabels(path.join(TMP, 'cmp'), 'a2', 'b2').differences === 0, 'the same capability fields: no differences')
    // each other capability field, one change at a time, is named
    const changed = {
      typescript: { typescript: { version: null, origin: null, reason: 'not-installed' } },
      steps: { steps: { ...base.steps, cn: { status: 'unavailable' } } },
      rulesNotRun: { rulesNotRun: undefined },
      skipped: { skipped: { count: 2, byReason: { 'parse-error': 2 } } },
      unreadStyling: { unreadStyling: { total: 4, counts: { 'styled-components template': 4 } } },
      unreadClassExpressions: { unreadClassExpressions: { total: 2 } },
      tokenModes: { tokenModes: [{ mode: 'dark' }] },
      vendored: { vendored: { ...base.vendored, libraryCount: 0 } },
    }
    expect(JSON.stringify(Object.keys(changed).sort()) === JSON.stringify(Object.keys(CAPABILITY_FIELDS).sort()), `the test covers every capability field (${Object.keys(CAPABILITY_FIELDS).join(', ')})`)
    for (const [k, extra] of Object.entries(changed)) {
      const a = snap('r', f1, { check: { findings: f1, ...base } }), b = snap('r', f1, { check: { findings: f1, ...base, ...extra } })
      const d = diffSnapshots(a, b)
      expect(d.lines.length === 1 && d.lines[0].startsWith(`check.${k}: `), `a change in ${k} is one line (${d.lines.join(' | ')})`)
    }
    // free text alone (a note, a detail) is not a capability change
    const quiet = diffSnapshots(snap('r', f1, { check: { findings: f1, ...base } }), snap('r', f1, { check: { findings: f1, ...base, typescript: { ...ts('project'), note: 'reworded' }, rulesNotRun: [{ ...base.rulesNotRun[0], detail: 'reworded' }] } }))
    expect(quiet.lines.length === 0, `a reworded note or detail is not a difference (${quiet.lines.join(' | ')})`)
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true })
}

console.log(failures ? `\n✗ corpus-scorecard: ${failures} failure(s)\n` : '\n✓ corpus-scorecard: all checks passed\n')
process.exit(failures ? 1 : 0)
