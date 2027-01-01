#!/usr/bin/env node
/**
 * Issue #146 — `dna figma diff`: hermetic, advisory STRUCTURAL change detector.
 *
 * Diffs a freshly-produced dump against the committed baseline dump and reports the
 * section delta per screen (added / removed / reordered). Every case runs the REAL binary
 * (`bin/dna.mjs figma diff --fresh=<dir>`) against hand-authored baseline+fresh dump pairs
 * in scratch dirs. Covers: identical→pass, added, removed, reordered (distinct), no
 * baseline→no-op, malformed→loud schema fail, multi-screen (one screen's change never
 * masks another), and hermeticity by construction (no network-capable import).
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
  catch (e) { return { code: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' } }
}
function mktmp(name) { return fs.mkdtempSync(path.join(os.tmpdir(), `dna-figma-diff-${name}-`)) }

// Scaffold a scratch project: manifest.config.json, committed baseline dumps under
// `.dna/figma/`, and fresh dumps under `fresh/`. `screens` maps name → { baseline, fresh }
// arrays of frame-children node objects (or a raw string for the malformed cases).
function scaffold(name, screens, cfgExtra = {}) {
  const tmp = mktmp(name)
  const screenCfg = {}
  for (const s of Object.keys(screens)) screenCfg[s] = { figma: 'x', page: `pages/${s}.tsx` }
  fs.writeFileSync(path.join(tmp, 'manifest.config.json'), JSON.stringify({ cacheDir: '.dna/figma', screens: screenCfg, ...cfgExtra }))
  fs.mkdirSync(path.join(tmp, '.dna', 'figma'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'fresh'), { recursive: true })
  for (const [s, { baseline, fresh }] of Object.entries(screens)) {
    if (baseline !== undefined) fs.writeFileSync(path.join(tmp, '.dna', 'figma', `${s}.figma.json`), typeof baseline === 'string' ? baseline : JSON.stringify(baseline))
    if (fresh !== undefined) fs.writeFileSync(path.join(tmp, 'fresh', `${s}.figma.json`), typeof fresh === 'string' ? fresh : JSON.stringify(fresh))
  }
  return tmp
}
const sec = (name, y) => ({ name: `Sec-${name}`, y })

console.log('\nfigma-diff (issue #146) — hermetic advisory structural change detector: sections added/removed/reordered, tri-state (middle never green)')

// ── 1. structurally identical → pass, no delta, exit 0 ───────────────────────────────
{
  const base = [sec('Hero', 0), sec('Body', 100), sec('Footer', 200)]
  const tmp = scaffold('identical', { home: { baseline: base, fresh: base } })
  const r = runBin(['figma', 'diff', '--fresh=fresh'], tmp)
  expect(r.code === 0, `[identical] exit 0 (code=${r.code})\n${r.stdout}${r.stderr}`)
  expect(/structurally identical/.test(r.stdout), `[identical] reports structurally identical\n${r.stdout}`)
  expect(!/^Δ|\+ added|- removed|~ reordered/m.test(r.stdout), '[identical] no delta lines')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 2. section ADDED → reported as added, advisory exit 0 ────────────────────────────
{
  const tmp = scaffold('added', { home: {
    baseline: [sec('Hero', 0), sec('Footer', 200)],
    fresh: [sec('Hero', 0), sec('Body', 100), sec('Footer', 200)],
  } })
  const r = runBin(['figma', 'diff', '--fresh=fresh'], tmp)
  expect(r.code === 0, `[added] advisory exit 0 (code=${r.code})`)
  expect(/\+ added\s+'body'/.test(r.stdout), `[added] 'body' reported as added\n${r.stdout}`)
  expect(/change detected/.test(r.stdout) && !/structurally identical/.test(r.stdout), '[added] delta summary, not a green identical')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 3. section REMOVED → reported as removed ─────────────────────────────────────────
{
  const tmp = scaffold('removed', { home: {
    baseline: [sec('Hero', 0), sec('Body', 100), sec('Footer', 200)],
    fresh: [sec('Hero', 0), sec('Footer', 200)],
  } })
  const r = runBin(['figma', 'diff', '--fresh=fresh'], tmp)
  expect(r.code === 0, `[removed] advisory exit 0 (code=${r.code})`)
  expect(/- removed\s+'body'/.test(r.stdout), `[removed] 'body' reported as removed\n${r.stdout}`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 4. sections REORDERED (same set, new y-order) → distinct from add/remove ──────────
{
  const tmp = scaffold('reordered', { home: {
    baseline: [sec('Hero', 0), sec('Body', 100), sec('Footer', 200)],
    fresh: [sec('Hero', 0), sec('Footer', 100), sec('Body', 200)], // Body/Footer swapped
  } })
  const r = runBin(['figma', 'diff', '--fresh=fresh'], tmp)
  expect(r.code === 0, `[reordered] advisory exit 0 (code=${r.code})`)
  expect(/~ reordered/.test(r.stdout), `[reordered] reported as reordered\n${r.stdout}`)
  expect(!/\+ added|- removed/.test(r.stdout), '[reordered] NOT reported as add/remove (distinct category)')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 5. no baseline dump → honest no-op naming the reason, never a ✓, never a crash ───
{
  const tmp = scaffold('no-baseline', { home: { fresh: [sec('Hero', 0)] } }) // baseline omitted
  const r = runBin(['figma', 'diff', '--fresh=fresh'], tmp)
  // #500 — nothing was compared: exit 2 (the exit contract), --allow-empty restores 0
  expect(r.code === 2 && /dna figma diff checked nothing — exit 2/.test(r.stderr), `[no-baseline] does not crash, exit 2 — nothing compared (code=${r.code})\n${r.stderr}`)
  expect(runBin(['figma', 'diff', '--fresh=fresh', '--allow-empty'], tmp).code === 0, '[no-baseline] --allow-empty: exit 0')
  expect(/no committed baseline dump/.test(r.stdout), `[no-baseline] names the reason\n${r.stdout}`)
  expect(!/✓/.test(r.stdout), '[no-baseline] never a green tick over nothing (tri-state middle)')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 6. malformed fresh dump → fails LOUD via #145 schema, not a silent wrong delta ───
{
  // fresh is parseable JSON but the WRONG shape (an object, not the section array) →
  // #145's validateSectionDump must reject it loud, never fabricate an empty delta.
  const tmp = scaffold('malformed-fresh', { home: {
    baseline: [sec('Hero', 0)],
    fresh: JSON.stringify({ frames: [] }),
  } })
  const r = runBin(['figma', 'diff', '--fresh=fresh'], tmp)
  expect(r.code === 1, `[malformed-fresh] exits non-zero — loud, not silent (code=${r.code})`)
  expect(/invalid-dump-shape|invalid-frame-data/.test(r.stdout + r.stderr), `[malformed-fresh] reported via schema reason\n${r.stdout}${r.stderr}`)
  expect(!/structurally identical|Δ home/.test(r.stdout), '[malformed-fresh] no fabricated delta emitted')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 7. malformed baseline dump → also fails loud (section child missing y) ───────────
{
  const tmp = scaffold('malformed-baseline', { home: {
    baseline: [sec('Hero', 0), { name: 'Sec-Body' }], // missing y on a section child
    fresh: [sec('Hero', 0), sec('Body', 100)],
  } })
  const r = runBin(['figma', 'diff', '--fresh=fresh'], tmp)
  expect(r.code === 1, `[malformed-baseline] exits non-zero (code=${r.code})`)
  expect(/invalid-frame-data/.test(r.stdout + r.stderr), `[malformed-baseline] reported via schema y-check\n${r.stdout}${r.stderr}`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 8. multiple screens → per-screen delta; one screen's change never masks another ──
{
  const tmp = scaffold('multi-screen', {
    home: { // unchanged
      baseline: [sec('Hero', 0), sec('Footer', 100)],
      fresh: [sec('Hero', 0), sec('Footer', 100)],
    },
    about: { // section added
      baseline: [sec('Intro', 0)],
      fresh: [sec('Intro', 0), sec('Team', 100)],
    },
  })
  const r = runBin(['figma', 'diff', '--fresh=fresh'], tmp)
  expect(r.code === 0, `[multi] advisory exit 0 (code=${r.code})`)
  expect(/✓ home:.*structurally identical/.test(r.stdout), `[multi] unchanged 'home' reported identical\n${r.stdout}`)
  expect(/Δ about:/.test(r.stdout) && /\+ added\s+'team'/.test(r.stdout), `[multi] changed 'about' still surfaced — not masked by home\n${r.stdout}`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 9. single-screen selection via positional arg ────────────────────────────────────
{
  const tmp = scaffold('screen-select', {
    home: { baseline: [sec('Hero', 0)], fresh: [sec('Hero', 0), sec('Body', 100)] },
    about: { baseline: [sec('Intro', 0)], fresh: [sec('Intro', 0)] },
  })
  const r = runBin(['figma', 'diff', '--fresh=fresh', 'about'], tmp)
  expect(r.code === 0 && !/home/.test(r.stdout), `[select] only 'about' diffed, 'home' untouched\n${r.stdout}`)
  expect(/structurally identical/.test(r.stdout), '[select] about identical')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 10. no --fresh → usage error (exit 1), not a silent empty pass ───────────────────
{
  const tmp = scaffold('no-fresh-arg', { home: { baseline: [sec('Hero', 0)], fresh: [sec('Hero', 0)] } })
  const r = runBin(['figma', 'diff'], tmp)
  expect(r.code === 1, `[no-fresh-arg] usage error exits 1 (code=${r.code})`)
  expect(/--fresh/.test(r.stdout + r.stderr), '[no-fresh-arg] names the missing --fresh arg')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 11. hermetic by construction: diff.mjs imports nothing network-capable ───────────
{
  const src = fs.readFileSync(path.join(__dirname, '../figma/diff.mjs'), 'utf8')
  const imports = [...src.matchAll(/^import[^\n]*from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1])
  const allowed = new Set(['node:fs', 'node:path', './manifest.mjs', './dump-schema.mjs'])
  const foreign = imports.filter((i) => !allowed.has(i))
  expect(foreign.length === 0, `[hermetic] no network-capable/foreign imports (found: ${foreign.join(', ') || 'none'})`)
  expect(!/node:https?|node:net|node:dgram|fetch\(|XMLHttpRequest|WebSocket/.test(src), '[hermetic] no network primitives referenced in source')
}

console.log(failures ? `\n✗ figma-diff: ${failures} failure(s)\n` : '\n✓ figma-diff: all checks passed\n')
process.exit(failures ? 1 : 0)
