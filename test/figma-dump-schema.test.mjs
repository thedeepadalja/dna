#!/usr/bin/env node
/**
 * Issue #145 — the Figma frame dump gets an explicit schema + fail-loud validation.
 *
 * The dump (`<cacheDir>/<screen>.figma.json` for gen-manifest, and the `shapes.dump`
 * file for `dna shapes`) arrives from an external Figma MCP session — dna only validates
 * a committed file, never fetches it. Before this, a truncated / wrong-shape / partial
 * dump flowed straight through and produced a partial-or-empty structural result that
 * read as SUCCESS — the exact false-green class the 0.2.x arc killed elsewhere. This
 * suite proves each malformation class now fails loud (`✗`, non-zero, names the file +
 * node/field), that a well-formed dump is unchanged, that ABSENT ≠ malformed (tri-state
 * middle stays the honest no-op), and that the OPTIONAL forward-compat value fields
 * (fills/cornerRadius/fontSize/spacing) validate fine and are ignored today.
 *
 * All fixtures run the REAL binaries (`bin/dna.mjs gen-manifest` / `check --only=manifest`
 * / `shapes`) in throwaway tmp dirs, never the repo.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

function runBin(args, cwd) {
  try { return { code: 0, stdout: execFileSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' }), stderr: '' } }
  catch (e) { return { code: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stdout != null ? (e.stderr ?? '') : String(e) } }
}
const mktmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `dna-dumpschema-${name}-`))

// helpers to lay down a scratch project for each consumer
function sectionProject(dumpValue, { asJson = false } = {}) {
  const tmp = mktmp('section')
  fs.writeFileSync(path.join(tmp, 'manifest.config.json'), JSON.stringify({ manifestDir: 'manifests', cacheDir: '.dna/figma', screens: { home: { figma: 'x', page: 'pages/Home.tsx' } } }))
  if (dumpValue !== undefined) {
    fs.mkdirSync(path.join(tmp, '.dna', 'figma'), { recursive: true })
    fs.writeFileSync(path.join(tmp, '.dna', 'figma', 'home.figma.json'), asJson ? dumpValue : JSON.stringify(dumpValue))
  }
  return tmp
}
function shapesProject(dumpValue, { asJson = false } = {}) {
  const tmp = mktmp('shapes')
  fs.writeFileSync(path.join(tmp, 'manifest.config.json'), JSON.stringify({ shapes: { dump: '.dna/figma/shapes.json', minOccurrences: 2, minFrames: 1, minNodes: 2 } }))
  fs.mkdirSync(path.join(tmp, '.dna', 'figma'), { recursive: true })
  fs.writeFileSync(path.join(tmp, '.dna', 'figma', 'shapes.json'), asJson ? dumpValue : JSON.stringify(dumpValue))
  return tmp
}
const rm = (t) => fs.rmSync(t, { recursive: true, force: true })

console.log('\nfigma-dump-schema (issue #145) — a malformed/partial/wrong-shape dump never produces a green tick; absence stays the honest no-op; optional value fields are forward-compat')

// ── 1. Well-formed SECTION dump (realistic multi-section) → validates, correct order ──
{
  const tmp = sectionProject([
    { name: 'Header logo', x: 0, y: -10 },        // non-section child, no y-rule on it
    { name: 'Sec-Hero', y: 0 },
    { name: 'Sec-Features', y: 240 },
    { name: 'Sec-Pricing', y: 900 },
    { name: 'Sec-Footer', y: 1600 },
  ])
  const r = runBin(['gen-manifest', 'home'], tmp)
  expect(r.code === 0, `[wellformed-section] gen-manifest exits clean (code=${r.code})\n${r.stdout}${r.stderr}`)
  const m = JSON.parse(fs.readFileSync(path.join(tmp, 'manifests', 'home.json'), 'utf8'))
  expect(JSON.stringify(m.sections) === JSON.stringify(['hero', 'features', 'pricing', 'footer']), `[wellformed-section] sections in y-order (got ${JSON.stringify(m.sections)})`)
  // roundtrip: check:manifest consumes the validated manifest and behaves as today
  fs.mkdirSync(path.join(tmp, 'pages'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'pages', 'Home.tsx'), `export const Home = () => (<div><div data-section="hero"/><div data-section="features"/><div data-section="pricing"/><div data-section="footer"/></div>)\n`)
  const c = runBin(['check', '--only=manifest'], tmp)
  expect(c.code === 0, `[wellformed-section] check:manifest exits clean on matching page (code=${c.code})\n${c.stdout}${c.stderr}`)
  rm(tmp)
}

// ── 2. Section dump that isn't a JSON array (object/string/number) → hard error ───────
for (const [label, value, asJson] of [['object', '{"frames":[]}', true], ['string', '"nope"', true], ['number', '42', true]]) {
  const tmp = sectionProject(value, { asJson })
  const r = runBin(['gen-manifest', 'home'], tmp)
  const out = r.stdout + r.stderr
  expect(r.code === 1, `[not-array:${label}] exits non-zero (code=${r.code})`)
  expect(/invalid-dump-shape/.test(out), `[not-array:${label}] named invalid-dump-shape, not a green tick\n${out}`)
  expect(/home\.figma\.json/.test(out), `[not-array:${label}] names the offending file`)
  expect(!fs.existsSync(path.join(tmp, 'manifests', 'home.json')), `[not-array:${label}] no manifest written`)
  rm(tmp)
}

// ── 3. Truncated/partial section dump (a node missing required `name`) → names it ─────
{
  const tmp = sectionProject([{ name: 'Sec-Hero', y: 0 }, { y: 100 }, { name: 'Sec-Footer', y: 200 }])
  const r = runBin(['gen-manifest', 'home'], tmp)
  const out = r.stdout + r.stderr
  expect(r.code === 1, `[truncated-section] exits non-zero (code=${r.code})`)
  expect(/invalid-frame-data/.test(out), `[truncated-section] invalid-frame-data reason\n${out}`)
  expect(/\[1\]/.test(out) && /name/.test(out), `[truncated-section] names the bad node index + field\n${out}`)
  expect(!fs.existsSync(path.join(tmp, 'manifests', 'home.json')), '[truncated-section] no partial manifest written')
  rm(tmp)
}

// ── 4. EMPTY-array dump vs ABSENT dump → distinct outcomes ────────────────────────────
{
  const empty = sectionProject([])
  const re = runBin(['gen-manifest', 'home'], empty)
  expect(re.code === 0, `[empty-vs-absent] empty-but-valid array is honest, exits 0 (code=${re.code})\n${re.stdout}${re.stderr}`)
  const m = JSON.parse(fs.readFileSync(path.join(empty, 'manifests', 'home.json'), 'utf8'))
  expect(Array.isArray(m.sections) && m.sections.length === 0, '[empty-vs-absent] empty dump → empty sections, truthfully')
  rm(empty)

  const absent = sectionProject(undefined) // no dump file at all
  const ra = runBin(['gen-manifest', 'home'], absent)
  const outA = ra.stdout + ra.stderr
  expect(ra.code === 1, `[empty-vs-absent] absent dump exits non-zero via existing "run the extractor first" (code=${ra.code})`)
  expect(/run the extractor first/.test(outA), `[empty-vs-absent] absent → existing no-op-ish message, distinct state\n${outA}`)
  expect(!/invalid-dump-shape|invalid-frame-data/.test(outA), '[empty-vs-absent] absent is NOT reported as malformed (tri-state middle)')
  rm(absent)
}

// ── 5. Section dump carrying OPTIONAL value fields → validates fine, ignored today ────
{
  const tmp = sectionProject([
    { name: 'Sec-Hero', y: 0, fills: [{ type: 'SOLID', hex: '#1122ff' }], cornerRadius: 8, fontSize: 32, spacing: 12 },
    { name: 'Sec-Footer', y: 500, fills: '#000000', cornerRadius: 0 },
  ])
  const r = runBin(['gen-manifest', 'home'], tmp)
  expect(r.code === 0, `[optional-values-section] present-but-unused value fields do not error (code=${r.code})\n${r.stdout}${r.stderr}`)
  const m = JSON.parse(fs.readFileSync(path.join(tmp, 'manifests', 'home.json'), 'utf8'))
  expect(JSON.stringify(m.sections) === JSON.stringify(['hero', 'footer']), '[optional-values-section] structure-only output unchanged, value fields ignored')
  rm(tmp)
}

// ── 5b. A malformed OPTIONAL field (present but wrong type) → caught (design law) ─────
{
  const tmp = sectionProject([{ name: 'Sec-Hero', y: 0, cornerRadius: 'round' }])
  const r = runBin(['gen-manifest', 'home'], tmp)
  const out = r.stdout + r.stderr
  expect(r.code === 1, `[bad-optional] a present-but-mistyped value field fails loud (code=${r.code})`)
  expect(/cornerRadius/.test(out), `[bad-optional] names the offending optional field\n${out}`)
  rm(tmp)
}

// ── 6. #117 regression — missing/non-numeric `y` on a section child, now via schema ──
{
  const tmp = sectionProject([{ name: 'Sec-Hero', y: 0 }, { name: 'Sec-Footer' }])
  const r = runBin(['gen-manifest', 'home'], tmp)
  const out = r.stdout + r.stderr
  expect(r.code === 1, `[y-regression] missing y still fails (code=${r.code})`)
  expect(/invalid-frame-data/.test(out), '[y-regression] still invalid-frame-data reason')
  expect(/Sec-Footer/.test(out) && /y/.test(out), `[y-regression] names the child + y\n${out}`)
  rm(tmp)
}

// ══ dna shapes (FRAME dump — object-with-frames) ═════════════════════════════════════

// ── 7. Well-formed frame dump → shapes runs clean ────────────────────────────────────
{
  const card = { type: 'FRAME', name: 'Card', children: [{ type: 'TEXT', name: 'title' }, { type: 'TEXT', name: 'body' }] }
  const tmp = shapesProject({ frames: [
    { name: 'Home', children: [structuredClone(card), structuredClone(card)] },
    { name: 'About', children: [structuredClone(card)] },
  ] })
  const r = runBin(['shapes'], tmp)
  expect(r.code === 0, `[wellformed-frame] shapes exits clean (code=${r.code})\n${r.stdout}${r.stderr}`)
  expect(/frame\(s\) scanned/.test(r.stdout), '[wellformed-frame] produced a real scan report')
  rm(tmp)
}

// ── 8. Frame dump that isn't an object-with-frames (an array) → hard error ────────────
{
  const tmp = shapesProject([{ type: 'FRAME' }])
  const r = runBin(['shapes'], tmp)
  const out = r.stdout + r.stderr
  expect(r.code === 1, `[frame-not-object] exits non-zero (code=${r.code})`)
  expect(/invalid-dump-shape/.test(out), `[frame-not-object] named invalid-dump-shape\n${out}`)
  expect(/shapes\.json/.test(out), '[frame-not-object] names the offending file')
  rm(tmp)
}

// ── 9. Frame dump with a node missing required `type` → names the node path ───────────
{
  const tmp = shapesProject({ frames: [{ name: 'Home', children: [{ type: 'FRAME', children: [{ name: 'no-type-here' }] }] }] })
  const r = runBin(['shapes'], tmp)
  const out = r.stdout + r.stderr
  expect(r.code === 1, `[frame-missing-type] exits non-zero (code=${r.code})`)
  expect(/invalid-frame-data/.test(out), '[frame-missing-type] invalid-frame-data reason')
  expect(/frames\[0\]\.children\[0\]\.children\[0\]/.test(out) && /type/.test(out), `[frame-missing-type] names the exact node path + field\n${out}`)
  rm(tmp)
}

// ── 10. Frame dump with non-array `children` → caught ────────────────────────────────
{
  const tmp = shapesProject({ frames: [{ name: 'Home', children: [{ type: 'FRAME', children: 'oops' }] }] })
  const r = runBin(['shapes'], tmp)
  const out = r.stdout + r.stderr
  expect(r.code === 1, `[frame-bad-children] exits non-zero (code=${r.code})`)
  expect(/children.*must be an array/.test(out), `[frame-bad-children] names the children-type problem\n${out}`)
  rm(tmp)
}

// ── 11. Frame dump carrying OPTIONAL value fields → validates fine, ignored ───────────
{
  const node = (t) => ({ type: t, name: t, fills: [{ hex: '#abcdef' }], cornerRadius: 4, fontSize: 14, spacing: 8 })
  const card = { ...node('FRAME'), children: [node('TEXT'), node('TEXT')] }
  const tmp = shapesProject({ frames: [{ name: 'Home', children: [structuredClone(card), structuredClone(card)] }] })
  const r = runBin(['shapes'], tmp)
  expect(r.code === 0, `[optional-values-frame] present-but-unused value fields do not error (code=${r.code})\n${r.stdout}${r.stderr}`)
  expect(/frame\(s\) scanned/.test(r.stdout), '[optional-values-frame] structure-only scan still runs')
  rm(tmp)
}

// ── 12. ABSENT frame dump → existing honest no-op skip (exit 0), NOT a malformed error ─
{
  const tmp = mktmp('shapes-absent')
  fs.writeFileSync(path.join(tmp, 'manifest.config.json'), JSON.stringify({ shapes: { dump: '.dna/figma/shapes.json' } }))
  const r = runBin(['shapes'], tmp)
  const out = r.stdout + r.stderr
  expect(r.code === 2, `[frame-absent] absent dump stays the honest no-op skip, exit 2 since #500 — nothing checked (code=${r.code})`)
  expect(/skipped/.test(out) && !/invalid-dump-shape|invalid-frame-data/.test(out), `[frame-absent] reported as skipped, not malformed (tri-state middle)\n${out}`)
  rm(tmp)
}

console.log(failures ? `\n✗ figma-dump-schema: ${failures} failure(s)\n` : '\n✓ figma-dump-schema: all checks passed\n')
process.exit(failures ? 1 : 0)
