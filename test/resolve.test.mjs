#!/usr/bin/env node
/**
 * Issue #147 — `dna resolve <value>` reverse-lookup: given a raw colour/length value,
 * report the identity token(s) for it across every axis it matches, or an honest
 * tri-state "not a token" / "no identity" / "invalid input". Reuses the model's existing
 * reverse-lookup maps (paletteNameByValue/fontNameByPx/radiusNameByPx/spacingScale) — no
 * second normalizer — so hex/rgb and px/rem parity comes for free.
 *
 * Covers the acceptance fixtures: a colour that IS a palette token (hex/lowercase/rgb all
 * resolve identically), a px on multiple axes (type AND radius AND spacing — all reported),
 * a well-formed value NOT in the identity (honest not-a-token, exit 0, no green tick),
 * no-identity (honest state), and malformed input (clean error, exit 1, not a false match).
 * Exercised BOTH via the library (`runResolve`) and the REAL `bin/dna.mjs resolve` binary.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runResolve } from '../core/index.mjs'

const BIN = fileURLToPath(new URL('../bin/dna.mjs', import.meta.url))
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

console.log('\nresolve fixture — dna resolve reverse-lookup (value → identity token), tri-state honest')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }

/** Run the real binary; return { code, out }. */
function runBin(root, args) {
  try {
    const out = execFileSync('node', [BIN, 'resolve', ...args], { cwd: root, encoding: 'utf8' })
    return { code: 0, out }
  } catch (e) {
    return { code: e.status ?? 1, out: (e.stdout || '') + (e.stderr || '') }
  }
}

// ── a project with a real identity: #2E7D32 palette + 16px on type/radius/spacing ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-resolve-'))
w(tmp, '.dna/identity.yaml', [
  'palette:',
  '  green: { value: "#2E7D32" }',
  'scales:',
  '  type:',
  '    body: { value: 16 }',
  '  spacingScale: [4, 8, 16, 24]',
  '  radius:',
  '    md: { value: 16 }',
  '',
].join('\n'))

// ── colour: hex, lowercase hex, and equivalent rgb() all resolve to the same token ──
{
  const hex = await runResolve({ root: tmp, value: '#2E7D32' })
  expect(hex.status === 'resolved', `#2E7D32 → resolved (got ${hex.status})`)
  expect(hex.matches.length === 1 && hex.matches[0].axis === 'color' && hex.matches[0].token === 'green', `#2E7D32 → color token "green" (got ${JSON.stringify(hex.matches)})`)

  const lower = await runResolve({ root: tmp, value: '#2e7d32' })
  const rgb = await runResolve({ root: tmp, value: 'rgb(46, 125, 50)' })
  expect(lower.status === 'resolved' && lower.matches[0]?.token === 'green', 'lowercase #2e7d32 resolves identically to "green"')
  expect(rgb.status === 'resolved' && rgb.matches[0]?.token === 'green', 'equivalent rgb(46, 125, 50) resolves identically to "green" (normalization parity)')
  expect(hex.normalized === lower.normalized && lower.normalized === rgb.normalized, `all three normalize to the same canonical form (${hex.normalized})`)
}

// ── length: 16px is on type AND radius AND spacing — report ALL, labeled by axis ──
{
  const r = await runResolve({ root: tmp, value: '16px' })
  expect(r.status === 'resolved', `16px → resolved (got ${r.status})`)
  const byAxis = Object.fromEntries(r.matches.map((m) => [m.axis, m.token]))
  expect('type' in byAxis && byAxis.type === 'body', `16px matches type token "body" (got ${byAxis.type})`)
  expect('radius' in byAxis && byAxis.radius === 'md', `16px matches radius token "md" (got ${byAxis.radius})`)
  expect('spacing' in byAxis, '16px matches the spacing scale (membership axis, no per-step name)')
  expect(r.matches.length === 3, `all three axes reported, none silently dropped (got ${r.matches.length})`)

  // rem parity: 1rem === 16px, resolves the same
  const rem = await runResolve({ root: tmp, value: '1rem' })
  expect(rem.status === 'resolved' && rem.matches.length === 3, '1rem resolves identically to 16px (px/rem parity)')
}

// ── a well-formed colour NOT in the identity → honest not-a-token, not a crash/tick ──
{
  const r = await runResolve({ root: tmp, value: '#123456' })
  expect(r.status === 'not-a-token', `#123456 (valid but foreign) → not-a-token (got ${r.status})`)
  expect(r.matches.length === 0, 'not-a-token carries no matches, not a fabricated one')
}

// ── malformed input → clean invalid, never a false match ──
{
  const r = await runResolve({ root: tmp, value: 'not-a-value' })
  expect(r.status === 'invalid', `not-a-value → invalid (got ${r.status})`)
  expect(r.matches.length === 0, 'malformed input yields no false match')
}

// ── real binary: colour, multi-axis length, not-a-token, invalid ──
{
  const hex = runBin(tmp, ['#2E7D32'])
  expect(hex.code === 0 && /green/.test(hex.out) && /color/.test(hex.out), `bin: #2E7D32 prints color token "green" @ exit 0 (out: ${hex.out.trim()})`)

  const rgb = runBin(tmp, ['rgb(46, 125, 50)'])
  expect(rgb.code === 0 && /green/.test(rgb.out), 'bin: rgb(46, 125, 50) prints "green" too (normalization parity)')

  const px = runBin(tmp, ['16px'])
  expect(px.code === 0 && /body/.test(px.out) && /md/.test(px.out) && /spacing/.test(px.out), `bin: 16px reports all of type/radius/spacing (out: ${px.out.trim().replace(/\n/g, ' | ')})`)

  const foreign = runBin(tmp, ['#123456'])
  expect(foreign.code === 0 && /not a token|not in your identity/i.test(foreign.out) && !/✓/.test(foreign.out), `bin: #123456 → honest "not a token", exit 0, no green tick (out: ${foreign.out.trim()})`)

  const bad = runBin(tmp, ['not-a-value'])
  expect(bad.code === 1 && /not a recognizable/i.test(bad.out), `bin: not-a-value → clean error @ exit 1 (out: ${bad.out.trim()})`)
}

// ── no identity present → honest no-identity state (reuses loadConfig convention) ──
{
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-resolve-bare-'))
  const r = await runResolve({ root: bare, value: '#2E7D32' })
  expect(r.status === 'no-identity', `no identity → no-identity state (got ${r.status})`)
  const b = runBin(bare, ['#2E7D32'])
  expect(b.code === 0 && /No identity found/i.test(b.out), `bin: no identity → honest message, exit 0 (out: ${b.out.trim()})`)
  fs.rmSync(bare, { recursive: true, force: true })
}

// ── write-boundary: resolving never writes anything (detector only) ──
{
  const before = fs.readdirSync(tmp).sort().join(',')
  await runResolve({ root: tmp, value: '16px' })
  runBin(tmp, ['16px'])
  // resolve must not create logs/ledgers the way `dna check` does — only the identity we planted exists
  const dnaDir = fs.readdirSync(path.join(tmp, '.dna')).sort().join(',')
  expect(fs.readdirSync(tmp).sort().join(',') === before, 'resolve wrote no new top-level files')
  expect(dnaDir === 'identity.yaml', `resolve wrote nothing into .dna/ (contents: ${dnaDir})`)
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log(failures ? `\n✗ resolve fixture — ${failures} failure(s).` : '\n✓ resolve fixture — value→token reverse-lookup resolves colours/lengths across all axes, tri-state honest, zero writes.')
process.exit(failures ? 1 : 0)
