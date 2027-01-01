#!/usr/bin/env node
/**
 * Issue #158 — `dna start --force` preserves ALL hand-recorded provenance, and prints a
 * diff of what it did change.
 *
 * Before this, #139's preservation rule was scoped to `from: "dna allow"` alone, on the
 * assumption that any other non-`code` provenance came from a configured `provenanceSeed`
 * and would therefore be re-derived. A team that hand-records `from: figma` / `from:
 * design` with an `at` and a `reason` — and has no seed file at all — had those entries
 * silently wiped by `--force`: the design law's sharpest case, a destructive write with
 * no re-run (`packages/dna/CLAUDE.md`).
 *
 * Covers:
 *   1. A hand-written `from: figma` entry, no seed, survives `--force` with value and
 *      provenance intact — on each of the four axes (palette / type / radius / spacing).
 *   2. An entry whose `from` was hand-changed to `design` survives the same way.
 *   3. A preserved entry the fresh scan no longer observes survives ANNOTATED with
 *      `adopted, no longer observed in source — delete if obsolete`, never dropped.
 *   4. A seed-governed entry is still RE-DERIVED from the live seed file, not frozen —
 *      the guarantee radius-modeling.test.mjs's `[force-provenance]` block protects,
 *      restated here for a hand-authored `from` on the same entry.
 *   5. A fresh code-derived entry colliding by name with a preserved one is suppressed
 *      (no duplicate YAML key).
 *   6. A plain `from: code` entry is re-derived (nothing is over-preserved).
 *   7. The diff: added / removed / value-changed / provenance-changed, per axis; an
 *      unchanged re-extraction prints an explicit "identity unchanged"; two `--force`
 *      runs in a row are idempotent (second diff empty, file byte-identical).
 *   8. A project with only `from: code` entries and no seed is byte-identical across
 *      `--force` — this change is invisible where nothing was hand-recorded.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, identityDiff, formatIdentityDiff, DIFF_AXES } from '../core/index.mjs'
import { parseIdentityText } from '../core/identity.mjs'

async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nforce-preserves-provenance (issue #158) — `dna start --force` keeps every hand-recorded provenance and reports what changed')

function mktmp(name, extraConfig = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-force-prov-${name}-`))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({
    includePaths: ['components', 'styles'],
    tokenSources: ['styles/**/*.css'],
    ...extraConfig,
  }))
  return tmp
}

const SOURCE_CSS = `
:root { --brand-blue: #1155ff; }
.card { border-radius: 6px; padding: 12px; font-size: 14px; }
.panel { border-radius: 6px; padding: 12px; font-size: 14px; }
`

// ---------------------------------------------------------------------------
// 1-3, 5-7. The main journey: hand-record provenance on all four axes, re-force.
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('hand-edits')
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), SOURCE_CSS)
  await capture(() => runStart({ root: tmp }))
  const idPath = path.join(tmp, '.dna/identity.yaml')
  const before = fs.readFileSync(idPath, 'utf8')
  expect(/brand-blue/.test(before), '[setup] first `dna start` extracted the declared palette entry')

  // Hand-edit: one `from: figma` entry per axis, PLUS an existing entry re-attributed to
  // `design`. None of these is covered by any seed (this project has no seed file).
  const lines = before.split('\n')
  const out = []
  for (const l of lines) {
    out.push(l)
    if (l === 'palette:') out.push('  figma-pink: { value: "#ff00aa", from: figma, at: 2026-08-01, reason: "Figma brand token, not yet in code" }')
    if (l === '  type:') out.push('    figma-type-19: { value: "19", from: figma, at: 2026-08-01, reason: "Figma text style" }')
    if (l === '  radius:') out.push('    figma-radius-11: { value: "11", from: figma, at: 2026-08-01, reason: "Figma corner token" }')
  }
  // spacing provenance lives in spacingScaleAdopted (the bare spacingScale array has no
  // room for per-value from/at/reason) — append it under `scales:`, same shape dna writes.
  const withSpacing = out.join('\n').replace(/^ {2}spacing: .*$/m, (m) => `${m}\n  spacingScaleAdopted:\n    spacing-17: { value: "17", from: figma, at: 2026-08-01, reason: "Figma spacing token" }`)
  // re-attribute a real, still-observed code-derived entry to `design`
  const hand = withSpacing.replace(/^( {2}brand-blue: \{ value: "[^"]*")(.*?), from: code, at: [\d-]+ \}(.*)$/m,
    (_m, head, extra, tail) => `${head}${extra}, from: design, at: 2026-08-02, reason: "locked with design" }${tail}`)
  expect(/from: design/.test(hand), '[setup] hand-edit re-attributed brand-blue to from: design')
  fs.writeFileSync(idPath, hand)

  const { out: log1 } = await capture(() => runStart({ root: tmp, force: true }))
  const after = fs.readFileSync(idPath, 'utf8')

  // 1. each hand-written figma entry survives, value + provenance
  for (const [axis, name, value] of [['palette', 'figma-pink', '#ff00aa'], ['type', 'figma-type-19', '19'], ['radius', 'figma-radius-11', '11'], ['spacing', 'spacing-17', '17']]) {
    const re = new RegExp(`${name}: \\{ value: "${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}", from: "figma", at: 2026-08-01, reason: "Figma [^"]*" \\}`)
    expect(re.test(after), `[preserve] ${axis}: hand-written \`from: figma\` entry ${name} survives --force with value and full provenance (got: ${after.match(new RegExp(name + ':.*'))?.[0] ?? 'ABSENT'})`)
  }
  // 3. none of them is observed in source → each annotated, never silently kept as fresh
  // Issue #201 reworded ADOPTED_NOTE — the old text ("no longer observed in source —
  // delete if obsolete") asserted a conclusion the static scan cannot support. The
  // behaviour under test here is unchanged: every preserved-but-unobserved entry is
  // annotated, on all four axes. Only the sentence it is annotated with moved.
  expect((after.match(/adopted; not seen by the static scan/g) || []).length >= 4,
    '[preserve] every preserved-but-unobserved entry is annotated `adopted; not seen by the static scan (may be used from data or dynamically) — delete only if obsolete`, on all four axes')

  // 2. the re-attributed, still-observed entry survives too
  expect(/brand-blue: \{ value: "#1155ff".*from: "design", at: 2026-08-02, reason: "locked with design" \}/.test(after),
    `[preserve] an existing entry hand-changed to \`from: design\` survives --force (got: ${after.match(/brand-blue:.*/)?.[0]})`)
  // 5. ...and does not appear twice: the fresh code-derived entry of the same name is suppressed
  expect((after.match(/^ {2}brand-blue:/gm) || []).length === 1,
    '[collide] the fresh code-derived entry colliding by name with a preserved one is suppressed — no duplicate YAML key')
  expect(!/brand-blue.*from: code/.test(after), '[collide] the preserved entry wins; the code-derived rendering is gone')

  // 6. a plain `from: code` entry is still re-derived
  expect(/radius-6: \{ value: "6", from: code/.test(after), '[re-derive] a plain `from: code` entry is re-derived from the fresh scan, unchanged behaviour')

  // 7. diff printed, and it names the real changes
  expect(/identity diff \(--force re-extraction\)/.test(log1), '[diff] --force prints an identity diff')
  expect(/^ {4}[\w.]+: (unchanged|\d+ added, \d+ removed, \d+ value changed, \d+ value reformatted, \d+ provenance changed, \d+ annotation changed)$/m.test(log1),
    `[diff] every axis gets a line — per-category counts, or an explicit "unchanged" (got:\n${log1})`)
  // Issue #201 added `families` as a fifth diffed axis (its `allowed` items now carry
  // preservable hand-written comments, so an item added, dropped or stripped of its note
  // must be reported like any other entry) and `annotation changed` as a fifth category.
  // Issue #217 replaced the hard-coded count with the differ's OWN axis set, and added
  // `value reformatted` as a sixth category. A literal "there are five axes" is the shape
  // of assertion that let five of the writer's ten blocks go undiffed for two releases:
  // it passes just as happily when an axis is missing as when one is present.
  const expectedAxes = DIFF_AXES.length
  expect((log1.match(/^ {4}[\w.]+: /gm) || []).length === expectedAxes,
    `[diff] every axis the differ knows gets a line, none omitted (expected ${expectedAxes}, got ${(log1.match(/^ {4}[\w.]+: /gm) || []).length})`)
  // brand-blue's provenance changed relative to the file on disk? No — the hand edit was
  // already on disk before this run, so the diff should be near-empty; what it must NOT
  // do is report the preserved entries as removed.
  expect(!/- figma-pink/.test(log1), '[diff] a preserved entry is never reported as removed')

  // idempotency
  const { out: log2 } = await capture(() => runStart({ root: tmp, force: true }))
  const after2 = fs.readFileSync(idPath, 'utf8')
  expect(after2 === after, '[idempotent] a second --force writes a byte-identical identity.yaml')
  expect(/identity unchanged/.test(log2), `[idempotent] the second --force prints an explicit "identity unchanged" (got: ${log2.split('\n').find((l) => /identity (diff|unchanged)/.test(l))})`)
  expect(!/identity diff/.test(log2), '[idempotent] no diff body is printed when nothing changed')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// 4. A seed-governed entry is re-derived from the LIVE seed, never frozen.
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('seed-governed', { provenanceSeed: 'seed.jsonl' })
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), SOURCE_CSS)
  fs.writeFileSync(path.join(tmp, 'seed.jsonl'), JSON.stringify({
    rule: 'scales.radius.radius-6', from: 'design', at: '2025-06-01', reason: 'first reason',
  }) + '\n')
  await capture(() => runStart({ root: tmp }))
  const idPath = path.join(tmp, '.dna/identity.yaml')
  expect(/radius-6: \{ value: "6", from: design, at: 2025-06-01, reason: "first reason" \}/.test(fs.readFileSync(idPath, 'utf8')),
    '[seed] first extraction stamps the seed provenance (from: design) on radius-6')

  // Edit the seed. The entry on disk now reads `from: design` — a non-code provenance —
  // so the preservation predicate must NOT freeze it: a live seed rule governs it, and
  // the seed file stays the source of truth.
  fs.writeFileSync(path.join(tmp, 'seed.jsonl'), JSON.stringify({
    rule: 'scales.radius.radius-6', from: 'design', at: '2026-01-15', reason: 'second reason',
  }) + '\n')
  await capture(() => runStart({ root: tmp, force: true }))
  const after = fs.readFileSync(idPath, 'utf8')
  expect(/radius-6: \{ value: "6", from: design, at: 2026-01-15, reason: "second reason" \}/.test(after),
    `[seed] a seed-governed entry tracks edits to the seed file across --force — re-derived, never frozen (got: ${after.match(/radius-6:.*/)?.[0]})`)
  expect(!/adopted, no longer observed/.test(after.match(/radius-6:.*/)?.[0] ?? ''),
    '[seed] a seed-governed entry is not treated as adopted')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// 8. A project with only `from: code` entries and no seed: --force is byte-identical.
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('no-hand-edits')
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), SOURCE_CSS)
  await capture(() => runStart({ root: tmp }))
  const idPath = path.join(tmp, '.dna/identity.yaml')
  const before = fs.readFileSync(idPath, 'utf8')
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  const after = fs.readFileSync(idPath, 'utf8')
  // Every recorded ENTRY — value and provenance — is byte-identical. This used to be
  // compared with review annotations stripped, because `--force` could not re-derive a
  // `scales.type` step's `# seen N×` count (start re-used model.mjs's fold of the
  // identity's own type entries); since #240 the type scale is re-derived from source, so
  // the whole file is byte-identical too.
  const entriesOnly = (s) => s.split('\n').map((l) => l.replace(/\s+#.*$/, '')).join('\n')
  expect(entriesOnly(after) === entriesOnly(before), '[no-op-case] a project with only `from: code` entries and no seed gets byte-identical identity entries across --force')
  expect(after === before, '[no-op-case] ...and a byte-identical file, review counts included (#240)')
  expect(/identity unchanged/.test(out), '[no-op-case] and is told so explicitly, rather than shown nothing')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// 7 (unit). The diff itself, over synthetic before/after identity text.
// ---------------------------------------------------------------------------
{
  const A = [
    'palette:',
    '  a: { value: "#000000", from: code, at: 2026-01-01 }',
    '  b: { value: "#111111", from: code, at: 2026-01-01 }',
    '  gone: { value: "#222222", from: code, at: 2026-01-01 }',
    'scales:',
    '  spacing: { value: "4", from: code, at: 2026-01-01 }',
    '',
  ].join('\n')
  const B = [
    'palette:',
    '  a: { value: "#000000", from: code, at: 2026-01-01 }',
    '  b: { value: "#999999", from: code, at: 2026-01-01 }',
    '  c: { value: "#333333", from: "figma", at: 2026-08-01, reason: "new" }',
    'scales:',
    '  spacing: { value: "8", from: code, at: 2026-01-01 }',
    '',
  ].join('\n')
  const d = identityDiff(A, B)
  expect(d.changed === true, '[diff-unit] a real change is reported as changed')
  expect(d.axes.palette.added.length === 1 && d.axes.palette.added[0].name === 'c', '[diff-unit] added entry detected')
  expect(d.axes.palette.removed.length === 1 && d.axes.palette.removed[0].name === 'gone', '[diff-unit] removed entry detected')
  expect(d.axes.palette.valueChanged.length === 1 && d.axes.palette.valueChanged[0].name === 'b', '[diff-unit] value change detected')
  expect(d.axes.spacing.valueChanged.some((e) => e.name === 'grid'), '[diff-unit] the spacing grid value change is detected on the spacing axis')
  expect(d.axes.type.added.length === 0 && d.axes.radius.added.length === 0, '[diff-unit] untouched axes report nothing')
  const rendered = formatIdentityDiff(d).join('\n')
  expect(/type: unchanged/.test(rendered) && /\+ c: #333333/.test(rendered) && /- gone: #222222/.test(rendered) && /~ b: value #111111 → #999999/.test(rendered),
    `[diff-unit] rendering names each category readably (got:\n${rendered}\n)`)

  // provenance-only change
  const C = B.replace('a: { value: "#000000", from: code, at: 2026-01-01 }', 'a: { value: "#000000", from: "design", at: 2026-09-01 }')
  const d2 = identityDiff(B, C)
  expect(d2.axes.palette.provenanceChanged.length === 1 && d2.axes.palette.provenanceChanged[0].name === 'a' && d2.axes.palette.valueChanged.length === 0,
    '[diff-unit] a provenance-only change is reported as provenance-changed, not value-changed')

  const same = identityDiff(A, A)
  expect(same.changed === false && same.total === 0, '[diff-unit] identical identities diff to nothing')
  expect(/identity unchanged/.test(formatIdentityDiff(same).join('\n')), '[diff-unit] and render as an explicit "identity unchanged", never silence')

  // long-list capping
  const many = ['palette:', ...Array.from({ length: 20 }, (_, i) => `  x${i}: { value: "#00000${i % 10}", from: code, at: 2026-01-01 }`), ''].join('\n')
  const dCap = identityDiff('palette:\n', many)
  expect(/… and 12 more/.test(formatIdentityDiff(dCap).join('\n')), '[diff-unit] a long list is capped with "… and N more"')
}

// ---------------------------------------------------------------------------
// 9. Field-boundary regression (review round 1). Every provenance field used to be
// located by a regex run against the whole raw line from column 0, so an entry KEY
// ending in `at`/`from`/`reason`/`tier`/`resolves` was matched as that field and the
// capture ran to the first `,`/`}` — harvesting `{ value: "#abcdef"` as the recorded
// date. Inert on base (a mis-parsed entry was just re-derived); with #158 routing every
// non-`code` entry through `adoptedProvLine`, the invented text gets WRITTEN into the
// hand-maintained file, destroying the real `at` and emitting unbalanced braces.
// ---------------------------------------------------------------------------
const BOUNDARY_NAMES = [
  ['blue-flat', 'a key ending in `at`'],
  ['ink-wayfrom', 'a key ending in `from`'],
  ['accent-forreason', 'a key ending in `reason`'],
  ['surface-outertier', 'a key ending in `tier`'],
  ['edge-thatresolves', 'a key ending in `resolves`'],
  ['muted-value', 'a key ending in `value`'],
]
{
  // 9a. direct parser unit case — no file, no scan
  const text = ['palette:', ...BOUNDARY_NAMES.map(([n], i) => `  ${n}: { value: "#abcde${i}", from: figma, at: 2026-08-01, reason: "brand ${n}" }`), ''].join('\n')
  const parsed = parseIdentityText(text)
  for (const [name, why] of BOUNDARY_NAMES) {
    const e = parsed.palette[name]
    expect(e?.from === 'figma' && e?.at === '2026-08-01' && e?.reason === `brand ${name}`,
      `[boundary-unit] ${why} (${name}) parses its OWN fields, never the entry key (got ${JSON.stringify(e)})`)
  }
  expect(parsed.palette['blue-flat']?.value === '#abcde0', '[boundary-unit] and the value is not harvested into another field')
  // a value that itself contains the text of a field name must not be re-split
  const tricky = parseIdentityText('palette:\n  x: { value: "#001122", from: figma, at: 2026-08-01, reason: "at: not a field, from: neither" }\n')
  expect(tricky.palette.x?.at === '2026-08-01' && tricky.palette.x?.reason === 'at: not a field, from: neither',
    `[boundary-unit] field-name text inside a QUOTED value is not treated as a field (got ${JSON.stringify(tricky.palette.x)})`)
}
{
  // 9b. the real write path: each such entry must round-trip byte-for-byte through --force
  const tmp = mktmp('field-boundary')
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), SOURCE_CSS)
  await capture(() => runStart({ root: tmp }))
  const idPath = path.join(tmp, '.dna/identity.yaml')
  const seeded = fs.readFileSync(idPath, 'utf8').replace('palette:', ['palette:',
    ...BOUNDARY_NAMES.map(([n], i) => `  ${n}: { value: "#abcde${i}", from: figma, at: 2026-08-01, reason: "brand ${n}" }`)].join('\n'))
  fs.writeFileSync(idPath, seeded)
  await capture(() => runStart({ root: tmp, force: true }))
  const after = fs.readFileSync(idPath, 'utf8')
  BOUNDARY_NAMES.forEach(([name, why], i) => {
    const line = after.match(new RegExp(`^ {2}${name}: .*$`, 'm'))?.[0] ?? 'ABSENT'
    expect(new RegExp(`^ {2}${name}: \\{ value: "#abcde${i}", from: "figma", at: 2026-08-01, reason: "brand ${name}" \\}`).test(line),
      `[boundary-write] ${why} (${name}) survives --force with value and provenance intact (got: ${line})`)
    expect((line.match(/\{/g) || []).length === (line.match(/\}/g) || []).length,
      `[boundary-write] ${name}'s rendered line has balanced braces`)
  })
  // anchored to a real field boundary — `blue-flat: { value:` legitimately CONTAINS the
  // text `at: { value:`, which is the whole point of the defect being fixed.
  expect(!/, (at|from|reason|tier|resolves): \{/.test(after), '[boundary-write] no entry has a value harvested into a provenance field — the round-1 defect, gone')

  // 9c. and it is still idempotent with these entries present
  const { out: log2 } = await capture(() => runStart({ root: tmp, force: true }))
  expect(fs.readFileSync(idPath, 'utf8') === after, '[boundary-write] a second --force is byte-identical with boundary-named entries present')
  expect(/identity unchanged/.test(log2), '[boundary-write] and reports "identity unchanged"')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures === 0 ? '\n✓ all force-preserves-provenance checks passed' : `\n✗ ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
