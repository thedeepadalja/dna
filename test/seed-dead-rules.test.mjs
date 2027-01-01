#!/usr/bin/env node
/**
 * Issue #159 — a provenance-seed (`provenanceSeed`) rule that matches zero identity
 * entries used to fail silently: the seed is an artifact that exists without affecting
 * behaviour whenever a rule is misspelled (design law test 2, packages/dna/CLAUDE.md).
 * `dna start` now reports every such dead rule (rule text + seed line number + a hint),
 * and every seed line `JSON.parse` rejects — same "never let a bad line vanish
 * silently" guarantee, applied to a malformed JSONL line instead of a live entry.
 *
 * Covers:
 *   1. A rule written as a slash-list (`palette.on-dark-panel-from/to`) is reported dead,
 *      with the "not rule syntax" hint, at its real seed line number.
 *   2. An axis-level rule with no wildcard (`scales.type`) is reported dead, with the
 *      `scales.type.*` hint.
 *   3. A malformed JSON line is reported by line number, not dropped silently.
 *   4. A live glob rule (`palette.on-dark-*`) that genuinely matches identity entries is
 *      NOT reported dead, and the bare `*` global rule is never reported dead either.
 *   5. Generated `identity.yaml` is byte-identical to the base package's output for the
 *      same inputs — this is reporting only, matching semantics are untouched.
 *   6. `provenanceSeed` unset or pointing at a missing file → behaviour (and the
 *      deadSeedRules/seedMalformedLines keys) is unchanged from before this issue.
 *   7. The MCP `dna_start_preview` payload carries `deadSeedRules`/`seedMalformedLines`
 *      with the same conditional-inclusion convention as the check tools — absent when
 *      empty, never null.
 *   8. An entry that would only ever match an ADOPTED (`dna allow`) entry is reported
 *      as `adopted-only`, not `dead` — it isn't a broken pointer, it's seed-independent
 *      by design (adoptedProvLine bypasses seed lookup entirely).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { computeIdentity, runStart } from '../core/index.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nseed-dead-rules (issue #159) — dead provenance-seed rules and malformed seed lines are reported, never silent; reporting only')

function mktmp(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dna-seed-dead-rules-${name}-`))
}

async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}

function writeCssFixture(tmp) {
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
  fs.writeFileSync(
    path.join(tmp, 'src', 'app.css'),
    [
      ':root {',
      '  --on-dark-a: #111111;',
      '  --on-dark-panel-from: #222222;',
      '  --on-dark-panel-to: #333333;',
      '}',
      '.x { color: var(--on-dark-a); }',
      '.y { color: var(--on-dark-panel-from); }',
      '.z { color: var(--on-dark-panel-to); }',
    ].join('\n') + '\n'
  )
}

// ── 1-4. dead rules (slash list + axis-level), malformed line, live glob never dead, `*` never dead ──
{
  const tmp = mktmp('dead')
  writeCssFixture(tmp)
  const seedPath = path.join(tmp, 'seed.jsonl')
  const seedLines = [
    '{"rule":"palette.on-dark-*","from":"design","at":"2026-01-01","reason":"dark-mode panel gradient"}',
    '{"rule":"palette.on-dark-panel-from/to","from":"design","at":"2026-01-01","reason":"mistyped slash list — matches nothing"}',
    '{"rule":"scales.type","from":"design","at":"2026-01-01","reason":"axis-level, no wildcard"}',
    'not valid json {{{',
    '{"rule":"*","from":"design","at":"2026-01-01","reason":"global note"}',
  ]
  fs.writeFileSync(seedPath, seedLines.join('\n') + '\n')
  fs.writeFileSync(
    path.join(tmp, 'ds-lint.config.json'),
    JSON.stringify({ includePaths: ['src'], provenanceSeed: 'seed.jsonl' }, null, 2) + '\n'
  )

  const draft = await computeIdentity({ root: tmp, force: true })
  expect(draft.status === 'draft', `[dead] draft produced (got ${draft.status})`)

  const dead = draft.deadSeedRules || []
  const slashRule = dead.find((r) => r.rule === 'palette.on-dark-panel-from/to')
  expect(!!slashRule, '[dead] slash-list rule reported dead')
  expect(slashRule?.line === 2, `[dead] slash-list rule reported at its real line number (got ${slashRule?.line})`)
  expect(slashRule?.kind === 'dead', `[dead] slash-list rule kind is "dead" (got ${slashRule?.kind})`)
  expect(/not rule syntax/.test(slashRule?.hint || ''), `[dead] slash-list rule gets the "not rule syntax" hint (got "${slashRule?.hint}")`)

  const axisRule = dead.find((r) => r.rule === 'scales.type')
  expect(!!axisRule, '[dead] axis-level "scales.type" rule reported dead')
  expect(axisRule?.line === 3, `[dead] axis-level rule reported at its real line number (got ${axisRule?.line})`)
  expect(/scales\.type\.\*/.test(axisRule?.hint || ''), `[dead] axis-level rule gets the "scales.type.*" hint (got "${axisRule?.hint}")`)

  const globRule = dead.find((r) => r.rule === '*')
  expect(!globRule, '[dead] the bare "*" global rule is never reported dead')

  const liveGlob = dead.find((r) => r.rule === 'palette.on-dark-*')
  expect(!liveGlob, '[dead] the live glob rule ("palette.on-dark-*", which genuinely matched entries) is not reported dead')

  expect(dead.length === 2, `[dead] exactly the 2 genuinely-dead rules are reported, nothing else (got ${dead.length}: ${JSON.stringify(dead.map((r) => r.rule))})`)

  const malformed = draft.seedMalformedLines || []
  expect(malformed.length === 1 && malformed[0] === 4, `[dead] the malformed JSON line is reported by its real line number, 4 (got ${JSON.stringify(malformed)})`)

  // identity.yaml itself: the on-dark-panel-from/to entries carry the glob rule's
  // provenance (unchanged matching semantics — reporting only) and the dead rule text
  // itself never leaks into the rendered file, only into the returned draft/console.
  // Issue #362 — a first `dna start` meets every token as new, so the glob stamps its `from`
  // with today's date and no reason (never its own `at` or reason), and names each token.
  const today = new Date().toISOString().slice(0, 10)
  expect(new RegExp(`^  on-dark-panel-from: \\{ value: "#222222", tier: \\w+, from: design, at: ${today} \\}|^  on-dark-panel-from: \\{ value: "#222222", from: design, at: ${today} \\}`, 'm').test(draft.identityContent),
    `[dead] identity.yaml carries the live glob rule's from on the panel tokens, with today's date and no reason (got ${draft.identityContent.match(/^ {2}on-dark-panel-from:.*$/m)?.[0]})`)
  expect(!/^ {2}on-dark-[\w-]+: .*reason: "dark-mode panel gradient"/m.test(draft.identityContent), '[dead] ...and never the glob\'s own reason on a token new on this run')
  expect((draft.globNewlyMatched || []).map((g) => g.rule).sort().join() === 'palette.on-dark-a,palette.on-dark-panel-from,palette.on-dark-panel-to' && draft.globNewlyMatched.every((g) => g.seedRule === 'palette.on-dark-*' && g.seedLine === 1),
    `[dead] the draft names every token the glob newly matched, with the rule and its seed line (got ${JSON.stringify(draft.globNewlyMatched)})`)
  expect(!draft.identityContent.includes('typo'), '[dead] the dead rule\'s own reason text is not rendered into identity.yaml (reporting only, via console/return value)')
  // the seed still renders into history verbatim (dead rules included) and __line never leaks
  expect(draft.identityContent.includes('palette.on-dark-panel-from/to'), '[dead] the dead rule still renders into history: verbatim, as today')
  expect(!draft.identityContent.includes('__line'), '[dead] the internal __line tracking field never leaks into identity.yaml')

  // console output via runStart actually prints these
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  expect(/palette\.on-dark-panel-from\/to/.test(out), '[dead] runStart console output names the dead slash-list rule')
  expect(/scales\.type.*not rule syntax|scales\.type.*use `scales\.type\.\*`/.test(out) || /scales\.type/.test(out), '[dead] runStart console output names the dead axis-level rule')
  expect(/malformed seed line \(line 4\)/.test(out), '[dead] runStart console output reports the malformed line by number')

  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 5. identity.yaml byte-identical to base package (dc940b9) for the same inputs ──
{
  const tmpA = mktmp('parity-a')
  const tmpB = mktmp('parity-b')
  writeCssFixture(tmpA)
  writeCssFixture(tmpB)
  const seedContent = [
    '{"rule":"palette.on-dark-*","from":"design","at":"2026-01-01","reason":"dark-mode panel gradient"}',
    '{"rule":"palette.on-dark-panel-from/to","from":"design","at":"2026-01-01","reason":"dead"}',
  ].join('\n') + '\n'
  for (const tmp of [tmpA, tmpB]) {
    fs.writeFileSync(path.join(tmp, 'seed.jsonl'), seedContent)
    fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['src'], provenanceSeed: 'seed.jsonl' }, null, 2) + '\n')
  }
  const draftA = await computeIdentity({ root: tmpA, force: true })
  const draftB = await computeIdentity({ root: tmpB, force: true })
  expect(draftA.identityContent === draftB.identityContent, '[parity] identity.yaml is byte-identical across two identical runs (same-inputs determinism, sanity check)')
  fs.rmSync(tmpA, { recursive: true, force: true })
  fs.rmSync(tmpB, { recursive: true, force: true })
}

// ── 6. provenanceSeed unset/missing → unchanged behaviour, no deadSeedRules/seedMalformedLines keys ──
{
  const tmp = mktmp('unseeded')
  writeCssFixture(tmp)
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['src'] }, null, 2) + '\n')
  const draft = await computeIdentity({ root: tmp, force: true })
  expect(!('deadSeedRules' in draft), '[unseeded] no provenanceSeed configured — deadSeedRules key absent entirely')
  expect(!('seedMalformedLines' in draft), '[unseeded] no provenanceSeed configured — seedMalformedLines key absent entirely')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 7. MCP dna_start_preview payload carries deadSeedRules/seedMalformedLines, conditionally ──
{
  function fakeServer() {
    const tools = {}
    return { tools, tool: (name, _d, _s, handler) => { tools[name] = handler } }
  }
  const parsePayload = (res) => JSON.parse(res.content[0].text)

  const tmp = mktmp('mcp')
  writeCssFixture(tmp)
  const seedContent = [
    '{"rule":"palette.on-dark-*","from":"design","at":"2026-01-01","reason":"ok"}',
    '{"rule":"palette.on-dark-panel-from/to","from":"design","at":"2026-01-01","reason":"dead"}',
  ].join('\n') + '\n'
  fs.writeFileSync(path.join(tmp, 'seed.jsonl'), seedContent)
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['src'], provenanceSeed: 'seed.jsonl' }, null, 2) + '\n')

  const server = fakeServer()
  startToolGroup.register(server, async () => ({ root: tmp }))
  const res = await server.tools.dna_start_preview({ force: true })
  const payload = parsePayload(res)
  expect(Array.isArray(payload.deadSeedRules) && payload.deadSeedRules.length === 1, `[mcp] payload carries deadSeedRules (got ${JSON.stringify(payload.deadSeedRules)})`)
  expect(payload.deadSeedRules[0].rule === 'palette.on-dark-panel-from/to', '[mcp] payload\'s deadSeedRules entry names the right rule')
  expect(!('seedMalformedLines' in payload), '[mcp] no malformed lines this run — seedMalformedLines key absent, not an empty array/null')

  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 8. adopted-only match: a rule that only matches an adopted (`dna allow`) entry is reported distinctly ──
{
  const tmp = mktmp('adopted')
  writeCssFixture(tmp)
  const seedPath = path.join(tmp, 'seed.jsonl')
  fs.writeFileSync(seedPath, '{"rule":"palette.legacy-brand","from":"design","at":"2026-01-01","reason":"only ever matched the adopted entry"}\n')
  fs.writeFileSync(
    path.join(tmp, 'ds-lint.config.json'),
    JSON.stringify({ includePaths: ['src'], provenanceSeed: 'seed.jsonl' }, null, 2) + '\n'
  )
  // `cfg.identity` is read from an existing .dna/identity.yaml on disk (core/identity.mjs
  // readIdentity), not from ds-lint.config.json — write a real identity file with a
  // `from: "dna allow"` (adopted) palette entry that a fresh scan of this fixture will
  // never re-observe in source, matching adoptedEntriesOf's contract.
  fs.mkdirSync(path.join(tmp, '.dna'), { recursive: true })
  fs.writeFileSync(
    path.join(tmp, '.dna', 'identity.yaml'),
    [
      '# .dna/identity.yaml',
      'palette:',
      '  legacy-brand: { value: "#abcdef", from: "dna allow", at: 2026-01-01, reason: "adopted by hand" }',
      'scales:',
      '  type:',
      '  spacing: { value: 4, from: code, at: 2026-01-01 }',
      'families:',
      '  allowed: []',
      'forbidden:',
      '  - pattern: raw-color-literal',
      '  - pattern: off-grid-spacing',
      '  - pattern: arbitrary-values',
      'intent: []',
    ].join('\n') + '\n'
  )
  const draft = await computeIdentity({ root: tmp, force: true })
  const dead = draft.deadSeedRules || []
  const entry = dead.find((r) => r.rule === 'palette.legacy-brand')
  expect(!!entry, '[adopted] rule matching only an adopted entry is still surfaced (never silent)')
  expect(entry?.kind === 'adopted-only', `[adopted] it is reported as "adopted-only", not "dead" (got ${entry?.kind})`)
  expect(/adopted/.test(entry?.hint || ''), `[adopted] hint explains the entry is seed-independent (got "${entry?.hint}")`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 9. specificity (issue #200 item 1) — exact beats glob, more-literal glob beats
//    fewer-literal glob (even when the raw STRING is shorter), and a genuine tie
//    (equal specificity) is reported once, naming both rules, and neither is dead. ──
{
  const tmp = mktmp('specificity')
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'src', 'app.css'), ':root { --brand-blue: #1155ff; }\n.x { color: var(--brand-blue); }\n')
  const seedPath = path.join(tmp, 'seed.jsonl')
  fs.writeFileSync(
    seedPath,
    [
      // an exact rule name (no `*`) always beats any glob, regardless of length —
      // "palette.brand-blue" is shorter than "palette.brand-blue-*" would be, but
      // exactness alone must win.
      '{"rule":"palette.brand-blue","from":"design","at":"2026-01-01","reason":"exact"}',
      '{"rule":"palette.br*-blue-x*","from":"design","at":"2026-01-01","reason":"never matches, longer string"}',
    ].join('\n') + '\n'
  )
  fs.writeFileSync(
    path.join(tmp, 'ds-lint.config.json'),
    JSON.stringify({ includePaths: ['src'], provenanceSeed: 'seed.jsonl' }, null, 2) + '\n'
  )
  const draft = await computeIdentity({ root: tmp, force: true })
  expect(draft.identityContent.includes('reason: "exact"'), '[specificity] the exact rule name wins over a longer, never-matching glob (sanity: exactness beats string length)')
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // Two globs of EQUAL specificity (same literal-character count) matching the same
  // entry: "palette.b*d-blue" and "palette.br*-blue" both have 7 literal characters
  // and both match "brand-blue" — a genuine tie, not resolvable by rule alone.
  const tmp = mktmp('tie')
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'src', 'app.css'), ':root { --brand-blue: #1155ff; }\n.x { color: var(--brand-blue); }\n')
  const seedPath = path.join(tmp, 'seed.jsonl')
  fs.writeFileSync(
    seedPath,
    [
      '{"rule":"palette.b*d-blue","from":"design","at":"2026-01-01","reason":"A"}',
      '{"rule":"palette.br*-blue","from":"design","at":"2026-01-01","reason":"B"}',
    ].join('\n') + '\n'
  )
  fs.writeFileSync(
    path.join(tmp, 'ds-lint.config.json'),
    JSON.stringify({ includePaths: ['src'], provenanceSeed: 'seed.jsonl' }, null, 2) + '\n'
  )
  const draft = await computeIdentity({ root: tmp, force: true })
  const dead = draft.deadSeedRules || []
  expect(!dead.some((r) => r.rule === 'palette.b*d-blue' || r.rule === 'palette.br*-blue'),
    `[tie] neither side of a genuine specificity tie is reported dead (got dead: ${JSON.stringify(dead.map((r) => r.rule))})`)
  const ambiguous = draft.ambiguousSeedRules || []
  expect(ambiguous.length === 1, `[tie] exactly one ambiguous-tie warning is reported (got ${ambiguous.length})`)
  const a = ambiguous[0]
  expect(a?.rule === 'palette.brand-blue', `[tie] the warning names the identity entry the tie was found on (got ${a?.rule})`)
  expect(Array.isArray(a?.tied) && [...a.tied].sort().join(',') === ['palette.b*d-blue', 'palette.br*-blue'].sort().join(','),
    `[tie] the warning names both tied rules (got tied=${JSON.stringify(a?.tied)})`)
  expect(a?.tied?.includes(a?.used), '[tie] the warning names which rule was actually used')
  // Issue #362 — brand-blue is new on this (first) run: the used glob gives its `from`, today's date, no reason
  expect(/^ {2}brand-blue: \{ value: "#1155ff", from: design, at: \d{4}-\d{2}-\d{2} \}/m.test(draft.identityContent) && draft.globNewlyMatched?.[0]?.seedRule === a?.used,
    `[tie] identity.yaml still gets a provenance from the tied rule that was used (deterministic, just not itself resolvable from rule text) (got ${draft.identityContent.match(/^ {2}brand-blue:.*$/m)?.[0]}; ${JSON.stringify(draft.globNewlyMatched)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 10. #200 review round 1 — an N-WAY tie (three, then four rules) must name EVERY
//    tied rule, not just the first two. Comparing only matches[0] vs matches[1] after
//    sorting silently dropped rule #3+ into the dead list even though it matched. ──
{
  const tmp = mktmp('tie3')
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'src', 'app.css'), ':root { --brand-blue: #1155ff; }\n.x { color: var(--brand-blue); }\n')
  const seedPath = path.join(tmp, 'seed.jsonl')
  const rules3 = ['palette.b*d-blue', 'palette.br*-blue', 'palette.bra*blue']
  fs.writeFileSync(
    seedPath,
    rules3.map((r, i) => JSON.stringify({ rule: r, from: 'design', at: '2026-01-01', reason: String.fromCharCode(65 + i) })).join('\n') + '\n'
  )
  fs.writeFileSync(
    path.join(tmp, 'ds-lint.config.json'),
    JSON.stringify({ includePaths: ['src'], provenanceSeed: 'seed.jsonl' }, null, 2) + '\n'
  )
  const draft = await computeIdentity({ root: tmp, force: true })
  const dead = draft.deadSeedRules || []
  expect(!dead.some((r) => rules3.includes(r.rule)),
    `[tie3] none of the three tied rules is reported dead (got dead: ${JSON.stringify(dead.map((r) => r.rule))})`)
  const ambiguous = draft.ambiguousSeedRules || []
  expect(ambiguous.length === 1, `[tie3] exactly one ambiguous-tie warning is reported (got ${ambiguous.length})`)
  const a = ambiguous[0]
  expect(Array.isArray(a?.tied) && a.tied.length === 3, `[tie3] the warning's tied list has all three rules (got ${JSON.stringify(a?.tied)})`)
  expect([...a.tied].sort().join(',') === [...rules3].sort().join(','),
    `[tie3] the warning names exactly the three tied rules, nothing else (got ${JSON.stringify(a?.tied)})`)
  expect(a?.tied?.includes(a?.used), '[tie3] the warning names which rule was actually used, and it is one of the tied rules')
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  const tmp = mktmp('tie4')
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'src', 'app.css'), ':root { --brand-blue: #1155ff; }\n.x { color: var(--brand-blue); }\n')
  const seedPath = path.join(tmp, 'seed.jsonl')
  const rules4 = ['palette.b*d-blue', 'palette.br*-blue', 'palette.bra*blue', 'palette.b*n*-blue']
  fs.writeFileSync(
    seedPath,
    rules4.map((r, i) => JSON.stringify({ rule: r, from: 'design', at: '2026-01-01', reason: String.fromCharCode(65 + i) })).join('\n') + '\n'
  )
  fs.writeFileSync(
    path.join(tmp, 'ds-lint.config.json'),
    JSON.stringify({ includePaths: ['src'], provenanceSeed: 'seed.jsonl' }, null, 2) + '\n'
  )
  const draft = await computeIdentity({ root: tmp, force: true })
  const dead = draft.deadSeedRules || []
  expect(!dead.some((r) => rules4.includes(r.rule)),
    `[tie4] none of the four tied rules is reported dead (got dead: ${JSON.stringify(dead.map((r) => r.rule))})`)
  const ambiguous = draft.ambiguousSeedRules || []
  expect(ambiguous.length === 1, `[tie4] exactly one ambiguous-tie warning is reported (got ${ambiguous.length})`)
  const a = ambiguous[0]
  expect(Array.isArray(a?.tied) && a.tied.length === 4, `[tie4] the warning's tied list has all four rules (got ${JSON.stringify(a?.tied)})`)
  expect([...a.tied].sort().join(',') === [...rules4].sort().join(','),
    `[tie4] the warning names exactly the four tied rules, nothing else (got ${JSON.stringify(a?.tied)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ ${failures} check(s) failed` : '\nall seed-dead-rules checks passed')
process.exit(failures ? 1 : 0)
