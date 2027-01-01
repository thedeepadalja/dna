#!/usr/bin/env node
/**
 * Issue #259 — after `dna start --force`, nothing a human wrote into `.dna/identity.yaml`
 * is gone without the output saying exactly what was dropped; and wherever it can be, the
 * text is carried forward instead.
 *
 * Covers:
 *   1. `intent:` — items, their trailing comments, comment lines and continuation lines
 *      under it are written back byte for byte: on a fresh identity, across `--force`,
 *      and across `dna allow` followed by `--force`. Every spelling of the key line is
 *      kept as typed.
 *   2. Hand comments on the lines that carry no entry — a block's key line, `allowed: []`,
 *      the `spacingScale` array (unchanged AND changed in the same run), a `- pattern:`
 *      item, a `history` line, and hand text appended to one of dna's own key-line notes —
 *      are carried, and the result is a fixed point. `dna allow` keeps them too.
 *   3. What is NOT carried is named with its line number in the file on disk and its
 *      text. Twelve adversarial edits, each alone and combined with an entry change, a
 *      re-order, a re-quote, a blank line, count churn, and all five at once: every one
 *      is named exactly, nothing else is, and a second `--force` reproduces the file.
 *      (#276 and #322 add two more kinds of noise: the file saved CRLF, and CR-only.)
 *   4. No false positives: the same kinds of noise with no adversarial edit report
 *      nothing as dropped and nothing as unexplained.
 *   5. A comment on a line the rewrite no longer has is named; the last-resort
 *      "N lines differ" paths print each line's number and text.
 *   6. The header wording AND its date both changing are both stated.
 *   7. The reader's own account (`unreadLines`, `fragments`, `flowLoss`) is empty on
 *      everything dna writes, and `composeKeyLineComment` is a fixed point.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runStart, runAllow, computeIdentity, parseIdentityText } from '../core/index.mjs'
import { diffPathBookkeeping, identityDiff, formatIdentityDiff, formatUnexplained, composeKeyLineComment, canonicalLineCode, IDENTITY_HEADER_LINES } from '../core/start.mjs'
import { flowLoss, parseEntryLine, splitLineComment } from '../core/identity.mjs'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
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
console.log('\nforce-names-dropped (issue #259) — hand edits are carried across --force, or named with their line and text')

const TODAY = new Date().toISOString().slice(0, 10)
const BASE_CSS = [
  ':root { --ink: #111111; --paper: #ffffff; }',
  '.a { font-size: 16px; padding: 8px; border-radius: 4px; color: var(--ink); }',
  '.b { font-size: 16px; padding: 8px; border-radius: 4px; background: var(--paper); }',
  '.c { font-size: 20px; border-radius: 6px; }',
  '.d { font-size: 99px; }',
  '',
].join('\n')
function mktmp(name, css = BASE_CSS) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-259-${name}-`))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/**/*.css'] }))
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), css)
  return tmp
}
const cssOf = (tmp) => path.join(tmp, 'styles/a.css')
const idOf = (tmp) => path.join(tmp, '.dna/identity.yaml')
const read = (tmp) => fs.readFileSync(idOf(tmp), 'utf8')
const write = (tmp, text) => fs.writeFileSync(idOf(tmp), text)
const edit = (tmp, fn) => { const before = read(tmp); const after = fn(before); if (after === before) throw new Error('fixture edit changed nothing'); write(tmp, after) }
const start = (tmp) => capture(() => runStart({ root: tmp }))
const force = async (tmp) => (await capture(() => runStart({ root: tmp, force: true }))).out
// (a line break is LF, CRLF or — the `cr` noise, #322 — a lone CR)
const lineNoOf = (text, startsWith) => text.split(/\r\n?|\n/).findIndex((l) => l.trimStart().startsWith(startsWith)) + 1
const rm = (tmp) => fs.rmSync(tmp, { recursive: true, force: true })

const EXACT = /identity unchanged — this re-extraction reproduced the previous identity\.yaml exactly/
const NOT_CARRIED = /not carried forward — (\d+) pieces? of text in the file on disk/
const UNEXPLAINED = /other lines? differ|identity rewritten|lines? differs? from the file on disk|may have been dropped/
const INTENT_NOTE = 'recorded, never enforced — add design intent here with reasons'

// ---------------------------------------------------------------------------
// 1. `intent:` round-trips.
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('intent')
  await start(tmp)
  expect(read(tmp).includes(`\nintent: []   # ${INTENT_NOTE}\n`), '[intent] fresh: `dna start` writes the empty `intent: []` line it always wrote')
  const block = [
    `intent:   # ${INTENT_NOTE}`,
    '  - "primary actions use brand green"   # decided with the brand team',
    '  # the next one is from the 2026 density review',
    '  - density: comfortable, not compact',
    '    reason: "the 16px collapse taught us to verify before judging"',
    '  - \'buttons never wrap # not a comment\'',
  ].join('\n')
  edit(tmp, (t) => t.replace(`intent: []   # ${INTENT_NOTE}`, block))
  const typed = read(tmp)
  const out = await force(tmp)
  expect(read(tmp) === typed && EXACT.test(out), `[intent] --force: a hand-written intent block (items, a trailing comment, a comment line, a continuation line) is written back byte for byte (got:\n${out})`)
  const r = (await capture(() => runAllow({ everywhere: true, root: tmp, axis: 'type', valueArg: '13', as: 'caption', why: 'deliberate' }))).ret
  expect(r.code === 0 && read(tmp).includes(block), '[intent] dna allow: the block is untouched by an adoption')
  const out2 = await force(tmp)
  expect(read(tmp).includes(block + '\n') && !NOT_CARRIED.test(out2) && !UNEXPLAINED.test(out2), `[intent] dna allow then --force: still there, and nothing is reported dropped (got:\n${out2})`)
  expect(EXACT.test(await force(tmp)), '[intent] ...and the run after that is a byte-identical fixed point')
  // a run that DOES change entries leaves the block alone as well
  fs.writeFileSync(cssOf(tmp), BASE_CSS.replace('.d { font-size: 99px; }\n', ''))
  const out3 = await force(tmp)
  expect(/- step-99: 99/.test(out3) && read(tmp).includes(block + '\n') && !NOT_CARRIED.test(out3) && !UNEXPLAINED.test(out3), `[intent] beside an entry change: the block is intact and nothing about it is reported (got:\n${out3})`)
  rm(tmp)
}
{
  // "exactly as you typed it": a blank line between intent lines (content, inside a `- |`
  // block scalar), trailing spaces, and a comment at column 0 or 1 between two items.
  const tmp = mktmp('intent-as-typed')
  await start(tmp)
  const block = [
    `intent:   # ${INTENT_NOTE}`,
    '  - |',
    '    first paragraph of a long note',
    '',
    '    second paragraph, after a blank line   ',
    '# a comment at column 0, between two items',
    '  - "trailing spaces follow"  \t ',
    ' # and one at column 1',
    '    ',
    '  - "last"',
  ].join('\n')
  edit(tmp, (t) => t.replace(`intent: []   # ${INTENT_NOTE}`, block))
  const typed = read(tmp)
  const out = await force(tmp)
  expect(read(tmp).includes('\n    first paragraph of a long note\n\n    second paragraph'), '[intent] a blank line between two intent lines is written back')
  expect(read(tmp).includes('    second paragraph, after a blank line   \n') && read(tmp).includes('  - "trailing spaces follow"  \t \n') && read(tmp).includes('\n    \n  - "last"'), '[intent] trailing whitespace is written back as typed, on an item and on a whitespace-only line')
  expect(read(tmp).includes('\n# a comment at column 0, between two items\n  - "trailing') && read(tmp).includes('\n # and one at column 1\n'), '[intent] a comment at column 0 or 1 between two items stays where it was')
  expect(read(tmp) === typed && EXACT.test(out), `[intent] ...the whole file is byte for byte what was typed (got:\n${out})`)
  // what FOLLOWS the block's last line is not in it: a blank line there is removed (and
  // reported as that), a column-0 comment there is named — with its line number
  edit(tmp, (t) => t.replace('  - "last"\n', '  - "last"\n\n# a note at the very end\n'))
  const n = lineNoOf(read(tmp), '# a note at the very end')
  const out2 = await force(tmp)
  expect(out2.includes(`    - line ${n}: comment line not carried forward (it belongs to no entry or block dna re-writes): "a note at the very end"`) && /1 blank line removed/.test(out2) && read(tmp) === typed, `[intent] a blank line and a column-0 comment AFTER the last intent line are not part of the block: removed and named, the block untouched (got:\n${out2})`)
  rm(tmp)
}
{
  // the same boundary when another section follows the block: lines between the last
  // intent line and `history:` are not intent lines
  const tmp = mktmp('intent-then-history')
  fs.writeFileSync(path.join(tmp, 'seed.jsonl'), '{"rule":"palette.ink","from":"design","at":"2026-01-01"}\n')
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/**/*.css'], provenanceSeed: 'seed.jsonl' }))
  await start(tmp)
  edit(tmp, (t) => t.replace(`intent: []   # ${INTENT_NOTE}\n`, `intent:   # ${INTENT_NOTE}\n  - "one"\n\n# about the seed below\n`))
  const n = lineNoOf(read(tmp), '# about the seed below')
  const out = await force(tmp)
  expect(out.includes(`    - line ${n}: comment line not carried forward (it belongs to no entry or block dna re-writes): "about the seed below"`) && /1 blank line removed/.test(out) && read(tmp).includes('  - "one"\nhistory:'), `[intent] a blank line and a column-0 comment between the last intent line and \`history:\` are not pulled into the block (got:\n${out})`)
  rm(tmp)
}
// every spelling of the key line and the list is kept as typed
for (const [name, block] of [
  ['items under `intent: []`', `intent: []   # ${INTENT_NOTE}\n  - "left the brackets in"`],
  ['an unindented list', 'intent:\n- "yaml allows the dash at column 0"\n- "second"   # with a note'],
  ['an inline list', 'intent: ["one", "two"]   # short form'],
  ['a bare key with nothing under it', `intent:   # ${INTENT_NOTE}`],
  ['hand text appended to the generated note', `intent: []   # ${INTENT_NOTE} — see docs/design.md`],
  ['a hand note in place of the generated one', 'intent:   # ours\n  - "x"'],
]) {
  const tmp = mktmp('intent-form')
  await start(tmp)
  edit(tmp, (t) => t.replace(`intent: []   # ${INTENT_NOTE}`, block))
  const out = await force(tmp)
  const kept = block.split('\n').slice(1).every((l) => read(tmp).split('\n').includes(l)) && read(tmp).includes(block.split('\n')[0].split('   #')[0])
  expect(kept && !NOT_CARRIED.test(out) && !UNEXPLAINED.test(out), `[intent] ${name}: kept, nothing reported dropped (got:\n${out}\n${read(tmp).split('\n').filter((l) => /intent|^\s*-\s*"/.test(l)).join('\n')})`)
  expect(read(tmp).includes(block.replace(/^intent:(.*?)\s+# ours$/m, `intent:$1   # ours · ${INTENT_NOTE}`).split('\n')[0]), `[intent] ${name}: the key line is what was typed (plus dna's note when it was replaced)`)
  expect(EXACT.test(await force(tmp)), `[intent] ${name}: a second --force is a fixed point`)
  rm(tmp)
}

// ---------------------------------------------------------------------------
// 2. Hand comments on lines that carry no entry are carried.
// ---------------------------------------------------------------------------
// One identity carrying a hand comment on every such line the base fixture has.
const RADIUS_NOTE = 'pill/circle idiom values — ALWAYS legal, regardless of scale membership (auto-detected: values >= 100px or %-based are never a grid step; seeded with the 3 industry-standard defaults even when unobserved)'
const CARRIED = [
  ['palette:', 'palette:   # reviewed by design 2026-09'],
  ['scales:', 'scales:   # px everywhere'],
  ['  type:', '  type:   # keep me'],
  ['  radius:', '  radius:   # two steps only'],
  [`  radiusIdioms:   # ${RADIUS_NOTE}`, `  radiusIdioms:   # ${RADIUS_NOTE} — and 2px for hairlines`],
  ['families:', 'families:   # none allowed on purpose'],
  ['  allowed: []', '  allowed: []   # keep it empty'],
  ['forbidden:', 'forbidden:   # the three below are dna\'s'],
  ['  - pattern: off-grid-spacing', '  - pattern: off-grid-spacing   # the one we care about most'],
  [`intent: []   # ${INTENT_NOTE}`, `intent:   # ${INTENT_NOTE} (owner: design)\n  - "calm, not loud"   # agreed 2026-08`],
]
const addCarried = (text) => {
  let t = text
  for (const [from, to] of CARRIED) {
    const lines = t.split('\n'), i = lines.indexOf(from)
    if (i === -1) throw new Error(`fixture: no line ${JSON.stringify(from)}`)
    lines.splice(i, 1, ...to.split('\n'))
    t = lines.join('\n')
  }
  return t
}
const carriedLines = CARRIED.flatMap(([, to]) => to.split('\n'))
// (CRLF read as LF, #276: the `crlf` noise below writes the file back with CRLF endings)
const allCarried = (text) => carriedLines.every((l) => text.replace(/\r\n?/g, '\n').split('\n').includes(l))
{
  const tmp = mktmp('carried')
  await start(tmp)
  write(tmp, addCarried(read(tmp)))
  const typed = read(tmp)
  const out = await force(tmp)
  expect(read(tmp) === typed && EXACT.test(out), `[carried] a hand comment on every key line, on \`allowed: []\`, on a \`- pattern:\` item and appended to dna's own note: --force writes the file back byte for byte (got:\n${out}\n${carriedLines.filter((l) => !read(tmp).split('\n').includes(l)).join('\n')})`)
  rm(tmp)
}
{
  // a comment in dna's own spacing, but with one space: re-spaced, reported as that, kept
  const tmp = mktmp('carried-respace')
  await start(tmp)
  edit(tmp, (t) => t.replace('\n  type:\n', '\n  type: # one space\n'))
  const out = await force(tmp)
  expect(read(tmp).includes('\n  type:   # one space\n') && /identity unchanged \(1 line re-formatted \(1 re-quoted or re-spaced\), no content change\)/.test(out), `[carried] a comment typed with one space before the \`#\` is kept and reported as re-spaced, not as a loss (got:\n${out})`)
  rm(tmp)
}
{
  // dna's own note replaced by a hand one: the hand text is kept, the note comes back
  // after it, and the diff says the line was re-composed
  const tmp = mktmp('carried-replaced')
  await start(tmp)
  edit(tmp, (t) => t.replace(`  radiusIdioms:   # ${RADIUS_NOTE}`, '  radiusIdioms:   # ours'))
  const out = await force(tmp)
  expect(read(tmp).includes(`  radiusIdioms:   # ours · ${RADIUS_NOTE}\n`), '[carried] a hand note written in place of dna\'s key-line note is kept, with the note re-attached after ` · `')
  expect(out.includes(`~ scales.radiusIdioms: comment "ours" → "ours · ${RADIUS_NOTE}"`) && !NOT_CARRIED.test(out) && !UNEXPLAINED.test(out), `[carried] ...and the diff names the re-composed line (got:\n${out})`)
  expect(EXACT.test(await force(tmp)), '[carried] ...once: the run after is a fixed point')
  rm(tmp)
}
{
  // a key line written by hand with NO note gains dna's: bookkeeping, said as such
  const tmp = mktmp('carried-gains-note')
  await start(tmp)
  edit(tmp, (t) => t.replace(`  radiusIdioms:   # ${RADIUS_NOTE}`, '  radiusIdioms:'))
  const out = await force(tmp)
  expect(/identity unchanged \(1 block note written in the current dna wording\)/.test(out) && read(tmp).includes(`  radiusIdioms:   # ${RADIUS_NOTE}\n`), `[carried] a key line that only gains dna's own note is reported as exactly that (got:\n${out})`)
  rm(tmp)
}

// The `spacingScale` array (the Lead's scope addition): a comment on it survives a run
// that leaves the array alone AND a run that changes it; `dna allow` keeps it too. The CLI
// is used so a rewritten tailwind.config.mjs is imported fresh by every command.
{
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-259-array-')))
  const dna = (...args) => { const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8' }); return r.stdout + r.stderr }
  const setTheme = (spacing) => fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), `export default { theme: { extend: { spacing: ${JSON.stringify(spacing)} } } }\n`)
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), ':root { --ink: #111111; }\n.a { color: var(--ink); }\n')
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/**/*.css', 'tailwind.config.*'] }))
  setTheme({ a: '12px', b: '28px' })
  dna('start')
  edit(tmp, (t) => t.replace('  spacingScale: [12, 28]', '  spacingScale: [12, 28]   # the two gaps the grid uses').replace('\nscales:\n', '\nscales:   # px\n').replace('\npalette:\n', '\npalette:   # ours\n'))
  const arrayLine = () => read(tmp).split('\n').find((l) => l.startsWith('  spacingScale:'))
  const same = dna('start', '--force')
  expect(arrayLine() === '  spacingScale: [12, 28]   # the two gaps the grid uses' && EXACT.test(same), `[array] a comment on the \`spacingScale\` array survives a run that leaves the array alone (got ${arrayLine()})`)
  setTheme({ a: '12px', b: '28px', c: '44px' })
  const grown = dna('start', '--force')
  expect(arrayLine() === '  spacingScale: [12, 28, 44]   # the two gaps the grid uses' && /\+ scale-44: 44/.test(grown), `[array] ...and a run that CHANGES the array: the new array is written with the comment still on it (got ${arrayLine()})`)
  expect(!NOT_CARRIED.test(grown) && !UNEXPLAINED.test(grown), `[array] ...with nothing reported dropped or unexplained (got:\n${grown})`)
  // dna allow rewrites the array line, and looks up `scales:` / `palette:` by their key lines
  const allowed = dna('allow', '--everywhere', 'spacing', '52', '--as', 'hero', '--why', 'hero gap')
  expect(/adopted/.test(allowed) && arrayLine() === '  spacingScale: [12, 28, 44, 52]   # the two gaps the grid uses', `[array] \`dna allow spacing\` adds its value to the array and leaves the comment on the line (got ${arrayLine()} / ${allowed.split('\n')[0]})`)
  const colour = dna('allow', '--everywhere', 'color', '#123456', '--as', 'brand', '--why', 'brand')
  expect(/adopted/.test(colour) && /^ {2}brand: \{ value: "#123456", from: "dna allow"/m.test(read(tmp)) && read(tmp).includes('\npalette:   # ours\n'), `[array] \`dna allow\` finds a key line that carries a comment (\`palette:   # ours\`, \`scales:   # px\`) (got ${colour.split('\n')[0]})`)
  // hand text appended to the note `dna allow` wrote on the adopted block's key line
  edit(tmp, (t) => t.replace(/^( {2}spacingScaleAdopted: {3}# .*)$/m, '$1 (ask design before removing one)'))
  const after = dna('start', '--force')
  expect(arrayLine() === '  spacingScale: [12, 28, 44, 52]   # the two gaps the grid uses' && read(tmp).includes('\nscales:   # px\n') && /^ {2}spacingScaleAdopted: {3}# spacing values adopted via .* \(ask design before removing one\)$/m.test(read(tmp)) && !NOT_CARRIED.test(after) && !UNEXPLAINED.test(after), `[array] dna allow then --force: comments intact (the array's, the key lines', and text appended to \`spacingScaleAdopted:\`'s note), nothing reported dropped (got:\n${after})`)
  expect(EXACT.test(dna('start', '--force')), '[array] ...and the next --force is a fixed point')
  rm(tmp)
}

// A `history` line's comment travels with its seed rule.
{
  const tmp = mktmp('history')
  fs.writeFileSync(path.join(tmp, 'seed.jsonl'), '{"rule":"palette.ink","from":"design","at":"2026-01-01","reason":"brand ink"}\n{"rule":"palette.paper","from":"design","at":"2026-01-01"}\n')
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/**/*.css'], provenanceSeed: 'seed.jsonl' }))
  await start(tmp)
  edit(tmp, (t) => t.replace(/^( {2}- \{"rule":"palette\.ink".*)$/m, '$1   # signed off by brand').replace('history:   # inherited provenance seed, verbatim', 'history:   # inherited provenance seed, verbatim (do not edit here)'))
  const typed = read(tmp)
  const out = await force(tmp)
  expect(read(tmp) === typed && EXACT.test(out), `[carried] a comment on a \`history\` line and hand text appended to the \`history:\` note survive (got:\n${out})`)
  rm(tmp)
}

// ---------------------------------------------------------------------------
// 3 + 4. What is not carried is named — alone and beside every kind of noise — and the
//        noise alone names nothing.
// ---------------------------------------------------------------------------
// The noise: things a `--force` run does that are NOT a loss.
const NOISE = {
  entry: { css: (c) => c.replace('.d { font-size: 99px; }\n', '') }, // step-99 removed
  churn: { css: (c) => c + '.e { font-size: 16px; }\n' }, // step-16: seen 2× → 3×
  reorder: { id: (t) => { const l = t.split('\n'); const i = l.findIndex((x) => x.startsWith('  ink:')), j = l.findIndex((x) => x.startsWith('  paper:')); [l[i], l[j]] = [l[j], l[i]]; return l.join('\n') } },
  requote: { id: (t) => t.replace(/^( {4}radius-4: \{ value: "4", )from: code/m, '$1from: "code"') },
  blank: { id: (t) => t.replace('\nscales:', '\n\nscales:') },
  // #276 — the whole file saved with CRLF line endings: read as LF, written back as CRLF,
  // never a loss. (Last in a set, so it converts every edit made before it.)
  crlf: { id: (t) => t.replace(/\n/g, '\r\n') },
  // #322 — the whole file saved with CR-only (classic Mac) line endings: read line by line
  // like LF, written back CR-only, never a loss. (Last in a set, as `crlf`.)
  cr: { id: (t) => t.replace(/\n/g, '\r') },
}
const NOISE_SETS = [[], ['entry'], ['reorder'], ['requote'], ['blank'], ['churn'], ['crlf'], ['cr'], ['entry', 'reorder', 'requote', 'blank', 'churn', 'crlf'], ['entry', 'reorder', 'requote', 'blank', 'churn', 'cr']]
const glue = (name, note) => (t) => t.replace(new RegExp(`^(\\s*${name}: \\{[^}]*\\})(\\s+#.*)?$`, 'm'), `$1# ${note}`)
const afterLine = (startsWith, ...added) => (t) => { const l = t.split('\n'); const i = l.findIndex((x) => x.startsWith(startsWith)); if (i === -1) throw new Error(`fixture: no ${startsWith}`); l.splice(i + 1, 0, ...added); return l.join('\n') }
const beforeLine = (startsWith, ...added) => (t) => { const l = t.split('\n'); const i = l.findIndex((x) => x.startsWith(startsWith)); if (i === -1) throw new Error(`fixture: no ${startsWith}`); l.splice(i, 0, ...added); return l.join('\n') }
// Each adversarial edit, and what the run must print for it: `[lineStartsWith, text]`,
// the line number being looked up in the file as it is on disk just before `--force`.
const ADVERSARIAL = [
  { name: 'text glued after `}` on an untouched entry', edit: glue('step-20', 'keep me'),
    named: [['    step-20:', '(scales.type.step-20): text after the entry\'s closing brace: "# keep me" — not a comment in this file: put a space before the `#`']] },
  { name: 'text glued after `}` on an entry the diff removes', edit: glue('step-99', 'the hero size'),
    named: [['    step-99:', '(scales.type.step-99): text after the entry\'s closing brace: "# the hero size"']] },
  { name: 'text glued after `}` on an entry whose count moves', edit: glue('step-16', 'body copy'),
    named: [['    step-16:', '(scales.type.step-16): text after the entry\'s closing brace: "# body copy"']], sameLine: 'churn' },
  { name: 'text glued after `}` on an entry that is re-ordered', edit: glue('ink', 'brand black'),
    named: [['  ink:', '(palette.ink): text after the entry\'s closing brace: "# brand black"']], sameLine: 'reorder' },
  { name: 'text glued after `}` on an entry that is re-quoted', edit: glue('radius-4', 'cards'),
    named: [['    radius-4:', '(scales.radius.radius-4): text after the entry\'s closing brace: "# cards"']], sameLine: 'requote' },
  { name: 'a field dna does not carry', edit: (t) => t.replace(/^( {4}step-20: \{[^}]*) \}/m, '$1, owner: "sam" }'),
    named: [['    step-20:', '(scales.type.step-20): a field dna does not carry: "owner: "sam""']] },
  { name: 'a field dna does not carry, with an empty value', edit: (t) => t.replace(/^( {4}step-20: \{[^}]*) \}/m, '$1, owner: }'),
    named: [['    step-20:', '(scales.type.step-20): a field dna does not carry: "owner:"']] },
  { name: 'a field written twice', edit: (t) => t.replace(/^( {4}step-20: \{[^}]*) \}/m, '$1, reason: "first thought", reason: "second thought" }'),
    named: [['    step-20:', '(scales.type.step-20): the earlier copy of a field written twice: "reason: "first thought"" — the last one, "reason: "second thought"", is the one read']],
    kept: 'reason: "second thought"' },
  { name: 'an unknown top-level block', edit: (t) => t + 'owners:\n  - sam   # design lead\n',
    named: [['owners:', ': a line dna does not read: "owners:"'], ['  - sam', ': a line dna does not read: "- sam   # design lead"']] },
  // directly under the `type:` block, where its entry used to be read as a type step
  { name: 'an unknown key under `scales:`', edit: beforeLine('  spacing:', '  lineHeight:', '    tight: { value: "1.2", from: design, at: 2026-01-01 }'),
    named: [['  lineHeight:', ': a line dna does not read: "lineHeight:"'], ['    tight:', ': a line dna does not read: "tight: { value: "1.2", from: design, at: 2026-01-01 }"']] },
  { name: 'a hand-added `forbidden` pattern', edit: afterLine('  - pattern: arbitrary-values', '  - pattern: inline-styles   # ours'),
    named: [['  - pattern: inline-styles', '(forbidden): a `forbidden` pattern dna does not write: "- pattern: inline-styles   # ours"']] },
  { name: 'an entry with no `{ value: … }` map', edit: afterLine('  type:', '    display: 40   # hero'),
    named: [['    display:', ': a line dna does not read: "display: 40   # hero"']] },
  { name: 'text after a block key', edit: (t) => t.replace('\nfamilies:\n', '\nfamilies: tailwind-only\n'),
    named: [['families:', '(families): text on the line that dna does not read: "tailwind-only"']] },
]
const applyNoise = (tmp, set) => {
  for (const n of set) if (NOISE[n].id) edit(tmp, NOISE[n].id)
  let css = BASE_CSS
  for (const n of set) if (NOISE[n].css) css = NOISE[n].css(css)
  fs.writeFileSync(cssOf(tmp), css)
}
const label = (set) => (set.length === 0 ? 'alone' : set.length === 1 ? `+ ${set[0]}` : `+ all six (${set[set.length - 1]})`)
// What each kind of noise must still be reported as, whatever else is going on. `skip` is
// the one kind an adversarial edit sits on the very line of (`sameLine`): that line is
// reported once, as the line that lost text — it no longer matches its rewritten self, so
// it is not ALSO counted as re-ordered, re-quoted or a re-derived count.
const noiseReported = (set, out, skip) => {
  const on = (kind) => set.includes(kind) && kind !== skip
  return (!on('entry') || /- step-99: 99/.test(out)) &&
    (!on('churn') || /review counts? re-derived/.test(out)) &&
    (!on('reorder') || /re-ordered/.test(out)) &&
    (!on('requote') || /re-quoted/.test(out)) &&
    (!on('blank') || /blank line removed/.test(out)) &&
    // a CRLF file is the same identity: nothing about it is reported, and it stays CRLF
    (!on('crlf') || !/line ending|\r/.test(out)) &&
    // so is a CR-only one: nothing about it is reported, and it stays CR-only
    (!on('cr') || !/line ending|\r/.test(out))
}

for (const set of NOISE_SETS) {
  // 4. the noise alone — with every carried comment in place — names nothing
  {
    const tmp = mktmp('noise')
    await start(tmp)
    write(tmp, addCarried(read(tmp)))
    applyNoise(tmp, set)
    const out = await force(tmp)
    expect(!NOT_CARRIED.test(out) && !UNEXPLAINED.test(out), `[no false positive] ${label(set).replace('alone', 'no noise')}: nothing is reported as dropped or unexplained (got:\n${out})`)
    expect(noiseReported(set, out) && allCarried(read(tmp)), `[no false positive] ${label(set).replace('alone', 'no noise')}: the noise is reported as what it is, and every carried comment is still in the file (got:\n${out})`)
    if (set.includes('cr')) expect(!read(tmp).includes('\n') && read(tmp).includes('\r'), `[no false positive] ${label(set)}: a CR-only file is written back CR-only`)
    expect(EXACT.test(await force(tmp)), `[no false positive] ${label(set).replace('alone', 'no noise')}: a second --force is a fixed point`)
    rm(tmp)
  }
  // 3. each adversarial edit beside that noise
  for (const adv of ADVERSARIAL) {
    const tmp = mktmp('adv')
    await start(tmp)
    edit(tmp, adv.edit)
    applyNoise(tmp, set)
    const disk = read(tmp)
    const out = await force(tmp)
    const wanted = adv.named.map(([at, text]) => `      - line ${lineNoOf(disk, at.trimStart())}${text.startsWith('(') ? ' ' : ''}${text}`)
    const missing = wanted.filter((w) => !out.includes(w))
    expect(missing.length === 0, `[named] ${adv.name}, ${label(set)}: named with its line on disk and its text (missing ${JSON.stringify(missing)}; got:\n${out})`)
    expect(out.match(NOT_CARRIED)?.[1] === String(adv.named.length) && !UNEXPLAINED.test(out) && !/identity unchanged/.test(out),
      `[named] ${adv.name}, ${label(set)}: exactly ${adv.named.length} piece(s) named — nothing else, no bare count, and not "identity unchanged" (got:\n${out})`)
    expect(noiseReported(set, out, adv.sameLine), `[named] ${adv.name}, ${label(set)}: the noise beside it is still reported as what it is (got:\n${out})`)
    if (adv.kept) expect(read(tmp).includes(adv.kept), `[named] ${adv.name}, ${label(set)}: the copy that is read is kept`)
    expect(EXACT.test(await force(tmp)), `[named] ${adv.name}, ${label(set)}: a second --force is a fixed point`)
    rm(tmp)
  }
}

// A re-spelling is not a loss (review round 2). Each of these was reported as "not carried
// forward" by round 1; each is the same entry written another way, and is reported as the
// re-quoted line it is.
{
  const REQUOTED = /^ {2}identity unchanged \(1 line re-formatted \(1 re-quoted or re-spaced\), no content change\)$/m
  const tmp = mktmp('requote-not-loss')
  await start(tmp)
  edit(tmp, afterLine('  paper:', '  brand: { value: "#123456", tier: semantic, resolves: "ink", from: "dna allow", at: 2026-01-01, reason: "the brand colour" }'))
  await force(tmp) // settle: the adopted entry gets its "not seen" note
  const settled = read(tmp)
  for (const [name, from, to] of [
    ['a quoted `tier`', 'tier: semantic', 'tier: "semantic"'],
    ['a field written twice with one value, quoted and unquoted', 'from: "dna allow"', 'from: "dna allow", from: dna allow'],
    ['the same for `reason`', 'reason: "the brand colour"', 'reason: "the brand colour", reason: the brand colour'],
    ['an empty KNOWN field', 'at: 2026-01-01', 'at: 2026-01-01, reason: ""'],
  ]) {
    edit(tmp, (t) => t.replace(from, to))
    const out = await force(tmp)
    expect(REQUOTED.test(out) && !NOT_CARRIED.test(out) && !UNEXPLAINED.test(out), `[re-spelling] ${name}: reported as one re-quoted line, nothing dropped (got:\n${out})`)
    expect(read(tmp) === settled, `[re-spelling] ${name}: the file is written back in dna's own spelling, with every value intact`)
  }
  rm(tmp)
}
{
  // the hint about `#` is for text that starts with one; other text after the brace gets none
  const tmp = mktmp('after-brace-hint')
  await start(tmp)
  edit(tmp, (t) => t.replace(/^( {4}step-20: \{[^}]*\})(\s+#.*)?$/m, '$1 trailing words'))
  const n = lineNoOf(read(tmp), 'step-20:')
  const out = await force(tmp)
  expect(out.split('\n').includes(`      - line ${n} (scales.type.step-20): text after the entry's closing brace: "trailing words"`), `[named] text after the brace that does not start with \`#\` is named WITHOUT the space-before-# hint (got:\n${out})`)
  rm(tmp)
}

// The older channels (#201, #217, #262) named hand text by its words alone. Each now also
// says where it was in the file on disk.
{
  const tmp = mktmp('line-numbers')
  fs.writeFileSync(path.join(tmp, 'seed.jsonl'), '{"rule":"palette.paper","from":"design","at":"2026-01-01","reason":"from the seed"}\n')
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/**/*.css'], provenanceSeed: 'seed.jsonl' }))
  await start(tmp)
  edit(tmp, (t) => t
    .replace('\npalette:\n', '\n# reviewed monthly\npalette:\n') // above the first section
    .replace('# THIS FILE IS HAND-MAINTAINED after the first `dna start`.', '# THIS FILE IS HAND-MAINTAINED (by the design guild) after the first `dna start`.') // a header line edited by hand
    .replace('\nscales:\n', '\n# between two blocks\nscales:\n') // belongs to no block
    .replace('\n  radius:\n', '\n  radius:\n    # the two radii we ship\n') // a block-lead comment…
    .replace(/^( {4}step-99: \{[^}]*\})\s+#.*$/m, '$1   # the hero size') // a note on an entry that goes
    .replace(/^( {4}step-20: \{ value: "20")/m, '$1, tier: semantic, resolves: "x"') // tier/resolves on a `from: code` type step
    .replace(/^( {2}paper: \{.*reason: )"from the seed"/m, '$1"typed here"') // a reason typed over the seed's: a hand fix (#362)
    .replace(/^( {4}- 999px)\s+#.*$/m, '$1# pills') // text glued to an idiom
    .replace(/^( {2}- \{"rule":"palette\.paper".*\})$/m, '$1# glued')) // …and to a history line
  const disk = read(tmp)
  const at = (startsWith) => lineNoOf(disk, startsWith)
  fs.writeFileSync(cssOf(tmp), BASE_CSS.replace('.d { font-size: 99px; }\n', '').replace(/ border-radius: \dpx;/g, '')) // …whose block empties
  const out = await force(tmp)
  const want = [
    `    - line ${at('# reviewed monthly')}: comment line above the first section not carried forward: "# reviewed monthly"`,
    `    - line ${at('# THIS FILE IS HAND-MAINTAINED (by')}: comment line above the first section not carried forward: "# THIS FILE IS HAND-MAINTAINED (by the design guild)`,
    `    - line ${at('# between two blocks')}: comment line not carried forward (it belongs to no entry or block dna re-writes): "between two blocks"`,
    `    - scales.radius: block no longer written — 1 leading comment line not carried forward (line ${at('# the two radii we ship')} on disk): "the two radii we ship"`,
    `(had a hand-written note: "the hero size") — line ${at('step-99:')} on disk`,
    `      ~ step-20: tier "semantic" → (none) — line ${at('step-20:')} on disk`,
    `      ~ step-20: resolves "x" → (none) — line ${at('step-20:')} on disk`,
    `      palette.paper: kept your hand fix (from: design, at: 2026-01-01, reason: "typed here") — line ${at('paper:')} on disk; seed rule "palette.paper" (seed.jsonl line 1) not applied`,
    `      - 999px# pills: 999px# pills — line ${at('- 999px# pills')} on disk`,
    `# glued — line ${at('- {"rule":"palette.paper"')} on disk`,
    `      - radius-4: 4   (from: code, at: ${TODAY}) — line ${at('radius-4:')} on disk`,
  ]
  for (const w of want) expect(out.includes(w), `[line numbers] the run says where it was: ${w.trim().slice(0, 110)} (got:\n${out})`)
  rm(tmp)
}
{
  // list items: removed from the multi-line form, and from the inline form (where the
  // item's line is the key line); and a value removed from the `spacingScale` array
  const tmp = mktmp('list-item-lines')
  await start(tmp)
  edit(tmp, (t) => t.replace('  allowed: []', '  allowed:\n    - mine   # ours'))
  const n = lineNoOf(read(tmp), '- mine')
  const out = await force(tmp)
  expect(out.includes(`      - mine: mine  (had a hand-written note: "ours") — line ${n} on disk`), `[line numbers] a removed \`families.allowed\` item (multi-line form) says where it was (got:\n${out})`)
  edit(tmp, (t) => t.replace('  allowed: []', '  allowed: [mine, other]').replace(/^ {2}radiusIdioms:.*\n(?: {4}- .*\n)+/m, '  radiusIdioms: [999px, 50%, 9999px, 42px]\n'))
  const disk = read(tmp)
  const out2 = await force(tmp)
  expect(out2.includes(`      - mine: mine — line ${lineNoOf(disk, 'allowed: [')} on disk`) && out2.includes(`      - other: other — line ${lineNoOf(disk, 'allowed: [')} on disk`), `[line numbers] items removed from an INLINE \`allowed: [...]\` carry the key line's number (got:\n${out2})`)
  expect(out2.includes(`      - 42px: 42px — line ${lineNoOf(disk, 'radiusIdioms: [')} on disk`), '[line numbers] ...and so does one removed from an inline `radiusIdioms: [...]`')
  // the array: 14 is adopted (kept), 77 is typed in with a theme-less project → the array is left alone; so remove via the adopted entry
  await capture(() => runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '14', as: 'gutter', why: 'x' }))
  edit(tmp, (t) => t.split('\n').filter((l) => !/^ {2}spacingScaleAdopted:|^ {4}gutter:/.test(l)).join('\n'))
  const arrayAt = lineNoOf(read(tmp), 'spacingScale: [')
  const draft = identityDiff(read(tmp), read(tmp).replace(/^ {2}spacingScale: \[14\]\n/m, ''))
  expect(formatIdentityDiff(draft).includes(`      - scale-14: 14 — line ${arrayAt} on disk`), `[line numbers] a value removed from the \`spacingScale\` array carries the array line's number (got ${JSON.stringify(formatIdentityDiff(draft).filter((l) => /scale-14/.test(l)))})`)
  rm(tmp)
}
{
  // the writer's own record of a hand note whose entry it did not write carries the line
  const tmp = mktmp('hand-note-line')
  await start(tmp)
  edit(tmp, (t) => t.replace(/^( {4}step-99: \{[^}]*\})\s+#.*$/m, '$1   # the hero size'))
  const n = lineNoOf(read(tmp), 'step-99:')
  fs.writeFileSync(cssOf(tmp), BASE_CSS.replace('.d { font-size: 99px; }\n', ''))
  const draft = await computeIdentity({ root: tmp, force: true })
  expect(JSON.stringify(draft.handNotesDropped) === JSON.stringify([{ rule: 'scales.type.step-99', note: 'the hero size', line: n }]), `[line numbers] handNotesDropped records the line the note was on (got ${JSON.stringify(draft.handNotesDropped)})`)
  rm(tmp)
}
{
  // A flow map that never closes. Nothing in it is lost, but the writer closes it — and an
  // unterminated quote has swallowed the rest of the line, trailing comment included. A
  // repair of a malformed line is not "identity unchanged": it reaches the last resort,
  // which prints the line as it was and as it is now.
  for (const [name, breakIt] of [
    ['an unterminated quote', (l) => l.replace('reason: "the brand colour" }', 'reason: "oops }')],
    ['a missing closing brace', (l) => l.replace(' }   #', '   #')],
  ]) {
    const tmp = mktmp('unclosed')
    await start(tmp)
    edit(tmp, afterLine('  paper:', '  brand: { value: "#123456", from: "dna allow", at: 2026-01-01, reason: "the brand colour" }'))
    await force(tmp) // settle: the adopted note is on the line
    edit(tmp, (t) => t.split('\n').map((l) => (l.startsWith('  brand:') ? breakIt(l) : l)).join('\n'))
    const n = lineNoOf(read(tmp), 'brand:'), was = read(tmp).split('\n')[n - 1]
    const out = await force(tmp)
    const now = read(tmp).split('\n').find((l) => l.startsWith('  brand:'))
    expect(now !== was && !/identity unchanged/.test(out) && out.includes(`      line ${n} on disk: ${JSON.stringify(was)} → now ${JSON.stringify(now)}`), `[unclosed] ${name}: the repaired line is printed as it was and as it is now, not passed off as unchanged (got:\n${out})`)
    expect(!NOT_CARRIED.test(out), `[unclosed] ${name}: ...and not listed as text that was dropped — nothing was`)
    rm(tmp)
  }
}
{
  // dna's own `# 12px` readout on a `declaredScale` entry is not a hand-written note, and
  // removing the entry must not report it as one; a real hand note there still is reported
  const css = (props) => `:root { --ink: #111111; ${props} }\n.a { color: var(--ink); }\n`
  const tmp = mktmp('declared-scale-readout', css('--space-2: 8px; --space-3: 12px; --space-4: 16px;'))
  await start(tmp)
  expect(/^ {4}space-3: \{.*\} {3}# 12px$/m.test(read(tmp)), '[no false hand note] fixture: the declaredScale entry carries dna\'s generated `# 12px` readout')
  edit(tmp, (t) => t.replace(/^( {4}space-4: \{.*\}) {3}# 16px$/m, '$1   # the card gutter · 16px'))
  const n3 = lineNoOf(read(tmp), 'space-3:'), n4 = lineNoOf(read(tmp), 'space-4:')
  fs.writeFileSync(cssOf(tmp), css('--space-2: 8px;'))
  const draft = await computeIdentity({ root: tmp, force: true })
  expect(JSON.stringify(draft.handNotesDropped) === JSON.stringify([{ rule: 'scales.declaredScale.space-4', note: 'the card gutter', line: n4 }]), `[no false hand note] the writer records only the real hand note as dropped, without dna's readout in it (got ${JSON.stringify(draft.handNotesDropped)})`)
  const out = await force(tmp)
  expect(out.includes(`      - space-3: 12px   (from: code, at: ${TODAY}) — line ${n3} on disk\n`) && !/hand-written note: "12px"/.test(out) && !/space-3: entry no longer extracted/.test(out), `[no false hand note] a removed entry that carried only the generated readout is reported with no "hand-written note" (got:\n${out})`)
  expect(out.includes(`      - space-4: 16px   (from: code, at: ${TODAY})  (had a hand-written note: "the card gutter") — line ${n4} on disk\n`) && !/space-4: entry no longer extracted/.test(out), '[no false hand note] control: a real hand note on such an entry is still reported, once, with its text')
  rm(tmp)
}
{
  // a hand note on an entry that is no longer extracted and is on no diff axis line
  const lines = formatIdentityDiff({ changed: true, axes: {}, handNotesDropped: [{ rule: 'scales.type.x', note: 'mine', line: 31 }] })
  expect(lines.includes('    - scales.type.x: entry no longer extracted (had a hand-written note: "mine") — line 31 on disk'), `[line numbers] "entry no longer extracted" carries the line too (got ${JSON.stringify(lines)})`)
  const bare = formatIdentityDiff({ changed: true, axes: {}, unattributedComments: ['c'], lostLeadingComments: ['# d'] })
  expect(bare.includes('    - comment line not carried forward (it belongs to no entry or block dna re-writes): "c" — move it above a block\'s first entry to keep it'), '[line numbers] a diff built from two texts alone (no line numbers supplied) prints none, not "line undefined"')
}

// ---------------------------------------------------------------------------
// 5. A comment whose line the rewrite no longer has; and the last-resort paths.
// ---------------------------------------------------------------------------
{
  // the radius block empties: its key line is not written, so its comment cannot be kept
  const tmp = mktmp('line-gone')
  await start(tmp)
  edit(tmp, (t) => t.replace('\n  radius:\n', '\n  radius:   # two steps only\n'))
  const n = lineNoOf(read(tmp), 'radius:')
  fs.writeFileSync(cssOf(tmp), BASE_CSS.replace(/ border-radius: \dpx;/g, ''))
  const out = await force(tmp)
  expect(!read(tmp).includes('  radius:') && out.includes(`      - line ${n} (scales.radius): a comment on a line this run no longer writes: "two steps only"`), `[line gone] a hand comment on a key line the run no longer writes is named with its line and text (got:\n${out})`)
  expect(!UNEXPLAINED.test(out), '[line gone] ...and not also counted as an unexplained line')
  rm(tmp)
}
{
  // a block the run no longer writes, whose key line carried only dna's own note: nothing to name
  const tmp = mktmp('line-gone-own-note')
  await start(tmp)
  fs.writeFileSync(cssOf(tmp), BASE_CSS.replace(/ padding: 8px;/g, ''))
  const out = await force(tmp)
  expect(!read(tmp).includes('\n  spacingObserved:') && /- spacing-8: 8/.test(out) && !NOT_CARRIED.test(out) && !UNEXPLAINED.test(out), `[line gone] a vanished block whose key line held only dna's own note names nothing (got:\n${out})`)
  rm(tmp)
}
{
  // a key line the file has twice: the second one's comment has nowhere to go
  const tmp = mktmp('key-twice')
  await start(tmp)
  edit(tmp, afterLine('  spacing:', '  type:   # the second copy'))
  const n = lineNoOf(read(tmp), 'type:   # the second copy')
  const out = await force(tmp)
  expect(out.includes(`      - line ${n} (scales.type): a comment on a key the file had twice: "the second copy"`) && !UNEXPLAINED.test(out), `[key twice] the comment on the second copy of a key line is named (got:\n${out})`)
  rm(tmp)
}
{
  // Two `history` lines for one seed rule. A comment travels with its LINE (matched by
  // the line's own text), so it stays where it was typed — on the first, on the second,
  // or on both — and is never written onto the other one.
  const tmp = mktmp('history-twice')
  fs.writeFileSync(path.join(tmp, 'seed.jsonl'), '{"rule":"palette.ink","from":"design","at":"2026-01-01"}\n{"rule":"palette.ink","from":"figma","at":"2026-02-01"}\n')
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/**/*.css'], provenanceSeed: 'seed.jsonl' }))
  await start(tmp)
  edit(tmp, (t) => t.replace(/^( {2}- \{"rule":"palette\.ink","from":"design".*)$/m, '$1   # the first decision'))
  const typed = read(tmp)
  const out = await force(tmp)
  expect(read(tmp) === typed && EXACT.test(out), `[history] a comment on the first of two \`history\` lines for one rule stays on that line (got:\n${out})`)
  edit(tmp, (t) => t.replace(/^( {2}- \{"rule":"palette\.ink","from":"figma".*)$/m, '$1   # the second decision'))
  const typed2 = read(tmp)
  expect(read(tmp) === typed2 && EXACT.test(await force(tmp)) && read(tmp) === typed2, '[history] ...and so does one on each')
  rm(tmp)
}
{
  // The reviewer's repro: a commented `history` line whose rule then gains a second line
  // in the seed (a second `dna allow spacing`). The file had that line once, it is
  // unchanged, and the comment stays on it — it is not "a key the file had twice".
  const tmp = mktmp('history-rule-gains-line')
  fs.writeFileSync(path.join(tmp, 'seed.jsonl'), '')
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/**/*.css'], provenanceSeed: 'seed.jsonl' }))
  await start(tmp)
  await capture(() => runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '14', as: 'gutter', why: 'the gutter' }))
  await force(tmp)
  edit(tmp, (t) => t.replace(/^( {2}- \{"rule":"scales\.spacingScale".*)$/m, '$1   # agreed with design'))
  const commented = read(tmp).split('\n').find((l) => l.includes('# agreed with design'))
  await capture(() => runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '18', as: 'gap', why: 'the gap' }))
  const out = await force(tmp)
  expect(read(tmp).split('\n').includes(commented) && read(tmp).split('\n').filter((l) => l.startsWith('  - {"rule":"scales.spacingScale"')).length === 2, `[history] the commented line is written back, comment and all, beside the new one (got:\n${read(tmp).split('\n').filter((l) => l.includes('"rule"')).join('\n')})`)
  expect(!NOT_CARRIED.test(out) && !/key the file had twice/.test(out) && !/agreed with design/.test(out) && !UNEXPLAINED.test(out), `[history] ...and nothing is reported about it (got:\n${out})`)
  // the seed line itself is edited: the text no longer matches, the rule names one line on
  // each side, so the comment follows the rule
  const tmp2 = mktmp('history-edited')
  fs.writeFileSync(path.join(tmp2, 'seed.jsonl'), '{"rule":"palette.ink","from":"design","at":"2026-01-01"}\n')
  fs.writeFileSync(path.join(tmp2, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/**/*.css'], provenanceSeed: 'seed.jsonl' }))
  await start(tmp2)
  edit(tmp2, (t) => t.replace(/^( {2}- \{"rule":"palette\.ink".*)$/m, '$1   # signed off'))
  fs.writeFileSync(path.join(tmp2, 'seed.jsonl'), '{"rule":"palette.ink","from":"design","at":"2026-03-01"}\n')
  await force(tmp2)
  expect(read(tmp2).includes('  - {"rule":"palette.ink","from":"design","at":"2026-03-01"}   # signed off\n'), '[history] an edited seed line keeps its comment when its rule names one line on each side')
  // ...and when it cannot be placed at all (the rule now has two lines, neither the old text), it is named
  fs.writeFileSync(path.join(tmp2, 'seed.jsonl'), '{"rule":"palette.ink","from":"design","at":"2026-04-01"}\n{"rule":"palette.ink","from":"figma","at":"2026-05-01"}\n')
  const n = lineNoOf(read(tmp2), '- {"rule":"palette.ink"')
  const out3 = await force(tmp2)
  expect(out3.includes(`      ~ palette.ink: comment "signed off" → (none) — line ${n} on disk`), `[line numbers] a hand comment an entry loses while the entry stays: the \`~ … comment\` line says where it was (got:\n${out3})`)
  expect(out3.includes(`      - line ${n} (history.palette.ink): a comment on a line this run no longer writes: "signed off"`) && !/key the file had twice/.test(out3), `[history] a comment whose line is gone and whose rule now names two lines is named, as a comment on a line no longer written (got:\n${out3})`)
  rm(tmp); rm(tmp2)
}
{
  // a key written twice (#229): the later line is never in effect. Its value is named by
  // the duplicate-key report; a reason or a hand-recorded provenance on it is named here.
  const tmp = mktmp('dup-key-line')
  await start(tmp)
  edit(tmp, afterLine('  paper:', '  ink: { value: "#222222", from: "figma", at: 2026-01-01, reason: "the brand file says so" }'))
  const n = read(tmp).split('\n').findIndex((l) => l.includes('the brand file says so')) + 1
  const out = await force(tmp)
  expect(/! palette\.ink: duplicate key repaired/.test(out) && out.includes(`      - line ${n} (palette.ink): the line of a key written twice (never in effect): "ink: { value: "#222222", from: "figma", at: 2026-01-01, reason: "the brand file says so" }"`),
    `[key twice] the dropped line of a duplicated key is named in full when it carries a reason or a provenance other than code (got:\n${out})`)
  // ...and a plain `from: code` duplicate, which holds nothing that is not re-derived, is not
  edit(tmp, afterLine('  paper:', '  ink: { value: "#222222", from: code, at: 2026-01-01 }'))
  const out2 = await force(tmp)
  expect(/! palette\.ink: duplicate key repaired/.test(out2) && !NOT_CARRIED.test(out2), `[key twice] a \`from: code\` duplicate with no reason is reported by the duplicate-key line alone (got:\n${out2})`)
  rm(tmp)
}
{
  // The last resort: a line the reader took in, with nothing to name, that the rewrite does
  // not have — a second, comment-less `  type:` line. No entry changed → the byte guard.
  const tmp = mktmp('last-resort')
  await start(tmp)
  edit(tmp, afterLine('  spacing:', '  type:'))
  const n = read(tmp).split('\n').lastIndexOf('  type:') + 1
  const out = await force(tmp)
  expect(new RegExp(`identity rewritten — \\.dna/identity\\.yaml: no entry changes, but 1 line differs from the file on disk and nothing dna records accounts for it — compare before committing\\n {6}line ${n} on disk: "  type:" → not in the rewritten file\\n`).test(out),
    `[last resort] no entry change: the differing line is printed with its line number on disk and its text, not only counted (got:\n${out})`)
  expect(!/may have been dropped/.test(out) && !/identity unchanged/.test(out), '[last resort] ...with no guessed cause, and not "identity unchanged"')
  // ...and beside an entry change → the "N other lines differ" clause, with the same line under it
  edit(tmp, afterLine('  spacing:', '  type:'))
  const n2 = read(tmp).split('\n').lastIndexOf('  type:') + 1
  fs.writeFileSync(cssOf(tmp), BASE_CSS.replace(/ padding: 8px;/g, ''))
  const out2 = await force(tmp)
  expect(/- spacing-8: 8/.test(out2) && new RegExp(`also rewritten, not an entry change: 1 other line differs that neither the entry diff above nor this accounting explains — compare the file diff before committing\\n {6}line ${n2} on disk: "  type:" → not in the rewritten file\\n`).test(out2),
    `[last resort] beside an entry change: the "other line" is named under its clause (got:\n${out2})`)
  rm(tmp)
}
{
  // the accounting function: the clause is still one sentence, and the lines travel with it
  const head = '# .dna/identity.yaml — generated by `dna start` on 2026-01-15\n'
  const a = `${head}palette:\n  ink: { value: "#111111", from: code, at: 2026-01-15 }   # declared\nscales:\n  type:\n    step-16: { value: "16", from: code, at: 2026-01-15 }   # seen 2×\n`
  const added = a + '    step-20: { value: "20", from: code, at: 2026-01-15 }   # seen 2×\n'
  const lost = added.replace('   # declared', '# mine')
  const got = diffPathBookkeeping(lost, added, {}, identityDiff(lost, added))
  expect(got.length === 1 && got.unexplained.length === 1 && got.unexplained[0].line === 3 && got.unexplained[0].before === '  ink: { value: "#111111", from: code, at: 2026-01-15 }# mine',
    `[last resort] diffPathBookkeeping hands back each unexplained line with its number on disk and its text (got ${JSON.stringify(got.unexplained)})`)
  expect(formatUnexplained(got.unexplained)[0] === '      line 3 on disk: "  ink: { value: \\"#111111\\", from: code, at: 2026-01-15 }# mine" → now "  ink: { value: \\"#111111\\", from: code, at: 2026-01-15 }   # declared"', `[last resort] ...printed as what was there and what is there now (got ${formatUnexplained(got.unexplained)[0]})`)
  // a line the diff's own "not carried forward" list names is not counted a second time
  const named = diffPathBookkeeping(lost, added, {}, identityDiff(lost, added, { dropped: [{ line: 3, rule: 'palette.ink', kind: 'after-brace', text: '# mine' }] }))
  expect(named.length === 0 && named.unexplained.length === 0, `[last resort] a line the diff already names is not also an "other line" (got ${JSON.stringify(named)})`)
}

// ---------------------------------------------------------------------------
// 6. The header: wording AND date.
// ---------------------------------------------------------------------------
// An identity as 0.2.19 wrote it: that header's three comment-promise lines, an older date.
const OLD_HEADER_LINES = [
  '#   • Hand-written `reason:` text and hand-written trailing `# comments` survive, on',
  '#     every axis and on `families.allowed` items. A generated review note is appended',
  '#     after your comment with ` · `, never in place of it.',
]
// (#362 reworded the seed promise: the 0.2.19 seed lines are put back in place of today's)
const OLD_SEED_LINES = [
  '#   • Seed rules re-apply from the live `provenanceSeed` file on every extraction, so',
  '#     a seed-governed entry tracks that file rather than this one — including its',
  '#     `reason`, which replaces any reason recorded here (the diff names both).',
]
const asReleased = (text, date) => {
  const lines = text.split('\n')
  const i = lines.findIndex((l) => l.startsWith('#   • Hand-written `reason:`')), j = lines.findIndex((l) => l.startsWith('# Every `--force` run prints a diff'))
  lines.splice(i, j - i, ...OLD_HEADER_LINES, ...OLD_SEED_LINES)
  return lines.filter((l) => !/^# What it cannot keep|^# closing brace — it lists/.test(l)).join('\n').replace(`on ${TODAY}`, `on ${date}`)
}
{
  const tmp = mktmp('header-both')
  await start(tmp)
  write(tmp, asReleased(read(tmp), '2026-01-15'))
  expect(!read(tmp).includes('`intent:` is yours') && read(tmp).includes('on 2026-01-15'), '[header] fixture: the previous header wording, dated 2026-01-15')
  const out = await force(tmp)
  expect(new RegExp(`^ {2}identity unchanged \\(header text updated to the current dna wording; header "generated on" date moved from 2026-01-15 to ${TODAY}\\)$`, 'm').test(out),
    `[header] wording and date both changed, nothing else: both are stated (got:\n${out})`)
  expect(IDENTITY_HEADER_LINES.every((l) => read(tmp).split('\n').includes(l)), '[header] ...and the file now carries the current header')
  expect(EXACT.test(await force(tmp)), '[header] ...once')
  // beside an entry change
  write(tmp, asReleased(read(tmp), '2026-01-15'))
  fs.writeFileSync(cssOf(tmp), BASE_CSS.replace('.d { font-size: 99px; }\n', ''))
  const out2 = await force(tmp)
  expect(new RegExp(`also rewritten, not an entry change: header text updated to the current dna wording; header "generated on" date moved from 2026-01-15 to ${TODAY}$`, 'm').test(out2) && /- step-99: 99/.test(out2),
    `[header] the same beside an entry change (got:\n${out2})`)
  // wording only (same day), and date only: each alone, as before
  write(tmp, asReleased(read(tmp), TODAY))
  const out3 = await force(tmp)
  expect(/^ {2}identity unchanged \(header text updated to the current dna wording\)$/m.test(out3), `[header] wording alone → the wording clause alone (got:\n${out3})`)
  rm(tmp)
}

// ---------------------------------------------------------------------------
// 7. The reader's own account, and the key-line composer.
// ---------------------------------------------------------------------------
{
  // everything dna writes is read in full: no unread line, no fragment
  const tmp = mktmp('reader')
  fs.writeFileSync(path.join(tmp, 'seed.jsonl'), '{"rule":"palette.ink","from":"design","at":"2026-01-01","reason":"brand ink"}\n')
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/**/*.css'], provenanceSeed: 'seed.jsonl' }))
  await start(tmp)
  await capture(() => runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '14', as: 'gutter', why: 'x' }))
  await capture(() => runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: '#123456', as: 'brand', why: 'x' }))
  await force(tmp)
  const p = parseIdentityText(read(tmp))
  expect(p.unreadLines.length === 0 && p.fragments.length === 0, `[reader] an identity dna wrote (every block, a seed, two adoptions) has no unread line and no fragment (got ${JSON.stringify({ unread: p.unreadLines, fragments: p.fragments })})`)
  const contentLines = read(tmp).split('\n').filter((l) => l.trim() !== '' && !l.trimStart().startsWith('#')).length
  const accounted = Object.keys(p.entriesByRule).length + p.families.length + p.radiusIdioms.length + p.keyLines.length + p.intentLines.length
  expect(accounted === contentLines, `[reader] every content line of it is an entry, a list item, a key line or an intent line (${accounted} of ${contentLines})`)
  rm(tmp)
}
{
  const kinds = (line) => flowLoss(line).map((f) => `${f.kind}:${f.text}`)
  expect(JSON.stringify(kinds('  a: { value: "1", from: code, at: 2026-01-01, reason: "x, y }" }')) === '[]', '[reader] flowLoss: a well-formed entry (commas and a brace inside a quoted reason) loses nothing')
  expect(JSON.stringify(kinds('  a: { value: "1", tier: semantic, resolves: "b", from: "figma", at: 2026-01-01 }')) === '[]', '[reader] flowLoss: every field dna carries is carried')
  expect(JSON.stringify(kinds('  a: { value: "1", from: code }# note')) === '["after-brace:# note"]', '[reader] flowLoss: text after the closing brace')
  expect(JSON.stringify(kinds('  a: { value: "1", owner: "sam", tier: huge }')) === '["unknown-field:owner: \\"sam\\"","unknown-field:tier: huge"]', '[reader] flowLoss: an unknown field, and a tier that is not one of the three')
  expect(JSON.stringify(kinds('  a: { value: "1", reason: "p", reason: "q", reason: "q" }')) === '["duplicate-field:reason: \\"p\\""]', '[reader] flowLoss: only a copy with a DIFFERENT value from the one read is a loss')
  expect(JSON.stringify(kinds('  a: !!map { value: "1", loose }')) === '["before-brace:!!map","not-a-field:loose"]', '[reader] flowLoss: text before the brace, and a segment that is not `key: value`')
  expect(JSON.stringify(kinds('  a: { value: "1", reason: "" }')) === '[]', '[reader] flowLoss: an empty field records nothing and is not a loss')
  const p = parseIdentityText('palette:\nscales:\n  type:\n  mine:\n    a: { value: "1", from: code, at: 2026-01-01 }\n  spacing: { value: "8", from: code, at: 2026-01-01 }\n  spacing: { value: "4", from: design, at: 2026-01-02, reason: "kept" }\n  spacingScale: [4, 8, wide] trailing\n')
  expect(p.spacing === 4 && JSON.stringify(p.unreadLines) === JSON.stringify([{ line: 4, text: '  mine:' }, { line: 5, text: '    a: { value: "1", from: code, at: 2026-01-01 }' }, { line: 6, text: '  spacing: { value: "8", from: code, at: 2026-01-01 }' }]),
    `[reader] the earlier of two \`spacing:\` lines, and an unknown \`scales:\` key with the entry under it, are unread — the entry is NOT read as a type step (got ${JSON.stringify(p.unreadLines)} / type ${JSON.stringify(p.type)})`)
  const fam = parseIdentityText('families:\n  allowed:\n    - zinc\n  denied:\n    - red\n')
  expect(JSON.stringify(fam.families) === '["zinc"]' && JSON.stringify(fam.unreadLines.map((u) => u.text.trim())) === '["denied:","- red"]', `[reader] an unknown key under \`families:\` ends the \`allowed:\` list — its items are unread, not allowed families (got ${JSON.stringify(fam.families)} / ${JSON.stringify(fam.unreadLines)})`)
  expect(Object.keys(p.type).length === 0 && JSON.stringify(p.fragments.map((f) => `${f.line}:${f.kind}:${f.text}`)) === '["8:array-item:wide","8:inline-value:trailing"]', `[reader] a non-numeric \`spacingScale\` item and text outside its brackets are fragments (got ${JSON.stringify(p.fragments)})`)
}
{
  // Review round 2 — ONE walk. `flowEntry` (what an entry is), `flowLoss` (what the reader
  // does not take in) and `canonicalLineCode` (whether a rewritten line still says the same
  // thing) used to be three copies of the flow-map walk that disagreed about quotes and
  // empty fields. The property that must hold for every line: the byte guard calls it "no
  // content change" EXACTLY when the reader reports no loss and the map is closed. `rewritten` is the entry as
  // the writer would render it from what the reader took in.
  const rewritten = (e) => `  a: { ${['value', 'tier', 'resolves', 'from', 'at', 'reason'].filter((k) => e[k] != null).map((k) => `${k}: ${JSON.stringify(e[k])}`).join(', ')} }`
  const P = 'value: "1", from: code, at: 2026-01-01'
  const TABLE = [
    // [flow map as typed, the kinds of loss the reader must report, a field value to check]
    [`  a: { ${P} }`, []],
    ['  a: {value: 1,from: "code",at: "2026-01-01"}', []],
    [`  a: { ${P}, tier: semantic, resolves: "b" }`, [], ['tier', 'semantic']],
    [`  a: { ${P}, tier: "semantic", resolves: b }`, [], ['tier', 'semantic']],
    [`  a: { ${P}, tier: huge }`, ['unknown-field']],
    [`  a: { ${P}, tier: "huge" }`, ['unknown-field']],
    [`  a: { ${P}, tier: , reason: "" }`, []],
    [`  a: { ${P}, reason: }`, []],
    [`  a: { ${P}, owner: "sam" }`, ['unknown-field']],
    [`  a: { ${P}, owner: sam }`, ['unknown-field']],
    [`  a: { ${P}, owner: }`, ['unknown-field']],
    [`  a: { ${P}, owner: "" }`, ['unknown-field']],
    [`  a: { ${P}, reason: "x", reason: x }`, [], ['reason', 'x']],
    ['  a: { value: "1", from: "figma", from: figma, at: 2026-01-01 }', [], ['from', 'figma']],
    [`  a: { ${P}, reason: "p", reason: "q" }`, ['duplicate-field'], ['reason', 'q']],
    [`  a: { ${P}, reason: "p", reason: "q", reason: p }`, ['duplicate-field'], ['reason', 'p']],
    [`  a: { ${P}, reason: "p", reason: }`, ['duplicate-field'], ['reason', undefined]],
    [`  a: { ${P}, reason: , reason: "q" }`, [], ['reason', 'q']],
    [`  a: { ${P}, owner: a, owner: a }`, ['unknown-field', 'unknown-field']],
    [`  a: { ${P}, reason: "say \\"hi\\", ok" }`, [], ['reason', 'say "hi", ok']],
    [`  a: { ${P}, reason: "back\\\\slash" }`, [], ['reason', 'back\\slash']],
    [`  a: { ${P}, reason: "ticket #17 } and , more" }   # a real comment`, [], ['reason', 'ticket #17 } and , more']],
    ['  a: { value: "#abcdef", from: code, at: 2026-01-01 }', [], ['value', '#abcdef']],
    [`  a: { ${P} }# glued`, ['after-brace']],
    [`  a: { ${P} } words`, ['after-brace']],
    [`  a: !!map { ${P} }`, ['before-brace']],
    [`  a: { ${P}, loose }`, ['not-a-field']],
    [`  a: { ${P}, }`, []],
    // a map that never closes: the reader takes its fields in (nothing is lost), but the
    // line is malformed and the byte guard does not call rewriting it a re-spelling
    [`  a: { ${P}`, [], null, 'malformed'],
    [`  a: { ${P}, reason: "never closed }`, [], ['reason', '"never closed }'], 'malformed'],
    [`  a: { ${P}, reason: "never closed }   # swallowed by the quote`, [], ['reason', '"never closed }   # swallowed by the quote'], 'malformed'],
    ['  a: { value: , from: code }', []],
  ]
  let agree = 0
  for (const [raw, kinds, field, malformed] of TABLE) {
    const code = splitLineComment(raw).code
    const entry = parseEntryLine(raw).entry
    const loss = flowLoss(code)
    const sameContent = canonicalLineCode(code) === canonicalLineCode(rewritten(entry))
    const ok = JSON.stringify(loss.map((f) => f.kind)) === JSON.stringify(kinds) && sameContent === (loss.length === 0 && !malformed) && (!field || entry[field[0]] === field[1])
    if (ok) agree++
    else expect(false, `[one walk] ${raw} — reader reports ${JSON.stringify(loss.map((f) => f.kind))} (want ${JSON.stringify(kinds)}), byte guard says ${sameContent ? 'no content change' : 'content differs'}${field ? `, ${field[0]} read as ${JSON.stringify(entry[field[0]])} (want ${JSON.stringify(field[1])})` : ''}`)
  }
  expect(agree === TABLE.length, `[one walk] ${TABLE.length} flow maps (quoted and unquoted values, empty known and unknown fields, duplicates with the same and with different values, escaped quotes, a \`#\` inside quotes): the entry read, the loss reported and the byte guard's verdict agree on every one (${agree} of ${TABLE.length})`)
}
{
  const NOTE = INTENT_NOTE
  const fixed = (rule, prior) => { const once = composeKeyLineComment(rule, prior).text; return composeKeyLineComment(rule, once).text === once }
  const cases = [null, NOTE, `mine · ${NOTE}`, `${NOTE} · mine`, `${NOTE} — and more`, 'mine', `a · ${NOTE} and b · c`]
  expect(cases.every((c) => fixed('intent', c)), '[composer] composeKeyLineComment: writing its result back and reading it again gives the same comment, for every shape')
  expect(composeKeyLineComment('intent', NOTE).human === null && composeKeyLineComment('intent', null).text === NOTE, '[composer] dna\'s own note alone has no hand part; no comment at all gets the note')
  expect(composeKeyLineComment('intent', `${NOTE} — and more`).text === `${NOTE} — and more` && composeKeyLineComment('intent', `${NOTE} — and more`).human === '— and more', '[composer] hand text appended to the note stays attached to it, and is the hand part')
  expect(composeKeyLineComment('intent', `mine · ${NOTE}`).text === `mine · ${NOTE}`, '[composer] the documented `mine · <note>` form is byte-stable')
  expect(composeKeyLineComment('scales.type', 'a  ·  b').text === 'a  ·  b' && composeKeyLineComment('scales.type', null).text === null, '[composer] a line with no note of its own keeps its comment byte for byte')
  const old = 'JS/TS Tailwind spacing values seen in usage (arbitrary or plain-numeric) — review only, not enforced'
  expect(composeKeyLineComment('scales.spacingObserved', old).human === null && !composeKeyLineComment('scales.spacingObserved', old).text.includes('JS/TS'), '[composer] a superseded wording of dna\'s own note is replaced, not kept as a hand note')
}

if (failures) { console.log(`\n✗ force-names-dropped: ${failures} failure(s).`); process.exit(1) }
console.log('\n✓ force-names-dropped: all checks pass.')
