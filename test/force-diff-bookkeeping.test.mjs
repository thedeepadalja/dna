#!/usr/bin/env node
/**
 * Issue #253 (part 2) — a `--force` run that changes an entry also says what else it
 * rewrote.
 *
 * Three things move bytes in identity.yaml without touching an entry: a review count
 * re-derived (`# seen 2×` → `# seen 3×`), a line put back in writer order or re-spelled,
 * and the header's "generated on" date. They were stated only on the
 * "identity unchanged (…)" line — the path taken when NO entry changed. A run that also
 * added or removed one entry printed the entry diff alone.
 *
 * Covers:
 *   1. entry removed + counts re-derived + a hand-moved line + an older header date →
 *      one `also rewritten, not an entry change: …` line after the diff, each clause
 *      worded as on the unchanged path, each count checked against the two files;
 *   2. entry change and NOTHING else → no such line;
 *   3. the "identity unchanged (…)" path prints what it printed before, and no new line;
 *   5. a human's comment line above `palette:` that is dropped, beside an entry change, is
 *      named by the diff and is NOT reported as "header text updated";
 *   6. `}# note` glued to an entry the diff does not name, beside an entry change: since
 *      #259 the diff NAMES it (line on disk, text) instead of adding `N other line(s)
 *      differ …`; that clause remains for a line nothing names (case 4), and a line the
 *      writer merely adds is not counted;
 *   4. `diffPathBookkeeping` reports nothing for identical text, and never reports an
 *      added/removed entry line as re-formatted.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart } from '../core/index.mjs'
import { diffPathBookkeeping } from '../core/start.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  try { await fn() } finally { console.log = orig }
  return out
}
console.log('\nforce-diff-bookkeeping (issue #253) — count, re-order and header-date changes are stated beside an entry diff')

const TODAY = new Date().toISOString().slice(0, 10)
function mktmp(name) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-bookkeeping-${name}-`))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/tokens.css'] }))
  fs.writeFileSync(path.join(tmp, 'styles', 'tokens.css'), ':root { --ink: #111111; --paper: #ffffff; }\n')
  return tmp
}
const idPath = (tmp) => path.join(tmp, '.dna/identity.yaml')
const read = (tmp) => fs.readFileSync(idPath(tmp), 'utf8')
const css = (tmp, text) => fs.writeFileSync(path.join(tmp, 'styles', 'a.css'), text)
const V1 = '.a { font-size: 16px; padding: 8px; color: var(--ink); }\n.b { font-size: 16px; padding: 8px; }\n.c { font-size: 20px; padding: 12px; }\n.d { font-size: 99px; }\n'
// one more 16px/8px usage (two counts move), and the 99px rule is gone (one entry removed)
const V2 = '.a { font-size: 16px; padding: 8px; color: var(--ink); }\n.b { font-size: 16px; padding: 8px; }\n.b2 { font-size: 16px; padding: 8px; }\n.c { font-size: 20px; padding: 12px; }\n'
const ALSO = /^ {4}also rewritten, not an entry change: (.*)$/m
// entry lines whose code is identical and whose trailing comment differs
function commentOnlyChanges(before, after) {
  const key = (l) => l.split('   # ')[0]
  const b = new Map(before.split('\n').filter((l) => l.includes(': {')).map((l) => [key(l), l]))
  return after.split('\n').filter((l) => l.includes(': {') && b.has(key(l)) && b.get(key(l)) !== l).length
}

// ── 1. everything at once ───────────────────────────────────────────────────────
{
  const tmp = mktmp('all')
  css(tmp, V1)
  await capture(() => runStart({ root: tmp }))
  // an older header date, and two palette lines swapped by hand (the writer sorts them back)
  const lines = read(tmp).replace(`on ${TODAY}`, 'on 2026-01-15').split('\n')
  const i = lines.findIndex((l) => l.startsWith('  ink:')), j = lines.findIndex((l) => l.startsWith('  paper:'))
  ;[lines[i], lines[j]] = [lines[j], lines[i]]
  fs.writeFileSync(idPath(tmp), lines.join('\n'))
  const before = read(tmp)
  css(tmp, V2)
  const out = await capture(() => runStart({ root: tmp, force: true }))
  const after = read(tmp)
  const n = commentOnlyChanges(before, after)
  expect(/- step-99: 99/.test(out) && /type: 0 added, 1 removed/.test(out), `[all] the entry diff still reports the removed step (got:\n${out})`)
  expect(n === 2, `[all] fixture: exactly two lines changed only in their review count (got ${n})`)
  const m = out.match(ALSO)
  expect(!!m, `[all] an "also rewritten, not an entry change" line follows the entry diff (got:\n${out})`)
  expect(m?.[1] === `header "generated on" date moved from 2026-01-15 to ${TODAY}; 1 line re-formatted (1 re-ordered), no content change; ${n} review counts re-derived`, `[all] it carries the three clauses, worded as on the unchanged path, with counts that match the files (got: ${m?.[1]})`)
  expect(out.indexOf('also rewritten') > out.indexOf('history: unchanged'), '[all] ...after every axis line')
  expect(!/identity unchanged/.test(out) && !/may have been dropped/.test(out), '[all] ...and neither "identity unchanged" nor a dropped-note warning is printed')
}

// ── 2. an entry change and nothing else ─────────────────────────────────────────
{
  const tmp = mktmp('entry-only')
  css(tmp, V1)
  await capture(() => runStart({ root: tmp }))
  css(tmp, V1.replace('.d { font-size: 99px; }\n', ''))
  const out = await capture(() => runStart({ root: tmp, force: true }))
  expect(/- step-99: 99/.test(out) && !ALSO.test(out), `[entry-only] same day, no count moved, no line moved → no bookkeeping line (got:\n${out})`)
}

// ── 3. the "identity unchanged (…)" path is what it was ─────────────────────────
{
  const tmp = mktmp('unchanged')
  css(tmp, V1)
  await capture(() => runStart({ root: tmp }))
  css(tmp, V1 + '.e { font-size: 16px; }\n')
  const out = await capture(() => runStart({ root: tmp, force: true }))
  expect(/^ {2}identity unchanged \(1 review count re-derived\)$/m.test(out), `[unchanged] a pure count change still prints exactly "identity unchanged (1 review count re-derived)" (got:\n${out})`)
  expect(!ALSO.test(out) && !/identity diff/.test(out), '[unchanged] ...with no diff block and no bookkeeping line')
  const again = await capture(() => runStart({ root: tmp, force: true }))
  expect(/identity unchanged — this re-extraction reproduced the previous identity\.yaml exactly/.test(again) && !ALSO.test(again), '[unchanged] a byte-identical run still prints the plain "identity unchanged — … exactly" line')
}

// ── 5. a dropped human line above the first section is not "header text updated" ──
{
  const tmp = mktmp('lead-comment')
  css(tmp, V1)
  await capture(() => runStart({ root: tmp }))
  fs.writeFileSync(idPath(tmp), read(tmp).replace('\npalette:\n', '\n# reviewed monthly by the design guild\npalette:\n'))
  css(tmp, V1.replace('.d { font-size: 99px; }\n', ''))
  const out = await capture(() => runStart({ root: tmp, force: true }))
  expect(/- step-99: 99/.test(out) && /comment line above the first section not carried forward: "# reviewed monthly by the design guild"/.test(out), `[lead-comment] the diff names the removed entry and the dropped line (got:\n${out})`)
  expect(!/header text updated/.test(out) && !ALSO.test(out), '[lead-comment] ...and nothing claims the tool\'s own header changed')
}

// ── 6. a line nothing accounts for, beside an entry change ──────────────────────
{
  const tmp = mktmp('glued-note')
  css(tmp, V1)
  await capture(() => runStart({ root: tmp }))
  // `}# note` — no space before the `#`, so not a comment in this grammar; the writer drops it
  const withNote = read(tmp).replace(/^( {2}paper: \{[^}]*\}) {3}# declared$/m, '$1# keep: brand white')
  expect(withNote !== read(tmp), '[glued-note] fixture: the glued note was written onto the paper entry')
  fs.writeFileSync(idPath(tmp), withNote)
  css(tmp, V1.replace('.d { font-size: 99px; }\n', ''))
  const out = await capture(() => runStart({ root: tmp, force: true }))
  expect(!read(tmp).includes('keep: brand white') && /palette: unchanged/.test(out) && /- step-99: 99/.test(out), `[glued-note] the note is gone, the diff reports only the removed step (got:\n${out})`)
  // #259 — the line is NAMED by the diff (line number on disk, entry, text) rather than
  // counted as "1 other line differs"; with nothing else rewritten there is no
  // bookkeeping line at all.
  const paperLine = withNote.split('\n').findIndex((l) => l.startsWith('  paper:')) + 1
  expect(out.includes('not carried forward — 1 piece of text in the file on disk') && out.includes(`      - line ${paperLine} (palette.paper): text after the entry's closing brace: "# keep: brand white"`), `[glued-note] the diff names the dropped text with its line on disk (got:\n${out})`)
  expect(!ALSO.test(out) && !/other lines? differ/.test(out), `[glued-note] ...and it is not also counted as an unexplained line (got: ${out.match(ALSO)?.[1]})`)
}

// ── 4. the accounting function directly ─────────────────────────────────────────
{
  const head = `# .dna/identity.yaml — generated by \`dna start\` on 2026-01-15\n`
  const a = `${head}palette:\n  ink: { value: "#111111", from: code, at: 2026-01-15 }   # declared\nscales:\n  type:\n    step-16: { value: "16", from: code, at: 2026-01-15 }   # seen 2×\n`
  expect(diffPathBookkeeping(a, a).length === 0, '[unit] identical text → no clauses')
  const added = a + '    step-20: { value: "20", from: code, at: 2026-01-15 }   # seen 2×\n'
  expect(diffPathBookkeeping(a, added).length === 0, `[unit] an added entry line alone is not re-formatting, churn or a header change (got ${JSON.stringify(diffPathBookkeeping(a, added))})`)
  const churned = added.replace('step-16: { value: "16", from: code, at: 2026-01-15 }   # seen 2×', 'step-16: { value: "16", from: code, at: 2026-01-15 }   # seen 5×')
  expect(diffPathBookkeeping(a, churned).length === 0, '[unit] a comment that moved is NOT called a re-derived count unless the writer recorded it as one')
  const { identityDiff } = await import('../core/start.mjs')
  expect(diffPathBookkeeping(a, added, {}, identityDiff(a, added)).length === 0, '[unit] with the diff supplied, an added entry line is the diff\'s own and is not an "other line"')
  const skeleton = a + 'forbidden:\n  - pattern: raw-color-literal\n'
  expect(diffPathBookkeeping(a, skeleton, {}, identityDiff(a, added)).length === 0, '[unit] a line the writer merely adds (no line on disk changed) is not counted')
  const lost = added.replace('   # declared', '# mine')
  const got = diffPathBookkeeping(lost, added, {}, identityDiff(lost, added))
  expect(got.length === 1 && /^1 other line differs /.test(got[0]), `[unit] a line on disk that changed with nothing naming it is counted (got ${JSON.stringify(got)})`)
  // a hand-written block key line that only GAINS the writer's block note, and the bare
  // spacingScale array changing with the spacing axis: neither is an unexplained line
  const sp0 = a + '  spacing: { value: "4", from: code, at: 2026-01-15 }\n  spacingScale: [8]\n  spacingScaleAdopted:\n    gutter: { value: "8", from: "dna allow", at: 2026-01-15 }\n'
  const sp1 = a + '  spacing: { value: "4", from: code, at: 2026-01-15 }\n  spacingScale: [8, 12]\n  spacingScaleAdopted:   # spacing values adopted via `dna allow spacing`\n    gutter: { value: "8", from: "dna allow", at: 2026-01-15 }\n'
  const spDiff = identityDiff(sp0, sp1)
  expect(spDiff.axes.spacing.added.length === 1 && diffPathBookkeeping(sp0, sp1, {}, spDiff).length === 0, `[unit] a key line gaining its block note, and the spacingScale array beside a spacing-axis change, are not "other lines" (got ${JSON.stringify(diffPathBookkeeping(sp0, sp1, {}, spDiff))})`)
  const spLost = sp0.replace('  spacingScaleAdopted:\n', '  spacingScaleAdopted:   # ours\n')
  expect(diffPathBookkeeping(spLost, sp1, {}, identityDiff(spLost, sp1)).some((c) => /^1 other line differs /.test(c)), '[unit] ...but a key line whose existing comment was REPLACED is counted')
  expect(JSON.stringify(diffPathBookkeeping(a, churned, { generatedNoteChurn: [{ rule: 'scales.type.step-16', name: 'step-16' }] })) === JSON.stringify(['1 review count re-derived']), '[unit] ...and is, by rule key, when it did')
}

console.log(failures ? `\n✗ force-diff-bookkeeping: ${failures} failure(s).` : '\n✓ force-diff-bookkeeping: all checks pass.')
process.exit(failures ? 1 : 0)
