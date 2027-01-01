#!/usr/bin/env node
/**
 * MCP tool fixture (issue #46) — the standalone dna MCP server never writes outside
 * `.dna/` and returns real check/inventory findings as structured data.
 *
 * Exercises the tool groups directly against a fake McpServer (records `server.tool(name,
 * description, schema, handler)` calls) rather than spinning up a real stdio transport —
 * the behaviour under test is the handler's data shape and the "never writes source"
 * guarantee, not the SDK's wire protocol.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { inventoryToolGroup } from '../mcp/tools/inventory-tools.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

/** Fake McpServer — just enough surface for `server.tool(...)` registration. */
function fakeServer() {
  const tools = {}
  return { tools, tool: (name, _description, _schema, handler) => { tools[name] = handler } }
}

function parse(result) {
  return JSON.parse(result.content[0].text)
}

console.log('\nmcp tool fixture — dna_check / dna_inventory return structured findings, never write source')

// ── setup: a bare project with an identity and one off-palette/off-grid violation ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-'))
fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
const cssPath = path.join(tmp, 'styles/app.css')
fs.writeFileSync(cssPath, `
:root {
  --ink: #14141a;
  --paper: #fbfbf9;
}
.page { color: var(--ink); background: var(--paper); padding: 16px; }
`)

const { runStart } = await import('../core/index.mjs')
await runStart({ yes: true, root: tmp })

// ── dna_check: clean baseline ───────────────────────────────────────────────────
{
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: tmp }))
  const handler = server.tools.dna_check
  expect(typeof handler === 'function', 'dna_check registered')
  const res = await handler({ audit: true, cwd: tmp })
  const payload = parse(res)
  expect(payload.status === 'pass' && payload.summary.errors === 0, `clean baseline reports pass, 0 errors (got ${payload.status}/${payload.summary?.errors})`)
  expect(Array.isArray(payload.findings) && payload.findings.length === 0, 'clean baseline: empty findings array')
}

// all remaining fixture writes happen here, BEFORE the write-boundary snapshot below —
// everything from this point on is test setup, not something an MCP tool call did.
fs.appendFileSync(cssPath, '.bad { padding: 18px; }\n')
fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
fs.writeFileSync(
  path.join(tmp, 'components/Card.tsx'),
  '/** Use when displaying a bordered content block. */\nexport function Card({ title, footer }: { title: string; footer?: string }) { return null }\n'
)
// merge into the starter config `runStart` already wrote (includePaths: [styles]) —
// overwriting it wholesale would silently drop the scope that makes the violation
// above findable.
const configPath = path.join(tmp, 'ds-lint.config.json')
const existingConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'))
fs.writeFileSync(configPath, JSON.stringify({ ...existingConfig, inventory: { dirs: ['components'] } }, null, 2))

// snapshot the whole tree (outside .dna/) right before every remaining MCP tool call —
// none of them may change anything captured here.
function snapshotTree(root) {
  const out = new Map()
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === '.dna' || e.name === 'node_modules') continue
      const fp = path.join(dir, e.name)
      if (e.isDirectory()) walk(fp)
      else out.set(path.relative(root, fp), fs.readFileSync(fp, 'utf8'))
    }
  }
  walk(root)
  return out
}
const before = snapshotTree(tmp)

// ── dna_check: a real violation surfaces with rule/severity/file/line/value, plus hint ──
{
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: tmp }))
  const res = await server.tools.dna_check({ audit: true, cwd: tmp })
  const payload = parse(res)
  expect(payload.status === 'fail' && payload.summary.errors >= 1, `violation reports fail, >=1 error (got ${payload.status}/${payload.summary?.errors})`)
  const finding = payload.findings.find((f) => f.rule === 'off-grid-spacing')
  expect(!!finding, 'off-grid-spacing finding present')
  expect(finding?.severity === 'error', 'finding carries severity')
  expect(finding?.file === 'styles/app.css' && finding?.line > 0, 'finding carries file + line')
  expect(typeof finding?.value === 'string' && finding.value.length > 0, 'finding carries the offending value')
  expect(typeof finding?.hint === 'string' && /on-grid/.test(finding.hint), `finding carries a "what would satisfy this" hint (got ${finding?.hint})`)
}

// ── dna_check: no identity → status, never a fabricated pass ───────────────────
{
  const bareTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-bare-'))
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: bareTmp }))
  const res = await server.tools.dna_check({ cwd: bareTmp })
  const payload = parse(res)
  expect(payload.status === 'no-identity', `no identity → status no-identity, not a fabricated pass (got ${payload.status})`)
  expect(Array.isArray(payload.findings) && payload.findings.length === 0, 'no-identity: empty findings, not omitted')
  fs.rmSync(bareTmp, { recursive: true, force: true })
}

// ── dna_inventory: components are listed as structured data ────────────────────
{
  const server = fakeServer()
  inventoryToolGroup.register(server, async () => ({ root: tmp }))
  const res = await server.tools.dna_inventory({ cwd: tmp })
  const payload = parse(res)
  expect(payload.status === 'report' && payload.count === 1, `one component listed (got ${payload.status}/${payload.count})`)
  expect(payload.components?.[0]?.name === 'Card', 'component name present')
  expect(Array.isArray(payload.components?.[0]?.props) && payload.components[0].props.includes('title'), 'component props present')
  expect(/bordered content block/.test(payload.components?.[0]?.useWhen ?? ''), 'component "use when" description present')
}

// ── dna_inventory: no inventory.dirs configured → no-op, not a fabricated report ──
{
  const noConfigTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-noconfig-'))
  await runStart({ yes: true, root: noConfigTmp })
  const server = fakeServer()
  inventoryToolGroup.register(server, async () => ({ root: noConfigTmp }))
  const handler = server.tools.dna_inventory
  expect(typeof handler === 'function', 'dna_inventory registered')
  const res = await handler({ cwd: noConfigTmp })
  const payload = parse(res)
  expect(payload.status === 'no-op' && payload.count === 0, `no inventory.dirs configured → no-op, count 0 (got ${payload.status}/${payload.count})`)
  expect(typeof payload.message === 'string' && payload.message.length > 0, 'no-op carries a reason, not a silent empty list')
  fs.rmSync(noConfigTmp, { recursive: true, force: true })
}

// ── the write-boundary guarantee: nothing outside .dna/ changed across every call above ──
{
  const after = snapshotTree(tmp)
  let drift = null
  for (const [file, content] of before) if (after.get(file) !== content) drift = file
  for (const file of after.keys()) if (!before.has(file)) drift = drift ?? `new file: ${file}`
  expect(!drift, `no MCP tool call wrote outside .dna/ (drift: ${drift ?? 'none'})`)
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log(failures ? `\n✗ mcp tool fixture — ${failures} failure(s).` : '\n✓ mcp tool fixture — dna_check/dna_inventory return real structured findings; zero writes outside .dna/.')
process.exit(failures ? 1 : 0)
