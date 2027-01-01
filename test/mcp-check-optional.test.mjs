#!/usr/bin/env node
/**
 * MCP tool fixture (issue #53) — dna_check folds render/manifest sub-check findings
 * into its payload when those optional modules are present and configured, and
 * degrades cleanly (byte-identical lint+cn-only payload, no missing-module noise) when
 * they're absent or unconfigured — mirroring `bin/dna.mjs`'s `check()`/`want('render')`/
 * `want('manifest')` lazy-load pattern.
 *
 * Same style as test/mcp.test.mjs (fake McpServer, direct handler calls).
 *
 * render's own peer dependency (puppeteer-core) is NOT installed in this workspace
 * (packages/dna/package.json lists it as an optional peerDependency) — that is itself
 * the realistic "module present on disk, but not usable in this environment" case:
 * `render/rendered.mjs` always imports successfully (it's a file in this package, not a
 * separate npm package), then `runRendered` itself reports `no-op` ("puppeteer-core not
 * installed") the same way it does for the CLI. That's exercised end-to-end below and
 * confirms the clean-degrade path. Driving a REAL render violation would need a live
 * Chrome + vite dev server, which isn't available in this environment either — so the
 * finding-shape mapping for render violations (the part this issue actually adds) is
 * covered by a direct unit test of `renderFindings` (render/rendered.mjs) on route result
 * objects — the same function `runRendered` builds its `findings` with (#494). The
 * manifest module has no external runtime dependency, so its
 * present-and-configured-with-a-real-violation path is exercised fully end-to-end.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { renderFindings } from '../render/rendered.mjs'
import { runCheckManifest } from '../figma/index.mjs'
import { runStart } from '../core/index.mjs'
import { withOutputSink } from '../core/output.mjs'

/** Run `fn` with dna's printed lines kept off the test's output. */
async function captureQuietly(fn) {
  const lines = []
  const result = await withOutputSink((args) => { lines.push(args.join(' ')) }, fn)
  return { result, lines }
}

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

function fakeServer() {
  const tools = {}
  return { tools, tool: (name, _description, _schema, handler) => { tools[name] = handler } }
}
function parse(res) { return JSON.parse(res.content[0].text) }
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }

console.log('\nmcp tool fixture — dna_check folds render/manifest findings in when configured, degrades cleanly when not')

// ── unit test: renderFindings from route result objects (#494: never from printed lines) ──
{
  const findings = renderFindings([{
    path: '/home', outcome: 'violations', checked: 5, selector: 'body',
    violations: [
      { prop: 'font-size', cls: 'text-lg', expected: '18px', got: '16px', el: 'div#hero', text: 'Welcome back' },
      { prop: 'color', cls: 'text-primary', expected: 'rgb(20, 20, 26)', got: 'rgb(0, 0, 0)', el: 'span', text: 'Total' },
    ],
  }], '2 element(s) not rendering their design token (source was fine; the render is not).')
  expect(findings.length === 2, `renderFindings gives one finding per violation, no step finding beside them (got ${findings.length})`)
  expect(findings[0].rule === 'rendered-font-size' && findings[0].severity === 'error', `first finding: rule/severity (got ${findings[0]?.rule}/${findings[0]?.severity})`)
  expect(findings[0].file === '/home' && findings[0].line === null, `first finding: file is the route, line is null (got ${findings[0]?.file}/${findings[0]?.line})`)
  expect(findings[0].value === 'expected 18px, got 16px <div#hero> "Welcome back"', `first finding: value carries expected/got (got ${findings[0]?.value})`)
  expect(findings[1].rule === 'rendered-color', `second finding rule (got ${findings[1]?.rule})`)
  expect(findings.every((f) => f.source === 'render' && f.kind === 'element' && f.message === f.value), 'every render finding tagged source: render, kind: element, with its message')
}

// ── unit test: runCheckManifest returns its findings as data (#494: never parsed from its lines) ──
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-optional-manifest-unit-'))
  w(root, 'manifest.config.json', JSON.stringify({ screens: {} }))
  w(root, 'manifests/home.json', JSON.stringify({ screen: 'home', figma: 'k', page: 'pages/Home.tsx', sections: ['hero', 'body', 'footer'] }))
  w(root, 'manifests/pricing.json', JSON.stringify({ screen: 'pricing', figma: 'k', page: 'pages/Pricing.tsx', sections: ['hero'] }))
  w(root, 'pages/Home.tsx', '<main><div data-section="hero"/><div data-section="body"/></main>\n')
  w(root, 'pages/Pricing.tsx', '<main><div data-section="hero"/><div data-section="extra"/></main>\n')
  const { result } = await captureQuietly(() => runCheckManifest({ root }))
  const findings = result.findings ?? []
  expect(findings.length === 2, `runCheckManifest returns both violations (got ${JSON.stringify(findings)})`)
  expect(findings[0]?.rule === 'manifest-section-missing' && findings[0]?.severity === 'error' && findings[0]?.file === 'home', `missing-section finding (got ${JSON.stringify(findings[0])})`)
  expect(findings[1]?.rule === 'manifest-extra-section' && findings[1]?.severity === 'warn' && findings[1]?.file === 'pricing', `extra-section finding (got ${JSON.stringify(findings[1])})`)
  expect(findings.every((f) => f.source === 'manifest' && f.kind === 'section'), 'every manifest finding tagged source: manifest, kind: section')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── setup: a project with an identity (so the lint layer's own gate passes) ────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-optional-'))
w(tmp, 'styles/app.css', ':root { --ink: #14141a; --paper: #fbfbf9; }\n.page { color: var(--ink); background: var(--paper); }\n')
await runStart({ root: tmp })

// ── absent case: no render/manifest config anywhere → payload unchanged from lint-only ──
{
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: tmp }))
  const res = await server.tools.dna_check({ audit: true, cwd: tmp })
  const payload = parse(res)
  expect(payload.status === 'no-op' || payload.status === 'pass', `absent render/manifest config: clean lint baseline, not fail (got ${payload.status})`)
  expect(payload.findings.every((f) => f.source === undefined), 'absent case: no render/manifest-sourced findings leak into the payload')
  expect(!('render' in payload) && !('manifest' in payload), 'absent case: no missing-module field cluttering the payload')
}

// ── render, module present + a config file exists, but nothing actually to render
// (no routes configured — the last no-op guard `runRendered` hits before it would ever
// spawn a dev server/browser, so this is safe to drive for real in any environment,
// unlike a route that reaches the puppeteer/Chrome/vite pipeline): clean no-op fold ──
{
  w(tmp, 'check-rendered.config.json', JSON.stringify({ scopePaths: ['app'], routes: [] }))
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: tmp }))
  const res = await server.tools.dna_check({ audit: true, cwd: tmp })
  const payload = parse(res)
  expect(payload.status !== 'fail', `render module present but nothing configured to render: no false failure (got ${payload.status})`)
  expect(payload.findings.filter((f) => f.source === 'render').length === 0, 'render present but no-op: zero render findings, no error, no noise')
  fs.rmSync(path.join(tmp, 'check-rendered.config.json'))
}

// ── manifest, present and configured with a REAL structural violation ──────────────
{
  w(tmp, 'manifest.config.json', JSON.stringify({ manifestDir: 'manifests' }))
  w(tmp, 'manifests/home.json', JSON.stringify({ screen: 'home', figma: 'fixture-key', page: 'app/pages/Home.tsx', sections: ['hero', 'footer'] }))
  w(tmp, 'app/pages/Home.tsx', '<main><div data-section="hero">hi</div></main>\n') // footer missing on purpose

  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: tmp }))
  const res = await server.tools.dna_check({ audit: true, cwd: tmp })
  const payload = parse(res)
  expect(payload.status === 'fail', `real manifest violation folds into dna_check's status (got ${payload.status})`)
  const finding = payload.findings.find((f) => f.source === 'manifest')
  expect(!!finding, 'manifest finding present in the payload')
  expect(finding?.rule === 'manifest-section-missing', `manifest finding rule (got ${finding?.rule})`)
  expect(finding?.severity === 'error', `manifest finding severity (got ${finding?.severity})`)
  expect(finding?.file === 'home', `manifest finding carries the screen as file (got ${finding?.file})`)
  expect(payload.summary.errors >= 1, `summary.errors counts the manifest finding (got ${payload.summary?.errors})`)

  fs.rmSync(path.join(tmp, 'manifest.config.json'))
  fs.rmSync(path.join(tmp, 'manifests'), { recursive: true, force: true })
  fs.rmSync(path.join(tmp, 'app'), { recursive: true, force: true })
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log(failures ? `\n✗ mcp tool fixture — ${failures} failure(s).` : '\n✓ mcp tool fixture — dna_check folds in render/manifest correctly, degrades cleanly when absent.')
process.exit(failures ? 1 : 0)
