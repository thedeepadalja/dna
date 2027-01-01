#!/usr/bin/env node
/**
 * MCP tool fixture (issue #51) — dna_similar returns runSimilar's rebuild-detection
 * findings as structured data, never writes outside .dna/.
 *
 * Same style as test/mcp.test.mjs (fake McpServer, direct handler calls) and reuses
 * test/similar.test.mjs's fixture shape (a leaf-clone + tag-swapped-tile-clone plant,
 * plus an unrelated control subtree that must not match) since that's the known way
 * to make `runSimilar` actually produce findings.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { similarToolGroup } from '../mcp/tools/similar-tools.mjs'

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

console.log('\nmcp tool fixture — dna_similar returns structured rebuild-detection findings, never writes source')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }

// ── setup: a project with a 2-component library and a page that rebuilds both ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-similar-'))
w(tmp, 'ds-lint.config.json', JSON.stringify({
  includePaths: ['app'],
  tokenSources: ['app/tokens.css'],
  inventory: { dirs: ['app/components'] },
  rules: {},
}))
w(tmp, 'app/tokens.css', ':root { --ink: 0 0% 0%; }\n')
w(tmp, 'app/components/Tag.tsx', `
export function Tag({ children }: { children: string }) {
  return <span className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold bg-gray-100 text-gray-600">{children}</span>
}
`)
w(tmp, 'app/components/Tile.tsx', `
export function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">{label}</span>
      <span className="text-lg font-bold text-gray-900">{value}</span>
    </div>
  )
}
`)
w(tmp, 'app/pages/Screen.tsx', `
export function Screen() {
  return (
    <main>
      <span className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold bg-gray-100 text-gray-600">new</span>
      <div className="flex flex-col gap-1">
        <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">Revenue</div>
        <div className="text-lg font-bold text-gray-900">$12k</div>
      </div>
      <form className="mx-auto max-w-md space-y-6 border-t pt-8">
        <input type="email" className="w-full border-b outline-none" />
        <textarea rows={4} className="w-full resize-none bg-transparent" />
        <button type="submit" className="w-full bg-black text-white py-3">Send</button>
      </form>
    </main>
  )
}
`)

// snapshot the whole tree (outside .dna/) right before every MCP tool call below —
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

// ── dna_similar: both rebuilds caught, control not, as structured data ─────────
{
  const server = fakeServer()
  similarToolGroup.register(server, async () => ({ root: tmp }))
  const handler = server.tools.dna_similar
  expect(typeof handler === 'function', 'dna_similar registered')
  const res = await handler({ audit: true, cwd: tmp })
  const payload = parse(res)
  expect(payload.status === 'findings' && payload.count === 2, `two rebuild findings reported (got ${payload.status}/${payload.count})`)
  expect(Array.isArray(payload.findings) && payload.findings.length === 2, 'findings array present with 2 entries')
  const names = payload.findings.map((f) => f.name).sort()
  expect(names[0] === 'Tag' && names[1] === 'Tile', `leaf clone (Tag) and tag-swapped tile clone (Tile) both caught (got ${names.join(', ')})`)
  for (const f of payload.findings) {
    expect(f.file === 'app/pages/Screen.tsx' && f.line > 0, `finding carries file + line (got ${f.file}:${f.line})`)
    expect(typeof f.score === 'number' && f.score >= 0.8 && f.score <= 1, `finding carries a similarity score >= threshold (got ${f.score})`)
    expect(typeof f.path === 'string' && f.path.length > 0, 'finding carries the matched component path')
  }
  expect(!payload.findings.some((f) => /form|Send/.test(JSON.stringify(f))), 'the unrelated control form is not flagged')
}

// ── dna_similar: similar.minCoverage's dropped count reaches the MCP payload ───
// (issue #216) — same Panel/fragment shape as test/similar-min-coverage.test.mjs, kept
// self-contained here rather than imported, since this file's own project() helper
// writes its own tmp dir/config per case.
{
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-similar-mincov-'))
  w(tmp2, 'ds-lint.config.json', JSON.stringify({
    includePaths: ['app'],
    tokenSources: ['app/tokens.css'],
    inventory: { dirs: ['app/components'] },
    rules: {},
    similar: { minCoverage: 0.95 }, // well above this fixture's real (partial) coverage
  }))
  w(tmp2, 'app/tokens.css', ':root { --ink: 0 0% 0%; }\n')
  w(tmp2, 'app/components/Panel.tsx', `
export function Panel() {
  return (
    <div className="panel-shell panel-elevated">
      <div className="panel-row-one flex items-center gap-2"><span className="panel-icon-one h-4 w-4">A</span><span className="panel-label-one text-sm">Alpha</span></div>
      <div className="panel-row-two flex items-center gap-2"><span className="panel-icon-two h-4 w-4">B</span><span className="panel-label-two text-sm">Beta</span></div>
      <div className="panel-row-three flex items-center gap-2"><span className="panel-icon-three h-4 w-4">C</span><span className="panel-label-three text-sm">Gamma</span></div>
      <div className="panel-row-four flex items-center gap-2"><span className="panel-icon-four h-4 w-4">D</span><span className="panel-label-four text-sm">Delta</span></div>
    </div>
  )
}
`)
  w(tmp2, 'app/pages/Screen.tsx', `
export function Screen() {
  return (
    <div className="panel-shell panel-elevated">
      <div className="panel-row-one flex items-center gap-2"><span className="panel-icon-one h-4 w-4">A</span><span className="panel-label-one text-sm">Alpha</span></div>
      <div className="panel-row-two flex items-center gap-2"><span className="panel-icon-two h-4 w-4">B</span><span className="panel-label-two text-sm">Beta</span></div>
    </div>
  )
}
`)
  const server = fakeServer()
  similarToolGroup.register(server, async () => ({ root: tmp2 }))
  const res = await server.tools.dna_similar({ audit: true, cwd: tmp2 })
  const payload = parse(res)
  expect(payload.count === 0, `[minCoverage] the coverage-dropped match is not in \`findings\` (got count ${payload.count})`)
  expect(payload.droppedForCoverage && payload.droppedForCoverage.count === 1, `[minCoverage] droppedForCoverage.count === 1 on the MCP payload (got ${JSON.stringify(payload.droppedForCoverage)})`)
  expect(payload.droppedForCoverage?.matches?.[0]?.name === 'Panel', '[minCoverage] the dropped match names the matched library component')
  fs.rmSync(tmp2, { recursive: true, force: true })
}

// ── dna_similar: composition pairs reach the MCP payload (#722) ────────────────
{
  const tmp3 = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-similar-722-'))
  w(tmp3, 'ds-lint.config.json', JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'], inventory: { dirs: ['app/components'] }, rules: {}, vendored: false }))
  w(tmp3, 'app/tokens.css', ':root { --ink: 0 0% 0%; }\n')
  w(tmp3, 'app/components/Chip.tsx', `export function Chip({ children }: any) {
  return <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">{children}</span>
}
`)
  w(tmp3, 'app/components/ChipSlot.tsx', `import { Chip } from './Chip'
export function ChipSlot({ label }: any) {
  return <><Chip>{label}</Chip></>
}
`)
  const server = fakeServer()
  similarToolGroup.register(server, async () => ({ root: tmp3 }))
  const payload = parse(await server.tools.dna_similar({ audit: true, cwd: tmp3 }))
  expect(!(payload.findings ?? []).length, `[#722] ChipSlot, which renders <Chip>, is not reported as a rebuild (got ${JSON.stringify(payload.findings)})`)
  const d = payload.droppedComposition
  expect(d?.count === 1 && [d.matches?.[0]?.component, d.matches?.[0]?.name].sort().join() === 'Chip,ChipSlot', `[#722] droppedComposition names the pair on the MCP payload (got ${JSON.stringify(d)})`)
  fs.rmSync(tmp3, { recursive: true, force: true })
}

// ── dna_similar: no identity → status, never a fabricated pass ─────────────────
{
  const bareTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-similar-bare-'))
  const server = fakeServer()
  similarToolGroup.register(server, async () => ({ root: bareTmp }))
  const res = await server.tools.dna_similar({ cwd: bareTmp })
  const payload = parse(res)
  expect(payload.status === 'no-identity', `no identity → status no-identity, not a fabricated pass (got ${payload.status})`)
  expect(Array.isArray(payload.findings) && payload.findings.length === 0, 'no-identity: empty findings, not omitted')
  fs.rmSync(bareTmp, { recursive: true, force: true })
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
console.log(failures ? `\n✗ mcp similar tool fixture — ${failures} failure(s).` : '\n✓ mcp similar tool fixture — dna_similar returns real structured findings; zero writes outside .dna/.')
process.exit(failures ? 1 : 0)
