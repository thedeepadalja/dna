#!/usr/bin/env node
/**
 * Issue #289 — an observed value `dna start` cannot name (`unnamable-observed-color`) that
 * the project already decided on with a `ds-lint-ignore` is reported as decided, with the
 * recorded reason, instead of being offered for adoption:
 *
 *   - every site covered  → the line says so and shows the reason, no `dna allow` suggestion;
 *   - some covered        → it says both, with the counts and the bare sites;
 *   - none covered        → the line is what it always was;
 *   - the value stays listed and counted either way, and the structured `skipped.files[]`
 *     entry carries `ignored` only when a site is covered.
 *
 * "Covered" is the checker's own answer: the findings `dna check` would raise on the site
 * (`checkDecl`) all suppressed by `matchIgnore` / `matchBlock`. An ignore for another rule,
 * and a ledger line in decisions.jsonl (which `dna check` WRITES and never reads back), do
 * not cover anything.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, computeIdentity, runLint } from '../core/index.mjs'
import { jstsUnavailable } from '../core/resolvers.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
// #330 — the readers this file calls directly (outside a command) use the typescript found from here
await loadDefaultTypescript()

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
console.log('\nstart-ignored-observed (issue #289) — a value an ignore already covers is reported as decided')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const rgba = (a) => `rgba(255, 255, 255, ${a})`
function project(name, files, config = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-ignored-observed-${name}-`))
  w(tmp, 'ds-lint.config.json', JSON.stringify({ includePaths: ['components'], tokenSources: ['styles/*.css'], ...config }))
  w(tmp, 'styles/t.css', ':root { --ink: #111111; }\n')
  for (const [f, c] of Object.entries(files)) w(tmp, f, c)
  return tmp
}
const lineFor = (out, value) => out.split('\n').find((l) => l.startsWith(`  ⚠ unnamable-observed-color: ${value} —`)) ?? ''
const entryFor = (skipped, value) => skipped?.files.find((f) => f.file === value)
const ADOPT = (value) => `adopt it deliberately with \`dna allow color ${JSON.stringify(value)}`

const css = [
  `.one { border: 1px solid ${rgba(0.1)}; } /* ds-lint-ignore-line color-family-allowlist: white hairline */`,
  '/* ds-lint-ignore-next-line: overlay on the hero */',
  `.two { background: ${rgba(0.2)}; }`,
  '/* ds-lint-ignore-start color-family-allowlist — glass panel */',
  `.three { background: ${rgba(0.3)}; }`,
  `.three-b { border-color: ${rgba(0.3)}; }`,
  '/* ds-lint-ignore-end */',
  `.four { background: ${rgba(0.4)}; }`,
  `.five { background: ${rgba(0.5)}; } /* ds-lint-ignore-line color-family-allowlist: kept */`,
  `.five-b { background: ${rgba(0.5)}; }`,
  `.six { background: ${rgba(0.6)}; } /* ds-lint-ignore-line prefer-token: not the rule that fires */`,
  `.seven { background: ${rgba(0.7)}; }`,
  `.eight { background: linear-gradient(${rgba(0.8)}, ${rgba(0.8)}); } /* ds-lint-ignore-line color-family-allowlist: twice on one line */`,
  '',
].join('\n')

// ── the six shapes ──
{
  const tmp = project('shapes', { 'components/a.css': css })
  // the ledger records what `dna check` suppressed; it is never read back as an ignore
  w(tmp, '.dna/decisions.jsonl', JSON.stringify({ type: 'ignore', rule: 'color-family-allowlist', scope: 'components/a.css', value: rgba(0.7), reason: 'ledger only' }) + '\n')
  const { out, ret } = await capture(() => runStart({ root: tmp }))

  let l = lineFor(out, rgba(0.1))
  expect(/its one site carries a ds-lint-ignore \(ignored at components\/a\.css:1: "white hairline"\) — nothing to adopt$/.test(l) && !l.includes('dna allow'), `[inline] same-line ignore: said so, with its reason, no adoption suggestion (got ${JSON.stringify(l.slice(100))})`)
  l = lineFor(out, rgba(0.2))
  expect(/ignored at components\/a\.css:3: "overlay on the hero"\) — nothing to adopt$/.test(l), `[next-line] a next-line ignore covers the line below (got ${JSON.stringify(l.slice(100))})`)
  l = lineFor(out, rgba(0.3))
  expect(/all 2 sites carry a ds-lint-ignore \(ignored at components\/a\.css:5, components\/a\.css:6: "glass panel"\) — nothing to adopt$/.test(l), `[block] a block ignore covers every site in it, one reason (got ${JSON.stringify(l.slice(100))})`)
  l = lineFor(out, rgba(0.4))
  expect(l.endsWith(`; ${ADOPT(rgba(0.4))} --as <name> --why <reason>\``) && !/ds-lint-ignore/.test(l), `[bare] a bare literal is exactly the line it always was (got ${JSON.stringify(l.slice(100))})`)
  l = lineFor(out, rgba(0.5))
  expect(/1 of 2 sites carries a ds-lint-ignore \(ignored at components\/a\.css:9: "kept"\) and 1 is bare \(components\/a\.css:10\) — adopt it deliberately/.test(l), `[mixed] covered at one site and bare at another says both, with the bare site (got ${JSON.stringify(l.slice(100))})`)
  l = lineFor(out, rgba(0.6))
  expect(l.includes(ADOPT(rgba(0.6))) && !/ds-lint-ignore/.test(l), '[other rule] an ignore for a rule that does not fire there covers nothing')
  l = lineFor(out, rgba(0.7))
  expect(l.includes(ADOPT(rgba(0.7))) && !/ds-lint-ignore|ledger/.test(l), '[ledger] a decisions.jsonl line alone covers nothing: dna check does not read the ledger as an ignore')

  l = lineFor(out, rgba(0.8))
  expect(/all 2 sites carry a ds-lint-ignore \(ignored at components\/a\.css:13 \(×2\): "twice on one line"\) — nothing to adopt$/.test(l), `[twice] a value twice on one line: the location once with its count, the site total still 2 (got ${JSON.stringify(l.slice(100))})`)

  // listed and counted, never hidden
  expect(/· 8 value\(s\) skipped \(8 unnamable-observed-color\) — see warnings/.test(out), '[counted] all 8 values are still in the headline count')
  expect(ret.skipped.count === 8 && ret.skipped.files.length === 8, '[counted] …and in the result')

  // the structured entry
  const f1 = entryFor(ret.skipped, rgba(0.1)), f3 = entryFor(ret.skipped, rgba(0.3)), f5 = entryFor(ret.skipped, rgba(0.5))
  expect(JSON.stringify(f1.ignored) === JSON.stringify({ sites: 1, covered: 1, bare: 0, at: [{ file: 'components/a.css', line: 1, via: 'inline', reason: 'white hairline' }] }), `[structured] fully covered: ignored carries the site, kind and reason (got ${JSON.stringify(f1.ignored)})`)
  expect(f3.ignored.covered === 2 && f3.ignored.at.every((a) => a.via === 'block' && a.reason === 'glass panel'), '[structured] a block site is via "block"')
  expect(f5.ignored.sites === 2 && f5.ignored.covered === 1 && f5.ignored.bare === 1 && JSON.stringify(f5.ignored.bareAt) === '[{"file":"components/a.css","line":10}]', `[structured] mixed: the counts and the bare site (got ${JSON.stringify(f5.ignored)})`)
  for (const a of [0.4, 0.6, 0.7]) expect(!('ignored' in entryFor(ret.skipped, rgba(a))), `[structured] no ignored key when nothing covers ${rgba(a)}`)
  expect(Object.keys(entryFor(ret.skipped, rgba(0.4))).join() === 'file,reason,detail', '[structured] a bare entry has the keys it always had')

  // `dna check` agrees on which of these it would flag
  const lint = await runLint({ root: tmp, audit: true })
  const flagged = new Set([...(lint.errors || []), ...(lint.warnings || [])].filter((e) => e.rule === 'color-family-allowlist').map((e) => e.value.replace(/^background: /, '')))
  const bare = [0.4, 0.5, 0.6, 0.7].map(rgba)
  expect(bare.every((v) => flagged.has(v)) && ![0.1, 0.2, 0.3].map(rgba).some((v) => flagged.has(v)), `[agreement] dna check raises findings for exactly the values that still have a bare site (flagged: ${[...flagged].join(' | ')})`)

  // the MCP preview draws on the same entry
  const draft = await computeIdentity({ root: tmp, force: true })
  expect(JSON.stringify(entryFor(draft.skipped, rgba(0.1)).ignored) === JSON.stringify(f1.ignored) && !('ignored' in entryFor(draft.skipped, rgba(0.4))), '[preview] computeIdentity (dna_start_preview) carries the same field, absent when nothing is covered')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── an identity exists: the same answer on a --force run ──
{
  const tmp = project('force', { 'components/a.css': css })
  await capture(() => runStart({ root: tmp }))
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  expect(/its one site carries a ds-lint-ignore/.test(lineFor(out, rgba(0.1))), '[--force] a --force run says the same')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── a rule set to off raises nothing, so there is nothing to ignore ──
{
  const tmp = project('off', { 'components/a.css': css }, { rules: { 'color-family-allowlist': { severity: 'off' } } })
  const { out } = await capture(() => runStart({ root: tmp }))
  expect(lineFor(out, rgba(0.1)).includes(ADOPT(rgba(0.1))), '[rule off] with color-family-allowlist off the checker raises nothing there, so no ignore is reported')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── JS/TS: a Tailwind arbitrary colour, same reader ──
if (!jstsUnavailable()) {
  const tsx = [
    `export const A = () => <div className="bg-[rgba(1,2,3,0.1)]" /> // ds-lint-ignore-line color-family-allowlist: scrim`,
    `export const B = () => <div className="bg-[rgba(1,2,3,0.2)]" />`,
    '',
  ].join('\n')
  const tmp = project('tsx', { 'components/a.tsx': tsx })
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  expect(/its one site carries a ds-lint-ignore \(ignored at components\/a\.tsx:1: "scrim"\) — nothing to adopt$/.test(lineFor(out, 'rgba(1,2,3,0.1)')) && lineFor(out, 'rgba(1,2,3,0.2)').includes('dna allow color') && ret.skipped.count === 2, `[tsx] the JS/TS pass reads the same ignore (got ${JSON.stringify(out.split('\n').filter((l) => /unnamable/.test(l)))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── #298: a long list of sites is cut to the first 5 in the printed line; --all and the result keep every one ──
{
  const many = [
    '/* ds-lint-ignore-start color-family-allowlist — glass */',
    ...Array.from({ length: 7 }, (_, i) => `.g${i} { background: ${rgba(0.3)}; }`),
    '/* ds-lint-ignore-end */',
    ...Array.from({ length: 6 }, (_, i) => `.b${i} { background: ${rgba(0.3)}; }`),
    `.few { background: ${rgba(0.2)}; } /* ds-lint-ignore-line color-family-allowlist: five or fewer */`,
    '',
  ].join('\n')
  const tmp = project('cap', { 'components/a.css': many })
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  const l = lineFor(out, rgba(0.3))
  const loc = (n) => `components/a.css:${n}`
  expect(l.includes(`7 of 13 sites carry a ds-lint-ignore (ignored at ${[2, 3, 4, 5, 6].map(loc).join(', ')} and 2 more: "glass") and 6 are bare (${[10, 11, 12, 13, 14].map(loc).join(', ')} and 1 more) — adopt it deliberately`) && l.endsWith('(`dna start --force --all` prints every location)') && !l.includes(loc(7)) && !l.includes(loc(15)), `[cap] each list names its first 5 locations, then "and N more", and the line names --all (got ${JSON.stringify(l.slice(100))})`)
  expect(!lineFor(out, rgba(0.2)).includes('--all') && /nothing to adopt$/.test(lineFor(out, rgba(0.2))), '[cap] a list of 5 or fewer is the line it always was')
  const f = entryFor(ret.skipped, rgba(0.3))
  expect(f.detail.includes(`${[2, 3, 4, 5, 6, 7, 8].map(loc).join(', ')}: "glass"`) && f.detail.includes([10, 11, 12, 13, 14, 15].map(loc).join(', ')) && !f.detail.includes(' more') && f.ignored.at.length === 7 && f.ignored.bareAt.length === 6 && Object.keys(f).join() === 'file,reason,detail,ignored', `[cap] the result's detail and ignored.at / bareAt hold every location, and the entry has no new key (got ${JSON.stringify(f.detail.slice(100))})`)
  const preview = await computeIdentity({ root: tmp, force: true })
  expect(entryFor(preview.skipped, rgba(0.3)).detail === f.detail && JSON.stringify(preview.skipped) === JSON.stringify(ret.skipped), '[cap] the preview carries the full list, as the result does')
  const full = await capture(() => runStart({ root: tmp, all: true, force: true }))
  expect(lineFor(full.out, rgba(0.3)) === `  ⚠ unnamable-observed-color: ${rgba(0.3)} — ${f.detail}`, '[cap] --force --all prints every location')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── no ignore anywhere: the output is untouched ──
{
  const tmp = project('none', { 'components/a.css': `.a { background: ${rgba(0.4)}; }\n` })
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  expect(lineFor(out, rgba(0.4)) === `  ⚠ unnamable-observed-color: ${rgba(0.4)} — observed in usage but dna cannot derive a colour name from it (no conversion to hex — see README "Colour forms"); ${ADOPT(rgba(0.4))} --as <name> --why <reason>\``, '[none] a project with no ignore prints the line it always did')
  expect(Object.keys(ret.skipped.files[0]).join() === 'file,reason,detail', '[none] and the entry has no new key')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ start-ignored-observed: ${failures} failure(s)\n` : '\n✓ start-ignored-observed: all checks passed\n')
process.exit(failures ? 1 : 0)
