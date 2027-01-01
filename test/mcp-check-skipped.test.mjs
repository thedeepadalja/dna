#!/usr/bin/env node
/**
 * Issue #101 — follow-up to #98. #98 added `result.skipped = { count, reason, files }`
 * to `runLint`'s return value, already forwarded to the CLI's printed output. This
 * confirms `dna_check`'s MCP payload forwards it too, mirroring the existing
 * `result.staleness` conditional-inclusion pattern in `mcp/tools/check-tools.mjs`
 * exactly: present when `runLint` reports skipped files, omitted entirely (not
 * null/empty) when nothing was skipped.
 *
 * UPDATED for issue #105: `result.skipped`'s shape generalized from `{ count, reason,
 * files: [string] }` (one reason per whole run) to `{ count, byReason, files: [{ file,
 * reason, detail }] }` (multiple reason types can co-occur — no-resolver, parse-error,
 * unreadable, alongside #98's resolver-unavailable) — see core/lint.mjs's unified
 * coverage-accounting mechanism and test/coverage-accounting.test.mjs for the other
 * reason types. `mcp/tools/check-tools.mjs` itself needed NO code change: it forwards
 * `result.skipped` as-is (`if (result.skipped) payload.skipped = result.skipped`), so
 * the generalization at the source automatically generalizes the MCP payload too —
 * this test's assertions were updated to match the new shape.
 *
 * Exercises the real degrade path end-to-end via a child process with a Node ESM
 * loader hook that shadows the `typescript` specifier (same technique
 * skipped-resolver-report.test.mjs uses to prove the real incompatible-module path,
 * not a mocked flag), calling the actual MCP `dna_check` handler — see
 * fixtures/mcp-check-skipped-child.mjs.
 */
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

console.log('\nmcp dna_check skipped forwarding — payload carries result.skipped like it already carries result.staleness')

function runChild() {
  const raw = execFileSync(
    process.execPath,
    ['--experimental-loader', './fixtures/fake-ts-loader.mjs', './fixtures/mcp-check-skipped-child.mjs'],
    { cwd: __dirname, encoding: 'utf8' },
  )
  return JSON.parse(raw)
}

// ── typescript present but incompatible (TS7 shape), .tsx in scope, no CSS ──────
{
  const r = runChild()
  expect(r.threw !== true, `did not throw (${r.message ?? 'ok'})`)
  expect(r.payload?.skipped?.count === 1, `payload.skipped.count === 1 (got ${JSON.stringify(r.payload?.skipped)})`)
  expect(r.payload?.skipped?.byReason?.['resolver-unavailable'] === 1, `payload.skipped.byReason['resolver-unavailable'] === 1 (got ${JSON.stringify(r.payload?.skipped?.byReason)})`)
  expect(/typescript .* is not supported \(requires \^5\)/.test(r.payload?.skipped?.files?.[0]?.detail ?? ''), `payload.skipped.files[0].detail names the version + requirement (got "${r.payload?.skipped?.files?.[0]?.detail}")`)
  expect(Array.isArray(r.payload?.skipped?.files) && r.payload.skipped.files.some((f) => f.file.endsWith('Button.tsx') && f.reason === 'resolver-unavailable'), `payload.skipped.files lists the skipped file with its reason (got ${JSON.stringify(r.payload?.skipped?.files)})`)
}

// ── nothing skipped (real typescript, this test suite's own environment) → field
// omitted entirely, not null/empty — the same convention `staleness` already uses ──
{
  const { checkToolGroup } = await import('../mcp/tools/check-tools.mjs')
  const fs = await import('node:fs')
  const os = await import('node:os')
  const { runStart } = await import('../core/index.mjs')

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-noskip-'))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), ':root { --ink: #14141a; }\n.page { color: var(--ink); }\n')
  await runStart({ root: tmp })

  function fakeServer() {
    const tools = {}
    return { tools, tool: (name, _description, _schema, handler) => { tools[name] = handler } }
  }
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: tmp }))
  const res = await server.tools.dna_check({ audit: true, cwd: tmp })
  const payload = JSON.parse(res.content[0].text)
  expect(!('skipped' in payload), `no skipped files → "skipped" key entirely absent from payload, not null/empty (got ${JSON.stringify(payload.skipped)})`)

  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures === 0 ? `\n✓ mcp dna_check skipped forwarding: all checks passed\n` : `\n✗ mcp dna_check skipped forwarding: ${failures} failure(s)\n`)
process.exit(failures === 0 ? 0 : 1)
