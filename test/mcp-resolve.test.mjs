#!/usr/bin/env node
/**
 * MCP tool fixture (issue #147) — dna_resolve returns the value→token reverse-lookup as
 * structured data (the same result the `dna resolve` CLI prints), never writes anything.
 *
 * Same style as test/mcp-similar.test.mjs (fake McpServer, direct handler calls) — asserts
 * the tool returns the SAME lookup as the library: a palette colour (hex + equivalent rgb),
 * a px on multiple axes (all reported), an honest not-a-token, no-identity, and invalid.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveToolGroup } from '../mcp/tools/resolve-tools.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

function fakeServer() {
  const tools = {}
  return { tools, tool: (name, _description, _schema, handler) => { tools[name] = handler } }
}
const parse = (result) => JSON.parse(result.content[0].text)

console.log('\nmcp tool fixture — dna_resolve returns structured value→token lookup, never writes')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-resolve-'))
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

const server = fakeServer()
resolveToolGroup.register(server, async () => ({ root: tmp }))
const handler = server.tools.dna_resolve
expect(typeof handler === 'function', 'dna_resolve registered')

// ── colour: hex + equivalent rgb both resolve to the same token, as structured data ──
{
  const hex = parse(await handler({ value: '#2E7D32', cwd: tmp }))
  expect(hex.status === 'resolved', `#2E7D32 → resolved (got ${hex.status})`)
  expect(hex.matches.length === 1 && hex.matches[0].axis === 'color' && hex.matches[0].token === 'green', `structured color match to "green" (got ${JSON.stringify(hex.matches)})`)
  const rgb = parse(await handler({ value: 'rgb(46, 125, 50)', cwd: tmp }))
  expect(rgb.status === 'resolved' && rgb.matches[0]?.token === 'green', 'equivalent rgb() resolves identically via the tool (normalization parity)')
}

// ── length on multiple axes: all reported, labeled ──
{
  const r = parse(await handler({ value: '16px', cwd: tmp }))
  expect(r.status === 'resolved', `16px → resolved (got ${r.status})`)
  const axes = r.matches.map((m) => m.axis).sort()
  expect(axes.join(',') === 'radius,spacing,type', `all three axes present (got ${axes.join(',')})`)
}

// ── honest tri-state: not-a-token, invalid ──
{
  const foreign = parse(await handler({ value: '#123456', cwd: tmp }))
  expect(foreign.status === 'not-a-token' && foreign.matches.length === 0, `#123456 → not-a-token, no fabricated match (got ${foreign.status})`)
  const bad = parse(await handler({ value: 'not-a-value', cwd: tmp }))
  expect(bad.status === 'invalid' && bad.matches.length === 0, `not-a-value → invalid, no false match (got ${bad.status})`)
}

// ── no identity → honest state, never a fabricated pass ──
{
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-resolve-bare-'))
  const s2 = fakeServer()
  resolveToolGroup.register(s2, async () => ({ root: bare }))
  const r = parse(await s2.tools.dna_resolve({ value: '#2E7D32', cwd: bare }))
  expect(r.status === 'no-identity', `no identity → no-identity status (got ${r.status})`)
  fs.rmSync(bare, { recursive: true, force: true })
}

// ── write-boundary: no dna_resolve call wrote anything into .dna/ or the tree ──
{
  const dnaDir = fs.readdirSync(path.join(tmp, '.dna')).sort().join(',')
  expect(dnaDir === 'identity.yaml', `dna_resolve wrote nothing into .dna/ (contents: ${dnaDir})`)
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log(failures ? `\n✗ mcp resolve tool fixture — ${failures} failure(s).` : '\n✓ mcp resolve tool fixture — dna_resolve returns the real structured lookup; zero writes.')
process.exit(failures ? 1 : 0)
