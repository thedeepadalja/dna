#!/usr/bin/env node
/**
 * Issue #279 (review F5, F6, F7) — `dna allow` and a decision ledger it cannot use.
 *
 * `dna allow` adopts a value into `.dna/identity.yaml` and records the decision, with its
 * reason, in `.dna/decisions.jsonl`. A ledger it could not read or write ended the command in
 * a raw stack trace — after identity.yaml had already been changed, so the adoption took
 * effect and its reason was recorded nowhere.
 *
 * Every case runs on every axis (type, radius, color, font, spacing): each axis has its own
 * write path, and each must check and record the same way.
 *   A. the ledger is checked BEFORE anything is adopted: a directory where the file should
 *      be, a write-only ledger, a read-only ledger — each is one named `✗ dna allow: could
 *      not read|write .dna/decisions.jsonl (…)` line, exit 1, identity.yaml and the ledger
 *      byte for byte unchanged, no stack trace.
 *   B. an append that fails after that check passed (a disk filling up): exit 1; the line
 *      says the value WAS adopted and the decision NOT recorded, gives the exact ledger line,
 *      says that re-running the command records it, and nothing claims it was recorded.
 *      B1: nothing reached the ledger — it says so. B2: part of the line reached it — it
 *      says how many bytes were left and to add the line on a new line after them.
 *      Issue #334 (item 3): the re-run records the missing decision — one line, with the
 *      reason identity.yaml holds — and says so; a third run writes nothing.
 *   C. a ledger that ends part-way through a line (a hand edit, an earlier failed write):
 *      the new decision goes on a line of its own, never glued onto it.
 *   D. a ledger that works: unchanged behaviour — exit 0, one line appended; and (#334) a
 *      re-run with a different `--why` is "already legal" and appends nothing (the ledger
 *      holds the decision, whatever its reason).
 *   E. issue #334 (item 2) — a configured `provenanceSeed` that cannot be written (read-only;
 *      an append that fails): exit 1, one named line after the adoption's own output, saying
 *      the value was adopted and the decision recorded but the seed not written, with the
 *      line to add; the seed byte for byte unchanged, no stack trace. A seed that can be
 *      written gets its one line, as before.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runStart, runAllow } from '../core/index.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nallow-ledger-failure (issue #279) — dna allow and a ledger it cannot read or write, on every axis: named, nothing half-done')

const LEDGER = path.join('.dna', 'decisions.jsonl')
const IDENTITY = path.join('.dna', 'identity.yaml')
const HAND = '{"ts":"2026-01-01T00:00:00.000Z","type":"allow","rule":"ghost-tokens","scope":"--old","reason":"kept"}\n'
const WHY = 'deliberate, design review 7'
const AXES = [
  ['type', '13', null],
  ['radius', '13', 'r13'],
  ['color', '#123456', 'brandx'],
  ['font', 'Foo Sans', null],
  ['spacing', '13', null],
]
const scratch = []
const SEED = 'seed.jsonl'
const SEED_TEXT = '{"rule":"palette.ink","from":"design","at":"2026-01-01","reason":"brand book"}\n'
async function project(name, { seed = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dna-allow-ledger-${name}-`))
  scratch.push(root)
  fs.mkdirSync(path.join(root, 'styles'))
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/tokens.css'], ...(seed ? { provenanceSeed: SEED } : {}) }))
  if (seed) fs.writeFileSync(path.join(root, SEED), SEED_TEXT)
  fs.writeFileSync(path.join(root, 'styles', 'tokens.css'), ':root { --ink: #111111; }\n.a { font-size: 16px; font-family: Inter; }\n')
  const log = console.log
  console.log = () => {}
  try { await runStart({ root }) } finally { console.log = log }
  fs.writeFileSync(at(root, LEDGER), HAND)
  return root
}
const at = (root, rel) => path.join(root, rel)
const cliAllow = (root, [axis, value, as], why = WHY) => {
  const r = spawnSync(process.execPath, [BIN, 'allow', axis, value, ...(as ? ['--as', as] : []), '--why', why, '--everywhere'], { cwd: root, encoding: 'utf8', timeout: 60000 })
  return { code: r.status, all: `${r.stdout}${r.stderr}` }
}
const libAllow = (root, [axis, value, as], why = WHY) => runAllow({ root, axis, valueArg: value, as: as ?? undefined, why, everywhere: true })
const noStack = (text) => !/^\s+at .*(\.mjs|node:)/m.test(text) && !/^(Error|TypeError): /m.test(text)
const canChmod = process.platform !== 'win32' && process.getuid?.() !== 0
if (!canChmod) console.log('  • NOT EXERCISED here: the write-only and read-only ledger cases (running as root, or on win32)')

/** Writes to the ledger's descriptor take `budget` bytes in all — the one that crosses it is
 *  taken in part — then fail with ENOSPC; an open of it for append fails when `budget` is 0. */
function ledgerDiskFull(ledger, budget) {
  const origWrite = fs.writeSync, origOpen = fs.openSync, origAppend = fs.appendFileSync
  const fds = new Map()
  let taken = 0
  const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
  fs.openSync = (p, flags, ...rest) => {
    if (p === ledger && (flags === 'a' || (typeof flags === 'number' && (flags & fs.constants.O_APPEND))) && budget === 0) throw full() // (#653: dna opens with O_APPEND | O_NOFOLLOW)
    const fd = origOpen(p, flags, ...rest); fds.set(fd, p); return fd
  }
  fs.writeSync = (fd, data, off = 0, len, ...rest) => {
    if (fds.get(fd) !== ledger) return origWrite(fd, data, off, len, ...rest)
    const room = budget - taken
    if (room <= 0) throw full()
    const n = origWrite(fd, data, off, Math.min(len ?? data.length - off, room), ...rest)
    taken += n
    return n
  }
  fs.appendFileSync = (t, ...rest) => { if (t === ledger) throw full(); return origAppend(t, ...rest) }
  return () => { fs.writeSync = origWrite; fs.openSync = origOpen; fs.appendFileSync = origAppend }
}

for (const axisCase of AXES) {
  const [axis] = axisCase
  // ── A. checked before anything is adopted ──
  const cases = [
    ['a directory', 'read', 'EISDIR', (root) => { fs.rmSync(at(root, LEDGER)); fs.mkdirSync(at(root, LEDGER)) }, null, true],
    ['write-only (chmod 200)', 'read', 'EACCES', (root) => fs.chmodSync(at(root, LEDGER), 0o200), (root) => fs.chmodSync(at(root, LEDGER), 0o644), canChmod],
    ['read-only (chmod 444)', 'write', 'EACCES', (root) => fs.chmodSync(at(root, LEDGER), 0o444), (root) => fs.chmodSync(at(root, LEDGER), 0o644), canChmod],
  ]
  for (const [kind, verb, code, make, undo, runnable] of cases) {
    if (!runnable) continue
    const label = `[${axis}: ${kind}]`
    const root = await project(`${axis}-${kind.replace(/\W+/g, '-')}`)
    const identityBefore = fs.readFileSync(at(root, IDENTITY))
    make(root)
    const r = cliAllow(root, axisCase)
    undo?.(root)
    expect(r.code === 1 && new RegExp(`✗ dna allow: could not ${verb} \\.dna[\\\\/]decisions\\.jsonl \\(${code}[^)]*\\) — nothing was adopted and nothing recorded; \\.dna/identity\\.yaml is unchanged`).test(r.all) && noStack(r.all), `${label} exit 1, one named line (could not ${verb} the ledger, nothing adopted), no stack trace`, () => `${r.code} ${r.all.slice(0, 400)}`)
    expect(fs.readFileSync(at(root, IDENTITY)).equals(identityBefore) && (kind === 'a directory' || fs.readFileSync(at(root, LEDGER), 'utf8') === HAND), `${label} identity.yaml and the ledger are byte for byte unchanged`)
  }

  // ── B. the append fails after the check passed ──
  for (const [shape, budget] of [['nothing reached the ledger', 0], ['part of the line reached it', 9]]) {
    const label = `[${axis}: append fails, ${shape}]`
    const root = await project(`${axis}-append-${budget}`)
    const ledger = at(root, LEDGER)
    const restore = ledgerDiskFull(ledger, budget)
    let r
    try { r = await libAllow(root, axisCase) } finally { restore() }
    const m = /^✗ dna allow: the value was adopted in \.dna\/identity\.yaml, but the decision could not be recorded in \.dna[\\/]decisions\.jsonl \(ENOSPC[^)]*\)\. ([^\n]*) Or run the same `dna allow` again once the ledger can be written: it finds the adoption with no decision and records it\. The line, with its reason:\n {2}(\{.*\})$/.exec(r?.message ?? '')
    expect(r?.code === 1 && r.status === 'error' && !!m && !/decision recorded →/.test(r.message), `${label} exit 1: adopted, not recorded, the line to add, a re-run records it — nothing claims it was recorded`, () => JSON.stringify(r).slice(0, 500))
    const line = m ? JSON.parse(m[2]) : {}
    expect(line.type === 'allow' && line.reason === WHY, `${label} ...the line handed over is the decision, with its reason`)
    const ledgerNow = fs.readFileSync(ledger, 'utf8')
    if (budget === 0) expect(ledgerNow === HAND && /^Nothing was written to \.dna[\\/]decisions\.jsonl: add the line below to it by hand\.$/.test(m?.[1] ?? ''), `${label} ...the ledger is unchanged, and the message says nothing was written`, () => m?.[1])
    else expect(ledgerNow.length === HAND.length + budget && new RegExp(`^The failed write left ${budget} bytes of it at the end of \\.dna[\\\\/]decisions\\.jsonl, a partial line with no newline: add the line below on a NEW line after it`).test(m?.[1] ?? ''), `${label} ...the ${budget} bytes left behind are named, with how to add the line after them`, () => `${ledgerNow.length - HAND.length} bytes left; ${m?.[1]}`)
    // #334 review — a re-run while the ledger is still read-only: the value IS adopted, so the
    // refusal says that (never "nothing was adopted"), exit 1, nothing written
    if (canChmod) {
      const identityNow = fs.readFileSync(at(root, IDENTITY))
      fs.chmodSync(ledger, 0o444)
      let ro
      try { ro = await libAllow(root, axisCase) } finally { fs.chmodSync(ledger, 0o644) }
      expect(ro.code === 1 && /^✗ dna allow: the value is already adopted in \.dna\/identity\.yaml \([^)]+\), but its missing decision could not be recorded: could not write \.dna[\\/]decisions\.jsonl \(EACCES[^)]*\)\. Nothing was written\./.test(ro.message) && !/nothing was adopted/.test(ro.message) && fs.readFileSync(ledger, 'utf8') === ledgerNow && fs.readFileSync(at(root, IDENTITY)).equals(identityNow), `${label} #334 review: a re-run with the ledger read-only says the value is already adopted and its decision could not be recorded, exit 1, nothing written`, () => JSON.stringify(ro).slice(0, 500))
    }
    // #334 (item 3) — the re-run finds the adoption with no decision and records it
    const rerun = await libAllow(root, axisCase, 'a different reason')
    const ledgerAfter = fs.readFileSync(ledger, 'utf8')
    const addedLines = ledgerAfter.slice(ledgerNow.length).split('\n').filter(Boolean)
    let rec = null
    try { rec = JSON.parse(addedLines[addedLines.length - 1]) } catch { /* reported below */ }
    expect(rerun.code === 0 && rerun.status === 'pass' && /is already legal — present in [^\n]*\. No entry written to \.dna\/identity\.yaml\.\n[^\n]* was adopted by `dna allow`, but \.dna[\\/]decisions\.jsonl held no decision for it \(an earlier `dna allow` could not record it, or the line was removed\): the decision is recorded now → \.dna[\\/]decisions\.jsonl/.test(rerun.message), `${label} #334: running it again records the missing decision, and says so`, () => JSON.stringify(rerun).slice(0, 600))
    expect(addedLines.length === 1 && ledgerAfter.slice(ledgerNow.length).startsWith(budget ? '\n{' : '{') && rec?.type === 'allow' && rec.rule === line.rule && rec.scope === line.scope && rec.reason === WHY && typeof rec.adoptedAt === 'string', `${label} #334: ...one ledger line — the decision with the reason identity.yaml holds (not the re-run's --why), on a line of its own`, () => JSON.stringify(ledgerAfter.slice(ledgerNow.length)))
    expect(/the --why given here was not used/.test(rerun.message), `${label} #334: ...and it says the re-run's different --why was not used`)
    const third = await libAllow(root, axisCase)
    expect(third.status === 'no-op' && fs.readFileSync(ledger, 'utf8') === ledgerAfter, `${label} #334: a third run is "already legal" and writes nothing (${third.status})`)
  }

  // ── C. a ledger that ends part-way through a line ──
  {
    const root = await project(`${axis}-torn`)
    fs.appendFileSync(at(root, LEDGER), '{"ts":"20')
    const r = cliAllow(root, axisCase)
    const text = fs.readFileSync(at(root, LEDGER), 'utf8')
    const added = text.slice(HAND.length).split('\n')
    expect(r.code === 0 && added[0] === '{"ts":"20' && (() => { try { return JSON.parse(added[1]).reason === WHY } catch { return false } })() && text.endsWith('\n'), `[${axis}: torn ledger] the new decision goes on a line of its own after the partial one, never glued onto it`, () => JSON.stringify(text.slice(HAND.length)).slice(0, 300))
  }

  // ── D. a ledger that works ──
  {
    const root = await project(`${axis}-ok`)
    const r = cliAllow(root, axisCase)
    const after = fs.readFileSync(at(root, LEDGER), 'utf8')
    expect(r.code === 0 && /decision recorded → \.dna[\\/]decisions\.jsonl/.test(r.all) && after.startsWith(HAND) && after.slice(HAND.length).split('\n').filter(Boolean).length === 1, `[${axis}: ok] exit 0, one line appended, as before`, () => r.all.slice(0, 300))
    // #334 — the decision is in the ledger: a re-run with another reason writes nothing
    const again = cliAllow(root, axisCase, 'another reason')
    expect(again.code === 0 && /is already legal — present in [^\n]*\. No entry written\./.test(again.all) && !/recorded now/.test(again.all) && fs.readFileSync(at(root, LEDGER), 'utf8') === after, `[${axis}: ok] #334: a re-run with a different --why is already legal and appends nothing`, () => again.all.slice(0, 300))
  }

  // ── E. #334 (item 2) — a provenance seed that cannot be written ──
  // (the disk-full cases reuse `ledgerDiskFull`, which fails writes to whichever file it is given)
  const diskFull = (budget) => async (root) => {
    const restore = ledgerDiskFull(at(root, SEED), budget)
    let r
    try { r = await libAllow(root, axisCase) } finally { restore() }
    return { code: r.code, all: r.message }
  }
  const NOTHING = String.raw`No part of the line was written to seed\.jsonl: add the line below to it by hand\.`
  const PARTIAL = String.raw`The failed write left 40 bytes of the line at the end of seed\.jsonl, a partial line with no newline: add the line below on a NEW line after it \(or replace that partial line with it\), so the two are not glued into one malformed line\.`
  const seedCases = [
    ['read-only (chmod 444)', canChmod, async (root) => { fs.chmodSync(at(root, SEED), 0o444); try { return cliAllow(root, axisCase) } finally { fs.chmodSync(at(root, SEED), 0o644) } }, 'EACCES', NOTHING, 0],
    ['an append that fails', true, diskFull(0), 'ENOSPC', NOTHING, 0],
    ['an append that takes 40 bytes, then fails', true, diskFull(40), 'ENOSPC', PARTIAL, 40],
  ]
  const SEED_LINE = (code, where) => new RegExp(String.raw`\n✗ dna allow: the value was adopted in \.dna/identity\.yaml and the decision recorded in \.dna[\\/]decisions\.jsonl, but the provenance seed seed\.jsonl could not be written \(` + code + String.raw`[^)]*\)\. ` + where + String.raw` The adopted entry survives ` + '`dna start --force`' + String.raw` without the seed line\. The line:\n {2}(\{.*\})\n?$`)
  for (const [kind, runnable, act, code, where, left] of seedCases) {
    if (!runnable) continue
    const label = `[${axis}: seed ${kind}]`
    const root = await project(`${axis}-seed-${code}-${left}`, { seed: true })
    const identityBefore = fs.readFileSync(at(root, IDENTITY))
    const r = await act(root)
    const seedLine = SEED_LINE(code, where).exec(r.all)
    expect(r.code === 1 && !!seedLine && /decision recorded → \.dna[\\/]decisions\.jsonl/.test(r.all) && noStack(r.all), `${label} exit 1, one named line (adopted, decision recorded, seed not written${left ? '; the 40 bytes left are named, add the line on a NEW line' : '; nothing reached it'}) with the seed line to add, no stack trace`, () => `${r.code} ${r.all.slice(-800)}`)
    let entry = null
    try { entry = JSON.parse(seedLine?.[1]) } catch { /* reported below */ }
    expect(entry?.from === 'dna allow' && entry.reason === WHY && typeof entry.rule === 'string', `${label} ...the line handed over is the seed entry, with its reason`)
    const seedNow = fs.readFileSync(at(root, SEED), 'utf8')
    expect(seedNow.startsWith(SEED_TEXT) && seedNow.length === SEED_TEXT.length + left && (!left || !!seedLine?.[1].startsWith(seedNow.slice(SEED_TEXT.length))) && !fs.readFileSync(at(root, IDENTITY)).equals(identityBefore) && fs.readFileSync(at(root, LEDGER), 'utf8').slice(HAND.length).split('\n').filter(Boolean).length === 1, `${label} ...the seed is never shortened (${left ? 'it ends in the 40 bytes named' : 'byte for byte unchanged'}); the adoption and its decision are written`, () => JSON.stringify(seedNow))
  }
  {
    const root = await project(`${axis}-seed-ok`, { seed: true })
    const r = cliAllow(root, axisCase)
    const added = fs.readFileSync(at(root, SEED), 'utf8').slice(SEED_TEXT.length).split('\n').filter(Boolean)
    expect(r.code === 0 && !/✗/.test(r.all) && fs.readFileSync(at(root, SEED), 'utf8').startsWith(SEED_TEXT) && added.length === 1 && JSON.parse(added[0]).reason === WHY, `[${axis}: seed ok] exit 0, one seed line appended, as before`, () => r.all.slice(0, 300))
  }
}

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n✗ allow-ledger-failure: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ allow-ledger-failure: all checks passed')
