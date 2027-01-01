#!/usr/bin/env node
/**
 * Issue #250 — `dna allow` honours `--as` on every axis, `dna start --force` after a
 * `dna allow` never warns that a note "may have been dropped" when nothing was, and a
 * declared name an adopted entry shadows is reported instead of vanishing.
 *
 * Covers:
 *   1. `--as` on type / radius / color / spacing: the entry is written under the chosen
 *      name (spacing used to write `step-<px>` and say nothing). A name that already
 *      holds a different value is refused with nothing written, on every axis. A run that
 *      writes nothing says the name was not applied. The spacing name reaches
 *      `dna resolve`, `prefer-token-class` and the covered-value record; the generated
 *      `step-<px>` label does not become a token name.
 *   2. start → allow → `--force`, per axis: "identity unchanged" or a real diff, never
 *      the dropped-note warning, and `dna allow` wrote the entry exactly where `--force`
 *      renders it. A file in an older `dna allow` layout, a hand-added entry out of
 *      writer order, a re-quoted entry and a stray blank line are each reported as
 *      re-formatted. A real loss is still reported — alone, beside a re-format, on a line
 *      that also moved, and for a dropped field — and since #259 by line number and text;
 *      a hand comment on a block header is carried.
 *   3. A declared palette / type name an adopted entry also holds: the adopted entry is
 *      still the one written, and the run names the declared one with both values — in
 *      the output, on the summary line and in `structured.declaredShadowed`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runLint, runAllow, runResolve, computeIdentity, ADOPTED_NOTE } from '../core/index.mjs'
import { explainBodyDifference } from '../core/start.mjs'

let failures = 0
// The `(got …)` tail is evidence for a failure; a pass prints the claim alone.
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg.replace(/ \(got[\s\S]*$/, '')}`) }
async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}
console.log('\nallow-force-roundtrip (issue #250) — --as on every axis, no false dropped-note warning, shadowed declared names')

const BASE_CSS = '.a{padding:12px;font-size:16px;border-radius:4px;color:#ff0000}\n.b{padding:12px;font-size:16px;border-radius:4px;color:#ff0000}\n.c{font-size:20px;border-radius:6px;color:#00ff00}\n'
function mktmp(name, css = BASE_CSS) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-250-${name}-`))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles', 'components'], tokenSources: ['styles/**/*.css'] }))
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), css)
  return tmp
}
const idOf = (tmp) => path.join(tmp, '.dna/identity.yaml')
const read = (tmp) => fs.readFileSync(idOf(tmp), 'utf8')
const write = (tmp, text) => fs.writeFileSync(idOf(tmp), text)
const decisionsOf = (tmp) => { const p = path.join(tmp, '.dna/decisions.jsonl'); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '' }
const start = (tmp) => capture(() => runStart({ root: tmp }))
const force = async (tmp) => (await capture(() => runStart({ root: tmp, force: true }))).out
const allow = async (tmp, axis, valueArg, as, why = 'deliberate') => (await capture(() => runAllow({ everywhere: true, root: tmp, axis, valueArg, as, why }))).ret
const DROPPED = /a note that was not recognised as a comment may have been dropped/
const DIFFERS = /lines? differs? from the file on disk/
const stripAdoptedNote = (text) => text.split(`   # ${ADOPTED_NOTE}`).join('')
// Names of the entry lines in a block, in file order. `key` is `palette` or a `scales.*` key.
function names(text, key) {
  const lines = text.split('\n')
  const top = key === 'palette'
  const i = lines.findIndex((l) => (top ? l === 'palette:' : l.startsWith(`  ${key}:`)))
  if (i === -1) return []
  const re = top ? /^ {2}\S/ : /^ {4}\S/
  const out = []
  for (let j = i + 1; j < lines.length && re.test(lines[j]); j++) if (!lines[j].trimStart().startsWith('#')) out.push(lines[j].trim().split(':')[0])
  return out
}
const lineOf = (text, name) => text.split('\n').find((l) => l.trim().startsWith(name + ':')) ?? ''
const lineNoOf = (text, name) => text.split('\n').findIndex((l) => l.trim().startsWith(name + ':')) + 1

// The four axes: the block the adopted entry lands in, a value nothing in BASE_CSS uses,
// and a second unused value for the collision / ordering cases.
const AXES = [
  { axis: 'type', block: 'type', rule: 'scales.type', v: '13', v2: '15', v3: '17' },
  { axis: 'radius', block: 'radius', rule: 'scales.radius', v: '7', v2: '9', v3: '11' },
  { axis: 'color', block: 'palette', rule: 'palette', v: '#123456', v2: '#654321', v3: '#abcdef' },
  { axis: 'spacing', block: 'spacingScaleAdopted', rule: 'scales.spacingScaleAdopted', v: '14', v2: '18', v3: '22' },
]

// ---------------------------------------------------------------------------
// 1. `--as` is honoured on every axis.
// ---------------------------------------------------------------------------
for (const { axis, block, rule, v, v2 } of AXES) {
  const tmp = mktmp(`as-${axis}`)
  await start(tmp)
  const r = await allow(tmp, axis, v, 'chosen')
  expect(r.code === 0 && r.status === 'pass', `[as:${axis}] \`dna allow ${axis} ${v} --as chosen\` succeeds (got ${r.message})`)
  expect(names(read(tmp), block).includes('chosen') && lineOf(read(tmp), 'chosen').includes(`value: "${v}"`) && lineOf(read(tmp), 'chosen').includes('from: "dna allow"'),
    `[as:${axis}] the entry is written as ${rule}.chosen (got ${names(read(tmp), block)})`)
  expect(r.message.includes(`${rule}.chosen`), `[as:${axis}] ...and the command says which name it wrote (got ${r.message.split('\n')[0]})`)

  // a name that already holds a DIFFERENT value is refused, and nothing is written
  const before = read(tmp), ledger = decisionsOf(tmp)
  const clash = await allow(tmp, axis, v2, 'chosen')
  expect(clash.code === 1 && clash.status === 'error' && new RegExp(`${rule.replace(/\./g, '\\.')} already has an entry named "chosen" with a different value`).test(clash.message),
    `[as:${axis}] a second value under the same --as name is refused by name (got ${clash.message})`)
  expect(read(tmp) === before && decisionsOf(tmp) === ledger, `[as:${axis}] ...with identity.yaml and decisions.jsonl byte-unchanged`)

  // a run that writes nothing says the requested name was not applied
  const again = await allow(tmp, axis, v, 'other-name')
  expect(again.status === 'no-op' && /--as "other-name" was not applied/.test(again.message) && /"chosen"/.test(again.message),
    `[as:${axis}] an already-legal value: no entry written, and --as is reported as not applied, naming the holder (got ${again.message})`)
  expect(read(tmp) === before, `[as:${axis}] ...and the file is untouched`)
  const same = await allow(tmp, axis, v, 'chosen')
  expect(same.status === 'no-op' && !/was not applied/.test(same.message), `[as:${axis}] the same name again is a plain no-op with no "not applied" line`)

  // an invalid name is rejected before anything is written
  const bad = await allow(tmp, axis, v2, 'not a name')
  expect(bad.code === 1 && /is not a valid name/.test(bad.message) && read(tmp) === before, `[as:${axis}] an invalid --as is rejected, nothing written`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// spacing: the default label, and what the name feeds downstream
{
  const tmp = mktmp('as-spacing-downstream')
  fs.writeFileSync(path.join(tmp, 'components/Card.tsx'), 'export function Card() {\n  return <div className="p-[14px] m-[18px]">Card</div>\n}\n')
  await start(tmp)
  const named = await allow(tmp, 'spacing', '14', 'gutter')
  const unnamed = await allow(tmp, 'spacing', '18')
  expect(named.code === 0 && unnamed.code === 0, '[as:spacing] setup: one named and one unnamed spacing adoption')
  expect(JSON.stringify(names(read(tmp), 'spacingScaleAdopted')) === '["gutter","step-18"]' && !names(read(tmp), 'spacingScaleAdopted').includes('step-14'),
    `[as:spacing] --as gutter is written as gutter, not step-14; no --as still writes step-<px> (got ${names(read(tmp), 'spacingScaleAdopted')})`)
  expect(/spacingScale: \[14, 18\]/.test(read(tmp)), '[as:spacing] both values are in the enforced spacingScale array')

  const res = await runResolve({ root: tmp, value: '14px' })
  expect(res.status === 'resolved' && res.matches.some((m) => m.axis === 'spacing' && m.token === 'gutter'), `[as:spacing] dna resolve 14px names the token gutter (got ${JSON.stringify(res.matches)})`)
  const resDefault = await runResolve({ root: tmp, value: '18px' })
  expect(resDefault.matches.some((m) => m.axis === 'spacing' && m.token === null), `[as:spacing] ...while the generated step-18 label is not handed back as a token name (got ${JSON.stringify(resDefault.matches)})`)

  const lint = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/p-\[14px\] → use your "gutter" spacing step \(14px\) instead of the arbitrary class/.test(lint.out), `[as:spacing] prefer-token-class names the gutter step (got:\n${lint.out})`)
  expect(/m-\[18px\] → use your 18px spacing step instead of the arbitrary class/.test(lint.out), '[as:spacing] ...and an unnamed step keeps the px-only wording')

  const draft = await computeIdentity({ root: tmp, force: true })
  expect(JSON.stringify(draft.structured.spacingObservedCovered) === '[{"value":14,"coveredBy":"adopted","name":"gutter"},{"value":18,"coveredBy":"adopted","name":"step-18"}]',
    `[as:spacing] the covered-value record names the entry by its real name (got ${JSON.stringify(draft.structured.spacingObservedCovered)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// 2a. start → allow → --force, on every axis.
// ---------------------------------------------------------------------------
for (const { axis, block, v, v2, v3 } of AXES) {
  const tmp = mktmp(`force-${axis}`)
  await start(tmp)
  // three adoptions, deliberately NOT in the order the writer sorts them
  await allow(tmp, axis, v, 'zeta')
  await allow(tmp, axis, v2, 'alpha')
  await allow(tmp, axis, v3, 'mid')
  const afterAllow = read(tmp)
  const adoptedOrder = names(afterAllow, block).filter((n) => ['alpha', 'mid', 'zeta'].includes(n))
  expect(JSON.stringify(adoptedOrder) === '["alpha","mid","zeta"]', `[force:${axis}] dna allow writes adopted entries in the writer's order (got ${adoptedOrder})`)
  const out = await force(tmp)
  expect(/identity unchanged/.test(out) && !DROPPED.test(out) && !DIFFERS.test(out) && !/identity rewritten/.test(out),
    `[force:${axis}] --force straight after dna allow prints "identity unchanged", never the dropped-note warning (got:\n${out})`)
  expect(!/re-formatted/.test(out), `[force:${axis}] ...and nothing had to be re-formatted: the entry was already where --force puts it (got:\n${out})`)
  // the ONLY thing --force adds is the "not seen by the static scan" note on the adoptions
  expect(stripAdoptedNote(read(tmp)) === afterAllow, `[force:${axis}] the file --force writes is byte-for-byte what dna allow wrote, plus the adopted note`)
  const settled = read(tmp)
  const out2 = await force(tmp)
  expect(/identity unchanged — this re-extraction reproduced the previous identity\.yaml exactly/.test(out2) && read(tmp) === settled, `[force:${axis}] a second --force is a byte-identical fixed point`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// spacing: the array and the adopted block sit right under `spacing:`, where start writes them
{
  const tmp = mktmp('force-spacing-position')
  await start(tmp)
  await allow(tmp, 'spacing', '14', 'gutter')
  const lines = read(tmp).split('\n')
  const i = lines.findIndex((l) => l.startsWith('  spacing: {'))
  expect(lines[i + 1] === '  spacingScale: [14]' && lines[i + 2].startsWith('  spacingScaleAdopted:') && lines[i + 3].startsWith('    gutter: {'),
    `[force:spacing] spacingScale and spacingScaleAdopted are written directly under the spacing grid line (got ${JSON.stringify(lines.slice(i, i + 4))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// an adopted value that IS in source: a real diff (the covered observed entry goes), still no warning
{
  const tmp = mktmp('force-real-diff')
  await start(tmp)
  await allow(tmp, 'spacing', '12', 'gutter')
  const out = await force(tmp)
  expect(/identity diff \(--force re-extraction\)/.test(out) && /- spacing-12: 12\b/.test(out) && !DROPPED.test(out) && !DIFFERS.test(out),
    `[force:real-diff] adopting a value that is in use produces a real, named diff and no dropped-note warning (got:\n${out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// control: no dna allow, no hand edit → the exact "unchanged" sentence, byte-identical
{
  const tmp = mktmp('force-control')
  await start(tmp)
  const before = read(tmp)
  const out = await force(tmp)
  expect(/identity unchanged — this re-extraction reproduced the previous identity\.yaml exactly \(0 entries added, removed, re-valued, re-attributed or re-annotated\)/.test(out) && read(tmp) === before && !/re-formatted/.test(out),
    `[force:control] an untouched identity reports exactly what it always did (got:\n${out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// 2b. The byte-level fallback: a re-format is reported as a re-format.
// ---------------------------------------------------------------------------
// Insert lines right after the first line matching `at`.
function insertAfter(tmp, at, ...added) {
  const lines = read(tmp).split('\n')
  const i = lines.findIndex((l) => (at instanceof RegExp ? at.test(l) : l === at))
  lines.splice(i + 1, 0, ...added)
  write(tmp, lines.join('\n'))
}

// a file laid out the way dna allow spacing wrote it before #250: both blocks at the END of `scales:`
{
  const tmp = mktmp('legacy-layout')
  await start(tmp)
  await allow(tmp, 'spacing', '14', 'gutter')
  const lines = read(tmp).split('\n')
  const i = lines.findIndex((l) => l.startsWith('  spacingScale:'))
  const moved = lines.splice(i, 3)
  lines.splice(lines.indexOf('families:'), 0, ...moved)
  write(tmp, lines.join('\n'))
  const out = await force(tmp)
  expect(/identity unchanged \(3 lines re-formatted \(3 re-ordered\), no content change; 1 review count re-derived\)/.test(out),
    `[reformat] a pre-#250 dna allow layout is put back in writer order and reported as 3 re-ordered lines (got:\n${out})`)
  expect(!DROPPED.test(out) && !DIFFERS.test(out), '[reformat] ...with no dropped-note warning')
  const fixed = read(tmp).split('\n')
  const j = fixed.findIndex((l) => l.startsWith('  spacing: {'))
  expect(fixed[j + 1] === '  spacingScale: [14]' && fixed[j + 3].startsWith('    gutter: {'), '[reformat] ...and the entry itself is intact in its new place')
  expect(/identity unchanged — this re-extraction reproduced/.test(await force(tmp)), '[reformat] the one-time re-format does not repeat')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// a hand-added entry placed out of writer order, on every named axis
{
  const tmp = mktmp('hand-order')
  await start(tmp)
  insertAfter(tmp, 'palette:', '  brand: { value: "#abcdef", from: "figma", at: 2026-01-01 }')
  insertAfter(tmp, '  type:', '    display: { value: "40", from: "design", at: 2026-01-01, reason: "hero" }')
  insertAfter(tmp, '  radius:', '    pillish: { value: "30", from: "design", at: 2026-01-01 }')
  const out = await force(tmp)
  expect(/identity unchanged \(3 lines re-formatted \(3 re-ordered\), no content change; 3 review counts re-derived\)/.test(out) && !DROPPED.test(out) && !DIFFERS.test(out),
    `[reformat] hand-added entries out of writer order (palette, type, radius) are reported as re-ordered (got:\n${out})`)
  const after = read(tmp)
  expect(lineOf(after, 'brand').includes('value: "#abcdef", from: "figma", at: 2026-01-01') && lineOf(after, 'display').includes('reason: "hero"') && lineOf(after, 'pillish').includes('value: "30"'),
    '[reformat] ...and each is still in the file with its value and provenance')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// re-quoting / re-spacing, with nothing moved
{
  const tmp = mktmp('requote')
  await start(tmp)
  const lines = read(tmp).split('\n')
  const red = lines.findIndex((l) => l.startsWith('  red: {'))
  lines[red] = lines[red].replace('from: code', 'from: "code"')
  // unquoted `from`, unquoted number, no spaces, quoted date — all the writer's own entry re-spelled
  lines.splice(lines.indexOf('scales:'), 0, '  zz: {value: "#abcdef",from: figma,   at: "2026-01-01"}')
  const step = lines.findIndex((l) => l.startsWith('    step-16: {'))
  lines[step] = lines[step].replace('value: "16"', 'value: 16')
  write(tmp, lines.join('\n'))
  const out = await force(tmp)
  expect(/identity unchanged \(2 lines re-formatted \(2 re-quoted or re-spaced\), no content change; 1 review count re-derived\)/.test(out) && !DROPPED.test(out) && !DIFFERS.test(out),
    `[reformat] from: "code", an unquoted value, and a hand-spelled from: figma entry are reported as re-quoted (got:\n${out})`)
  expect(lineOf(read(tmp), 'red').includes('from: code,') && lineOf(read(tmp), 'zz').includes('{ value: "#abcdef", from: "figma", at: 2026-01-01 }'), '[reformat] ...and are written back in the canonical spelling')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// both at once, and a stray blank line
{
  const tmp = mktmp('requote-and-move')
  await start(tmp)
  insertAfter(tmp, '  type:', '    display: {value: 40, from: design, at: 2026-01-01}', '')
  // keep it observed so no adopted note is added: the line only moves and is re-spelled
  fs.appendFileSync(path.join(tmp, 'styles/a.css'), '.d{font-size:40px}\n')
  const out = await force(tmp)
  expect(!DROPPED.test(out) && !DIFFERS.test(out), `[reformat] a line that is both moved and re-spelled raises no dropped-note warning (got:\n${out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  const tmp = mktmp('blank')
  await start(tmp)
  write(tmp, read(tmp).replace('\nscales:', '\n\nscales:'))
  const out = await force(tmp)
  expect(/identity unchanged \(1 line re-formatted \(1 blank line removed\), no content change\)/.test(out) && !DROPPED.test(out),
    `[reformat] a stray blank line is reported as a removed blank line, not as a possible dropped note (got:\n${out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// 2c. A real loss is still reported — and since #259 it is NAMED: the line number in the
//     file that was on disk and the text that was there, instead of "N lines differ … a
//     note … may have been dropped". The cases are the ones #250 pinned; what each one
//     asserts is the stronger statement. (test/force-names-dropped.test.mjs runs every
//     one of them again beside an entry change, a re-order, a re-quote, a blank line and
//     count churn.)
// ---------------------------------------------------------------------------
// `}# note` — no space before the `#`, so it is not a comment under this file's grammar
// and the writer does not carry it. This is the case the byte guard exists for (#201).
const glueNote = (tmp, name, note) => {
  const lines = read(tmp).split('\n')
  const i = lines.findIndex((l) => l.trim().startsWith(name + ':'))
  lines[i] = lines[i].split('   #')[0] + `# ${note}`
  write(tmp, lines.join('\n'))
}
const NOT_CARRIED = /not carried forward — (\d+) pieces? of text in the file on disk/
{
  const tmp = mktmp('guard-alone')
  await start(tmp)
  glueNote(tmp, 'step-16', 'keep me')
  const n = lineNoOf(read(tmp), 'step-16')
  const out = await force(tmp)
  expect(out.match(NOT_CARRIED)?.[1] === '1' && out.includes(`      - line ${n} (scales.type.step-16): text after the entry's closing brace: "# keep me" — not a comment in this file: put a space before the \`#\``),
    `[guard] a dropped \`}# note\` is named: its line on disk, its entry, its text (got:\n${out})`)
  expect(!/re-formatted/.test(out) && !/identity unchanged/.test(out) && !DROPPED.test(out) && !DIFFERS.test(out) && !read(tmp).includes('keep me'), '[guard] ...with no re-format claim, no hedge and no bare count, and the note really is gone')
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  const tmp = mktmp('guard-with-reformat')
  await start(tmp)
  glueNote(tmp, 'step-16', 'keep me')
  insertAfter(tmp, '  type:', '    display: { value: "40", from: "design", at: 2026-01-01 }')
  const n = lineNoOf(read(tmp), 'step-16')
  const out = await force(tmp)
  expect(out.match(NOT_CARRIED)?.[1] === '1' && out.includes(`      - line ${n} (scales.type.step-16): text after the entry's closing brace: "# keep me"`) && !/identity unchanged/.test(out),
    `[guard] a dropped note beside a re-ordered entry is named, as the 1 piece of text it is (got:\n${out})`)
  expect(/also rewritten, not an entry change: 1 line re-formatted \(1 re-ordered\), no content change/.test(out), '[guard] ...and the re-ordered line is stated separately, as a re-format')
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // the note is on the very line that moves: a re-order must not be able to explain it away
  const tmp = mktmp('guard-on-moved-line')
  await start(tmp)
  insertAfter(tmp, '  type:', '    display: { value: "40", from: "design", at: 2026-01-01 }# hero size')
  const n = lineNoOf(read(tmp), 'display')
  const out = await force(tmp)
  expect(out.includes(`      - line ${n} (scales.type.display): text after the entry's closing brace: "# hero size"`) && !/identity unchanged/.test(out) && !read(tmp).includes('hero size'),
    `[guard] a note glued to a line that also moved is named (got:\n${out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // a field the writer does not carry is content, not spelling
  const tmp = mktmp('guard-unknown-field')
  await start(tmp)
  insertAfter(tmp, '  type:', '    display: { value: "40", from: design, at: 2026-01-01, owner: "sam" }')
  const n = lineNoOf(read(tmp), 'display')
  const out = await force(tmp)
  expect(out.includes(`      - line ${n} (scales.type.display): a field dna does not carry: "owner: "sam""`) && !/identity unchanged/.test(out) && !read(tmp).includes('owner'),
    `[guard] an entry that lost a hand-written field: the field is named, and not passed off as re-quoted (got:\n${out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // a field written twice: the reader keeps the last, so the first is lost
  const tmp = mktmp('guard-duplicate-field')
  await start(tmp)
  const lines = read(tmp).split('\n')
  lines.splice(lines.indexOf('scales:'), 0, '  zz: { value: "#abcdef", from: "figma", at: 2026-01-01, reason: "kept-here" }')
  write(tmp, lines.join('\n'))
  await force(tmp) // settle: the entry gets its adopted note, so the next run changes nothing else
  write(tmp, read(tmp).replace('reason: "kept-here"', 'reason: "kept-nowhere", reason: "kept-here"'))
  const n = lineNoOf(read(tmp), 'zz')
  const out = await force(tmp)
  expect(out.match(NOT_CARRIED)?.[1] === '1' && out.includes(`      - line ${n} (palette.zz): the earlier copy of a field written twice: "reason: "kept-nowhere"" — the last one, "reason: "kept-here"", is the one read`) && !/identity unchanged/.test(out) && !/re-formatted/.test(out),
    `[guard] a doubled field whose first copy is lost: the lost copy is named, and which one is read (got:\n${out})`)
  expect(!read(tmp).includes('kept-nowhere') && read(tmp).includes('kept-here'), '[guard] ...the first copy really is gone, the second kept')
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // Matching is scoped to the block a line sits in. Not reachable through `runStart` (a
  // line that changes block is an entry change the parsed diff reports first), so the
  // accounting function is asked directly: the same bytes under another block are not
  // "the same line, moved".
  const entry = '    x: { value: "8", from: "design", at: 2026-01-01 }'
  const moved = explainBodyDifference(['scales:', '  type:', entry, '  radius:', '    y: { value: "2", from: code, at: 2026-01-01 }'], ['scales:', '  type:', '  radius:', '    y: { value: "2", from: code, at: 2026-01-01 }', entry])
  expect(moved.unexplained.length === 2 && moved.reordered === 0, `[guard] an identical line under a different block is unexplained, not re-ordered (got ${JSON.stringify({ unexplained: moved.unexplained.length, reordered: moved.reordered })})`)
  const within = explainBodyDifference(['scales:', '  type:', entry, '    y: { value: "2", from: code, at: 2026-01-01 }'], ['scales:', '  type:', '    y: { value: "2", from: code, at: 2026-01-01 }', entry])
  expect(within.unexplained.length === 0 && within.reordered === 1, '[guard] ...while the same move inside one block is exactly one re-ordered line')
}

// A hand comment on a line that carries no entry — a block header, a list item. Before
// #259 nothing re-emitted it: it was dropped, and these two cases pinned that the drop was
// at least warned about when the same run also re-formatted another line. It is now
// CARRIED, so what they pin is that it survives, and that the re-format beside it is
// reported as exactly that with nothing said to be lost.
{
  const tmp = mktmp('guard-header-comment-with-move')
  await start(tmp)
  write(tmp, read(tmp).replace('\n  type:\n', '\n  type:   # keep me\n'))
  insertAfter(tmp, 'palette:', '  brand: { value: "#abcdef", from: "figma", at: 2026-01-01 }')
  expect(read(tmp).includes('  type:   # keep me'), '[guard] setup: the `type:` header carries a hand comment')
  const out = await force(tmp)
  expect(read(tmp).includes('\n  type:   # keep me\n'), '[guard] a hand comment on a block header survives --force, beside a re-ordered entry')
  expect(/identity unchanged \(1 line re-formatted \(1 re-ordered\), no content change; 1 review count re-derived\)/.test(out) && !NOT_CARRIED.test(out) && !DROPPED.test(out) && !DIFFERS.test(out),
    `[guard] ...and the run reports the re-order alone: nothing dropped, nothing unexplained (got:\n${out})`)
  expect(/identity unchanged — this re-extraction reproduced/.test(await force(tmp)) && read(tmp).includes('  type:   # keep me'), '[guard] ...and a second --force is a fixed point with the comment in place')
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  const tmp = mktmp('guard-header-comment-with-blank')
  await start(tmp)
  write(tmp, read(tmp).replace('\nforbidden:\n', '\n\nforbidden:   # keep me too\n'))
  expect(read(tmp).includes('\n\nforbidden:   # keep me too\n'), '[guard] setup: a blank line, then a `forbidden:` header with a hand comment')
  const out = await force(tmp)
  expect(read(tmp).includes('\nforbidden:   # keep me too\n'), '[guard] the same on another header, beside a removed blank line: the comment survives')
  expect(/identity unchanged \(1 line re-formatted \(1 blank line removed\), no content change\)/.test(out) && !NOT_CARRIED.test(out) && !DROPPED.test(out) && !DIFFERS.test(out),
    `[guard] ...and only the blank line is reported (got:\n${out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // the accounting function directly: same code, another comment, nothing recorded by the writer
  const head = ['scales:', '  type:   # keep me', '    a: { value: "8", from: code, at: 2026-01-01 }']
  const lost = explainBodyDifference(head, ['scales:', '  type:', '    a: { value: "8", from: code, at: 2026-01-01 }'])
  expect(lost.unexplained.length === 1 && lost.requoted === 0 && lost.churn === 0,
    `[guard] same code, different comment, no writer record → exactly one unexplained line (got ${JSON.stringify({ unexplained: lost.unexplained.length, requoted: lost.requoted, churn: lost.churn })})`)
  // ...and the writer's record is scoped to the block: churn on scales.radius.a explains
  // nothing about a comment that changed on scales.type.a
  const before = ['scales:', '  type:', '    a: { value: "8", from: code, at: 2026-01-01 }   # mine', '  radius:', '    a: { value: "8", from: code, at: 2026-01-01 }   # seen 2×']
  const after = ['scales:', '  type:', '    a: { value: "8", from: code, at: 2026-01-01 }', '  radius:', '    a: { value: "8", from: code, at: 2026-01-01 }   # seen 3×']
  const cross = explainBodyDifference(before, after, { churnRules: new Set(['scales.radius.a']) })
  expect(cross.churn === 1 && cross.unexplained.length === 1 && cross.unexplained[0].before.ctx === 'scales/type',
    `[guard] a churn record for scales.radius.a does not explain a comment dropped from scales.type.a (got ${JSON.stringify({ churn: cross.churn, unexplained: cross.unexplained.map((u) => u.before?.ctx) })})`)
  const carriedCross = explainBodyDifference(before, after, { carriedRules: new Set(['scales.radius.a']) })
  expect(carriedCross.carried === 1 && carriedCross.unexplained.length === 1 && carriedCross.unexplained[0].before.ctx === 'scales/type', '[guard] ...nor does a carried-count record')
}

// ---------------------------------------------------------------------------
// 3. A declared name an adopted entry shadows is reported, with both values.
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('shadowed')
  await start(tmp)
  const control = await computeIdentity({ root: tmp, force: true })
  expect(!('declaredShadowed' in control.structured) && !/shadowed/.test(control.summaryLine), '[shadowed] control: nothing shadowed → no key, no clause')

  await allow(tmp, 'color', '#222222', 'brand')
  await allow(tmp, 'color', '#333333', 'accent')
  await allow(tmp, 'type', '18', 'font-size-lg')
  await allow(tmp, 'type', '22', 'font-size-xl')
  // the source now declares the same names: two with another value, two with the same one
  fs.appendFileSync(path.join(tmp, 'styles/a.css'), ':root{--brand:#111111;--accent:#333333;--font-size-lg:20px;--font-size-xl:22px}\n')
  const draft = await computeIdentity({ root: tmp, force: true })
  expect(JSON.stringify(draft.structured.declaredShadowed) === JSON.stringify([
    { rule: 'palette.accent', axis: 'palette', name: 'accent', declaredValue: '#333333', adoptedValue: '#333333', adoptedFrom: 'dna allow', sameValue: true },
    // #362 — a differing custom property also says where the value read is declared (`declaredAt`)
    { rule: 'palette.brand', axis: 'palette', name: 'brand', declaredValue: '#111111', adoptedValue: '#222222', adoptedFrom: 'dna allow', sameValue: false, declaredAt: { context: ':root', file: 'styles/a.css', line: 4 } },
    { rule: 'scales.type.font-size-lg', axis: 'type', name: 'font-size-lg', declaredValue: 20, adoptedValue: 18, adoptedFrom: 'dna allow', sameValue: false },
    { rule: 'scales.type.font-size-xl', axis: 'type', name: 'font-size-xl', declaredValue: 22, adoptedValue: 22, adoptedFrom: 'dna allow', sameValue: true },
  ]), `[shadowed] structured.declaredShadowed carries each shadowed name with both values (got ${JSON.stringify(draft.structured.declaredShadowed)})`)
  expect(/ · 4 declared name\(s\) shadowed by an adopted entry — see warnings/.test(draft.summaryLine), `[shadowed] ...counted on the summary line (got ${draft.summaryLine})`)

  const { out, ret } = await capture(() => runStart({ root: tmp, force: true }))
  expect(/⚠ declared name shadowed by an adopted entry: palette\.brand — declared in source as #111111 \(the value read: :root, styles\/a\.css:4\), but the identity's "brand" is an adopted entry \(from: dna allow\) holding #222222 — the declared value is NOT in the identity\./.test(out),
    `[shadowed] the run names palette.brand with the declared and the adopted value (got:\n${out})`)
  expect(/⚠ declared name shadowed by an adopted entry: scales\.type\.font-size-lg — declared in source as 20px, but the identity's "font-size-lg" is an adopted entry \(from: dna allow\) holding 18px/.test(out),
    '[shadowed] ...and scales.type.font-size-lg likewise')
  expect(/palette\.accent — declared in source as #333333 and held by an adopted entry \(from: dna allow\) with the same value/.test(out) && /scales\.type\.font-size-xl — declared in source as 22px and held by an adopted entry/.test(out),
    '[shadowed] a same-value shadow is named too, and said to be the same value')
  expect(ret.declaredShadowed?.length === 4, '[shadowed] runStart returns the records as well')
  // behaviour kept (#139): the adopted entry holds the name, once, with its own value
  const after = read(tmp)
  expect(names(after, 'palette').filter((n) => n === 'brand').length === 1 && lineOf(after, 'brand').includes('value: "#222222", from: "dna allow"') && !after.includes('#111111'),
    '[shadowed] the adopted palette entry is still the one written — the declared name is not renamed or duplicated')
  expect(names(after, 'type').filter((n) => n === 'font-size-lg').length === 1 && lineOf(after, 'font-size-lg').includes('value: "18", from: "dna allow"'),
    '[shadowed] ...and the adopted type entry likewise')
  fs.rmSync(tmp, { recursive: true, force: true })
}

if (failures) { console.log(`\n✗ allow-force-roundtrip: ${failures} failure(s).`); process.exit(1) }
console.log('\n✓ allow-force-roundtrip: all checks pass.')
