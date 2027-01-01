#!/usr/bin/env node
/**
 * Issue #538 (M3, ADR-0006 §2) — the learn step: usage counts with file spread, saved as
 * `.dna/usage.json` (learned engine only).
 *
 *   [counts]     `dna start` (learned) counts each (kind, prop, normalised value): uses and the set
 *                of files; a variable's definition is not counted
 *   [agree]      `dna check --audit` writes the same counts for the same tree
 *   [round-trip] usage → JSON → usage is the same; `.dna/usage.json` written and read back; the
 *                learned model loads it as Maps; a malformed file is refused with a reason
 *   [small]      below K style-bearing files or U uses: one report line, on start and check; none
 *                at or above both
 *   [link]       a `.dna/usage.json` link leading outside the project is refused (learned), and
 *                ignored by the old engine
 *   [old]        the old engine writes no usage.json and prints no usage line
 *   [declared]   (left from #537) an `@theme` size the project declares is not recorded as an
 *                observed type step by learned `dna start`
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { learn, usageToJSON, usageFromJSON, usageText, smallRepoLine, hasConventionTier, SMALL_REPO, USAGE_VERSION, normalisedValue } from '../core/learn.mjs'
import { writeUsage, readUsage } from '../core/usage-file.mjs'
import { buildModel, loadConfig, runLint } from '../core/index.mjs'

let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nlearn: usage counts with file spread in .dna/usage.json (issue #538)')

const BIN = new URL('../bin/dna.mjs', import.meta.url).pathname
const tmps = []
function project(files, engine = 'learned') { // engine null: no engine key (the default: learned since #694)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-538-'))
  tmps.push(root)
  const all = { 'ds-lint.config.json': JSON.stringify({ ...(engine ? { engine } : {}), includePaths: ['app'], tokenSources: ['app/tokens.scss'] }), ...files }
  for (const [f, c] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  return root
}
const dna = (root, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8' })
const usageOf = (root) => JSON.parse(fs.readFileSync(path.join(root, '.dna/usage.json'), 'utf8'))
const entry = (u, kind, prop, value) => u.entries.find((e) => e.kind === kind && e.prop === prop && e.value === value)

const FILES = {
  'app/tokens.scss': '$brand: #123456;\n.x { padding: 8px; }\n',
  'app/A.tsx': 'export const A = () => <div className="p-4 p-4 bg-[#ff0000]">a</div>\n',
  'app/B.tsx': 'export const B = () => <div className="p-4" style={{ padding: 8 }}>b</div>\n',
  'app/c.css': '.c { padding: 8px; color: #FF0000; }\n',
}

// ── counts ───────────────────────────────────────────────────────────────────────────────────
const root = project(FILES)
{
  const r = dna(root, 'start')
  expect(r.status === 0, `[counts] learned start exits 0 (${r.status})`, r.stderr)
  const u = usageOf(root)
  expect(u.version === USAGE_VERSION, '[counts] usage.json carries its version')
  const p4 = entry(u, 'spacing', 'p', '16px')
  expect(p4?.uses === 3 && JSON.stringify(p4.files) === JSON.stringify(['app/A.tsx', 'app/B.tsx']), '[counts] p-4: 3 uses in 2 files', JSON.stringify(p4))
  const pad = entry(u, 'spacing', 'padding', '8px')
  expect(pad?.uses === 3 && JSON.stringify(pad.files) === JSON.stringify(['app/B.tsx', 'app/c.css', 'app/tokens.scss']), '[counts] padding 8px: 3 uses in 3 files (a style object, two stylesheets)', JSON.stringify(pad))
  const red = u.entries.filter((e) => e.kind === 'color' && e.value === '#ff0000')
  expect(red.length === 2 && red.every((e) => e.uses === 1), '[counts] the same colour under two props is two keys (bg, color), each 1 use', JSON.stringify(red))
  expect(!u.entries.some((e) => e.value === '#123456'), '[counts] a `$brand:` definition is not counted as usage', JSON.stringify(u.entries))
  expect(u.styleBearingFiles === 4 && u.uses === u.entries.reduce((a, e) => a + e.uses, 0), `[counts] 4 style-bearing files, uses is the sum of the entries (${u.uses})`)
  expect(/ℹ usage counts → \.dna\/usage\.json: \d+ uses of \d+ values in 4 style-bearing files \(learned engine\)/.test(r.stdout), '[counts] start names the file it wrote', r.stdout)
  const id = fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8')
  expect(!/usage\.json|uses:/.test(id), '[counts] identity.yaml carries no usage counts')
}

// ── agree: check --audit refreshes the same counts ──────────────────────────────────────────
{
  const before = fs.readFileSync(path.join(root, '.dna/usage.json'), 'utf8')
  fs.writeFileSync(path.join(root, '.dna/usage.json'), '{"version":1,"styleBearingFiles":0,"uses":0,"entries":[]}\n')
  const r = dna(root, 'check', '--record', '--audit')
  expect(fs.readFileSync(path.join(root, '.dna/usage.json'), 'utf8') === before, '[agree] check --audit rewrites usage.json with the counts start wrote', r.stdout)
  fs.writeFileSync(path.join(root, 'app/D.tsx'), 'export const D = () => <div className="p-4">d</div>\n')
  dna(root, 'check', '--record', '--audit')
  expect(entry(usageOf(root), 'spacing', 'p', '16px')?.uses === 4, '[agree] ...and refreshes them after a change (p-4: 4 uses)')
  const diff = dna(root, 'check')
  expect(entry(usageOf(root), 'spacing', 'p', '16px')?.uses === 4 && !/usage counts →/.test(diff.stdout), '[agree] a diff-mode check writes nothing')
  const log = console.log
  console.log = () => {}
  let res
  try { res = await runLint({ root, audit: true }) } finally { console.log = log }
  const lu = res.learnedUsage
  expect(lu?.written === true && lu.file === '.dna/usage.json' && lu.styleBearingFiles === 5 && lu.conventionTier === false && /^small repo:/.test(lu.smallRepo ?? ''), '[agree] the lint result carries learnedUsage', JSON.stringify(lu))
}

// ── fonts: counted, and the first start counts what check --audit counts (review of #538) ────
{
  const f = project({
    'app/c.css': '.c { font-family: "Inter", Sans-Serif; padding: 8px; }\n',
    'app/A.tsx': 'export const A = () => <div className="p-4" style={{ fontFamily: "Roboto" }}>a</div>\n',
  })
  const s = dna(f, 'start')
  const first = fs.readFileSync(path.join(f, '.dna/usage.json'), 'utf8')
  const u = JSON.parse(first)
  expect(s.status === 0 && entry(u, 'fontFamily', 'font-family', 'inter, sans-serif')?.uses === 1 && entry(u, 'fontFamily', 'fontFamily', 'roboto')?.uses === 1, '[fonts] the first learned start counts font families (a stylesheet list, a style object)', first)
  dna(f, 'check', '--record', '--audit')
  expect(fs.readFileSync(path.join(f, '.dna/usage.json'), 'utf8') === first, '[fonts] check --audit after that first start writes the same bytes', fs.readFileSync(path.join(f, '.dna/usage.json'), 'utf8'))
  expect(normalisedValue({ items: [{ type: 'family', name: 'A, B' }, { type: 'var', name: 'font-x' }, { type: 'unknown' }] }) === '"a, b", var(--font-x), ?', '[fonts] a stack: a name with a comma quoted, a var as written, an unread entry as ?')
}

// ── round-trip ───────────────────────────────────────────────────────────────────────────────
{
  const facts = (file, list) => list.map(([kind, prop, value, unit]) => ({ file, line: 1, kind, prop, value, ...(unit ? { unit } : {}) }))
  const u = learn([
    ['b.tsx', facts('b.tsx', [['spacing', 'p', 16, 'px'], ['color', 'bg', '#abcdef'], ['fontFamily', 'font', '  Inter,   sans-serif ']])],
    ['a.tsx', facts('a.tsx', [['spacing', 'p', 16, 'px'], ['spacing', 'm', -0, 'px']])],
  ])
  const back = usageFromJSON(JSON.parse(usageText(u)))
  expect(!back.problem && JSON.stringify(usageToJSON(back.usage)) === JSON.stringify(usageToJSON(u)), '[round-trip] usage → JSON → usage is the same', back.problem)
  const e = [...back.usage.entries.values()].find((x) => x.prop === 'p')
  expect(back.usage.entries instanceof Map && e.files instanceof Set && e.uses === 2 && e.files.size === 2, '[round-trip] read back as Maps, with file sets')
  expect(normalisedValue(-0, 'px') === '0px' && [...u.entries.values()].some((x) => x.value === 'Inter, sans-serif'), '[round-trip] values normalised (-0 → 0, white space collapsed)')
  const tmp = project({ 'app/A.tsx': 'export const A = () => <div />\n' })
  const w = writeUsage(tmp, u)
  const r = readUsage(tmp)
  expect(w.written && JSON.stringify(usageToJSON(r.usage)) === JSON.stringify(usageToJSON(u)), '[round-trip] written to .dna/usage.json and read back', JSON.stringify(w))
  expect(usageText(u) === fs.readFileSync(path.join(tmp, '.dna/usage.json'), 'utf8'), '[round-trip] the same counts write the same bytes')
  const m = await buildModel(loadConfig(tmp), tmp)
  expect(m.usage?.entries instanceof Map && m.usage.entries.size === u.entries.size && m.usage.uses === u.uses, '[round-trip] the learned model loads it as Maps (model.usage)')
  for (const [bad, why] of [['{"version":2,"styleBearingFiles":0,"uses":0,"entries":[]}', /version/], ['{"version":1,"styleBearingFiles":1,"uses":5,"entries":[]}', /add up/], ['[]', /not a JSON object/], ['{', /not valid JSON/]]) {
    fs.writeFileSync(path.join(tmp, '.dna/usage.json'), bad)
    const rr = readUsage(tmp)
    expect(rr.usage === null && why.test(rr.problem ?? ''), `[round-trip] a malformed usage.json is refused, named (${rr.problem})`)
  }
  const mm = await buildModel(loadConfig(tmp), tmp)
  expect(mm.usage === null && /not valid JSON/.test(mm.usageProblem ?? ''), '[round-trip] ...and the model says why it has none')
  fs.rmSync(path.join(tmp, '.dna/usage.json'))
  const none = readUsage(tmp)
  expect(none.usage === null && !none.problem, '[round-trip] no usage.json: no usage, no problem')
  const oldRoot = project({ 'app/A.tsx': 'export const A = () => <div />\n' }, 'old') // #694: pinned
  writeUsage(oldRoot, u)
  const om = await buildModel(loadConfig(oldRoot), oldRoot)
  expect(!('usage' in om) && !('usageProblem' in om), '[round-trip] the old engine\'s model never reads it')
}

// ── small repo ──────────────────────────────────────────────────────────────────────────────
{
  const at = (files, uses) => ({ styleBearingFiles: files, uses, entries: new Map() })
  expect(smallRepoLine(at(SMALL_REPO.K, SMALL_REPO.U)) === null && hasConventionTier(at(10, 50)), '[small] 10 files and 50 uses: a convention tier, no line')
  expect(/^small repo: 9 style-bearing files, 50 uses \(below 10 files or 50 uses\) — no convention tier/.test(smallRepoLine(at(9, 50)) ?? ''), '[small] 9 files: the line')
  expect(/^small repo: 10 style-bearing files, 49 uses/.test(smallRepoLine(at(10, 49)) ?? ''), '[small] 49 uses: the line')
  expect(/^small repo: 1 style-bearing file, 1 use \(/.test(smallRepoLine(at(1, 1)) ?? ''), '[small] singular')
  const r = dna(root, 'check', '--record', '--audit')
  expect(r.stdout.split('\n').filter((l) => /small repo:/.test(l)).length === 1, '[small] check --audit says it in one line', r.stdout)
  const s = dna(root, 'start', '--force')
  expect(s.stdout.split('\n').filter((l) => /small repo:/.test(l)).length === 1, '[small] start says it in one line', s.stdout)
  const bigFiles = {}
  for (let i = 0; i < 10; i++) bigFiles[`app/F${i}.tsx`] = `export const F${i} = () => <div className="p-4 p-2 m-4 gap-4 px-2">x</div>\n`
  const big = project(bigFiles)
  const b = dna(big, 'start')
  expect(b.status === 0 && !/small repo:/.test(b.stdout) && usageOf(big).uses === 50, '[small] 10 files, 50 uses: no small-repo line', b.stdout)
}

// ── link: a usage.json link leading outside the project ─────────────────────────────────────
{
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-538-outside-'))
  tmps.push(outside)
  fs.writeFileSync(path.join(outside, 'usage.json'), 'outside\n')
  const linked = project(FILES)
  fs.mkdirSync(path.join(linked, '.dna'), { recursive: true })
  fs.symlinkSync(path.join(outside, 'usage.json'), path.join(linked, '.dna/usage.json'))
  const s = dna(linked, 'start')
  expect(s.status === 1 && /\.dna\/usage\.json is a link to .*outside the project/.test(s.stdout + s.stderr), '[link] learned start refuses, naming the link', s.stdout + s.stderr)
  fs.writeFileSync(path.join(linked, '.dna/identity.yaml'), 'palette:\n  brand: { value: "#123456", from: code }\n')
  const c = dna(linked, 'check', '--record', '--audit')
  expect(c.status === 1 && /\.dna\/usage\.json is a link to .*outside the project/.test(c.stdout + c.stderr), '[link] learned check --audit refuses', c.stdout + c.stderr)
  expect(fs.readFileSync(path.join(outside, 'usage.json'), 'utf8') === 'outside\n', '[link] nothing written through the link')
  const w = writeUsage(linked, learn([]))
  expect(!w.written && /outside the project/.test(w.problem), '[link] writeUsage itself refuses', JSON.stringify(w))
  expect(/outside the project/.test(readUsage(linked).problem ?? ''), '[link] readUsage itself refuses')
  fs.writeFileSync(path.join(linked, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['app'], tokenSources: ['app/tokens.scss'] })) // #694: the old engine, pinned
  const o = dna(linked, 'check', '--record', '--audit')
  expect(!/usage\.json/.test(o.stdout + o.stderr) && fs.readFileSync(path.join(outside, 'usage.json'), 'utf8') === 'outside\n', '[link] the old engine neither reads nor refuses it', o.stdout + o.stderr)
}

// ── old engine: nothing written, nothing printed ────────────────────────────────────────────
{
  const old = project(FILES, 'old') // #694: the old engine, pinned (learned is the default)
  const s = dna(old, 'start')
  const c = dna(old, 'check', '--record', '--audit')
  expect(s.status === 0 && !fs.existsSync(path.join(old, '.dna/usage.json')), '[old] start writes no usage.json')
  expect(!fs.existsSync(path.join(old, '.dna/usage.json')) && !/usage counts|small repo/.test(s.stdout + c.stdout), '[old] check --audit neither; no usage line')
  const log = console.log
  console.log = () => {}
  let res
  try { res = await runLint({ root: old, audit: true }) } finally { console.log = log }
  expect(!('learnedUsage' in res), '[old] the lint result carries no learnedUsage')
}

// ── declared: an @theme size is declared, not observed (left from #537) ─────────────────────
{
  const files = { 'app/app.css': '@import "tailwindcss";\n@theme { --text-sm: 13px; }\n', 'app/A.tsx': 'export const A = () => <div className="text-sm">a</div>\n' }
  const d = project(files)
  fs.writeFileSync(path.join(d, 'ds-lint.config.json'), JSON.stringify({ engine: 'learned', includePaths: ['app'], tokenSources: ['app/app.css'] }))
  const r = dna(d, 'start')
  const id = fs.readFileSync(path.join(d, '.dna/identity.yaml'), 'utf8')
  expect(r.status === 0 && !/fontSizeObserved:/.test(id) && !/fontSize-13/.test(id), '[declared] learned start records no observed 13px type step', id)
  expect(entry(usageOf(d), 'ref', 'text', 'sm')?.uses === 1, '[declared] ...its use is a usage count')
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall learn-usage checks passed')
