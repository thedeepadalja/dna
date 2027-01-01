#!/usr/bin/env node
/**
 * MCP tool fixture (issue #52) — dna_start_preview returns the same identity `dna
 * start` would produce as structured data, and never writes anything anywhere.
 *
 * Same style as test/mcp-similar.test.mjs (fake McpServer, direct handler calls,
 * whole-tree byte-identical-before/after snapshot including `.dna/`, since this tool
 * must not write there either — unlike dna_similar, which is allowed to own `.dna/`).
 * Also cross-checks the preview against the REAL `runStart` on an identical fixture,
 * per the issue's third acceptance criterion: calling the real `dna start` afterward
 * must produce output consistent with what the preview showed.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'
import { runStart } from '../core/index.mjs'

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

console.log('\nmcp tool fixture — dna_start_preview returns the draft identity as structured data, never writes anything')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }

// ── setup: a project with CSS custom properties + a couple of observed-but-undeclared
// colours + seen-once/recurring font sizes — the same shape first-run.test.mjs uses,
// since that's the known way to exercise every section of the generated identity.
function makeFixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-start-preview-'))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles/app.css'), `
:root {
  --ink: #14141a;
  --paper: #fbfbf9;
  --brand: #0a5c36;
}
.page { color: var(--ink); background: var(--paper); padding: 16px; font-size: 16px; }
.title { font-size: 24px; color: var(--brand); }
.body { font-size: 16px; }
.note { font-size: 12px; padding: 8px; border-radius: 8px; }
.cta { background: #0a5c36; padding: 12px; border-radius: 12px; }
.grid { margin: 24px; }
.header { color: #fff; border-bottom: 1px solid #fff; }
`)
  return tmp
}

// `runStart` on a COPY of the tree `before` snapshots, console silenced — the reference the
// preview's forwarded fields are compared against, without touching the previewed project.
async function runStartQuiet(root, before) {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-start-preview-ref-'))
  for (const [f, c] of before) w(copy, f, c)
  const orig = console.log
  console.log = () => {}
  try { return await runStart({ root: copy }) } finally { console.log = orig; fs.rmSync(copy, { recursive: true, force: true }) }
}

function snapshotTree(root) {
  const out = new Map()
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules') continue
      const fp = path.join(dir, e.name)
      if (e.isDirectory()) walk(fp)
      else out.set(path.relative(root, fp), fs.readFileSync(fp, 'utf8'))
    }
  }
  walk(root)
  return out
}

// ── dna_start_preview: structured draft matches what `dna start` would extract ──
{
  const tmp = makeFixture()
  const before = snapshotTree(tmp)

  const server = fakeServer()
  startToolGroup.register(server, async () => ({ root: tmp }))
  const handler = server.tools.dna_start_preview
  expect(typeof handler === 'function', 'dna_start_preview registered')

  const res = await handler({ cwd: tmp })
  const payload = parse(res)

  expect(payload.status === 'draft', `preview reports a draft, not a fabricated pass (got ${payload.status})`)
  expect(typeof payload.identityContent === 'string' && payload.identityContent.includes('palette:'), 'preview carries the full would-be identity.yaml text')
  expect(payload.wouldWrite.identityPath === path.join(tmp, '.dna/identity.yaml'), 'preview reports the path it would write, without writing it')

  const paletteNames = payload.palette.map((p) => p.name)
  expect(paletteNames.includes('ink') && paletteNames.includes('paper') && paletteNames.includes('brand'), `declared palette vars present (got ${paletteNames.join(', ')})`)
  const observedWhite = payload.palette.find((p) => p.value === '#ffffff')
  expect(observedWhite && observedWhite.declared === false && observedWhite.observedCount === 2, `observed-but-undeclared #fff surfaced with its usage count (got ${JSON.stringify(observedWhite)})`)
  for (const p of payload.palette) expect(p.provenance && p.provenance.from === 'code', `palette entry ${p.name} carries provenance.from === 'code'`)

  const stepNames = payload.typeScale.map((t) => t.name)
  expect(stepNames.includes('step-24') && stepNames.includes('step-12') && stepNames.includes('step-16'), `type scale steps present (got ${stepNames.join(', ')})`)
  const step12 = payload.typeScale.find((t) => t.name === 'step-12')
  expect(step12.count === 1, 'seen-once size carries its count, not silently dropped')
  const step16 = payload.typeScale.find((t) => t.name === 'step-16')
  expect(step16.count === 2, 'recurring size carries its count')

  expect(typeof payload.spacing.grid === 'number' && payload.spacing.grid > 0, `spacing grid present (got ${payload.spacing.grid})`)
  expect(Array.isArray(payload.families.allowed) && Array.isArray(payload.families.observed), 'families section present as structured data')
  expect(Array.isArray(payload.forbidden) && payload.forbidden.includes('off-grid-spacing'), 'forbidden patterns present')
  expect(typeof payload.summary === 'string' && payload.summary.length > 0, 'human-readable summary line present')
  // #263 — nothing was skipped or redefined here, so neither key exists (absent, never null/[])
  expect(!('skipped' in payload) && !('redefinedTokens' in payload), `a clean project's payload has no "skipped" and no "redefinedTokens" key (got keys ${Object.keys(payload).join(', ')})`)

  // ── zero writes: whole tree (including .dna/) byte-identical before/after ──
  const after = snapshotTree(tmp)
  let drift = null
  for (const [file, content] of before) if (after.get(file) !== content) drift = `changed: ${file}`
  for (const file of after.keys()) if (!before.has(file)) drift = drift ?? `new file: ${file}`
  expect(!drift, `preview call wrote nothing anywhere, including .dna/ (drift: ${drift ?? 'none'})`)
  expect(!fs.existsSync(path.join(tmp, '.dna')), 'preview call did not create .dna/ at all')
  expect(!fs.existsSync(path.join(tmp, 'ds-lint.config.json')), 'preview call did not write a starter ds-lint.config.json')

  // ── consistency: the real `dna start` (CLI path), run afterward on the SAME fixture,
  // produces output consistent with what the preview showed ──
  const startResult = await runStart({ root: tmp })
  expect(startResult.status === 'pass', 'real dna start succeeds on the same fixture afterward')
  const realIdentity = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  const previewIdentity = payload.identityContent
  // the generated-on date line differs only if the clock ticks over midnight mid-test;
  // compare everything else byte-for-byte.
  const stripDate = (s) => s.replace(/generated by `dna start` on \d{4}-\d{2}-\d{2}/, 'generated by `dna start` on <date>')
  expect(stripDate(realIdentity) === stripDate(previewIdentity), 'real `dna start` output matches exactly what the preview showed')

  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── dna_start_preview: no sources → no-op, never a fabricated draft ─────────────
{
  const bareTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-start-preview-bare-'))
  const server = fakeServer()
  startToolGroup.register(server, async () => ({ root: bareTmp }))
  const res = await server.tools.dna_start_preview({ cwd: bareTmp })
  const payload = parse(res)
  expect(payload.status === 'no-op', `no sources → status no-op, not a fabricated draft (got ${payload.status})`)
  expect(typeof payload.message === 'string' && payload.message.length > 0, 'no-op carries a human-readable message')
  expect(fs.readdirSync(bareTmp).length === 0, 'preview call on an empty project created nothing at all')
  fs.rmSync(bareTmp, { recursive: true, force: true })
}

// ── dna_start_preview: existing identity.yaml → no-op unless force, still zero writes ──
{
  const tmp = makeFixture()
  // loadConfig synthesizes a config from an existing identity.yaml when no
  // ds-lint.config.json is present, defaulting includePaths to ['src'] — give it a
  // real config matching the fixture's actual 'styles' dir so a force:true preview can
  // still extract something (this is pre-existing `loadConfig` behavior, not something
  // this issue changes).
  w(tmp, 'ds-lint.config.json', JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/**/*.css'] }))
  fs.mkdirSync(path.join(tmp, '.dna'), { recursive: true })
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), '# existing record\npalette: {}\n')
  const before = snapshotTree(tmp)

  const server = fakeServer()
  startToolGroup.register(server, async () => ({ root: tmp }))

  const noForce = parse(await server.tools.dna_start_preview({ cwd: tmp }))
  expect(noForce.status === 'no-op' && /already exists/.test(noForce.message), `existing identity.yaml without force → no-op (got ${noForce.status})`)

  const withForce = parse(await server.tools.dna_start_preview({ cwd: tmp, force: true }))
  expect(withForce.status === 'draft', `existing identity.yaml WITH force:true → draft preview shown (got ${withForce.status})`)

  const after = snapshotTree(tmp)
  let drift = null
  for (const [file, content] of before) if (after.get(file) !== content) drift = `changed: ${file}`
  for (const file of after.keys()) if (!before.has(file)) drift = drift ?? `new file: ${file}`
  expect(!drift, `force:true preview still wrote nothing (drift: ${drift ?? 'none'})`)

  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── Issue #263 — the NAMED skips reach the agent, not only their count ──────────
// `summary` said "3 token(s) skipped (…) — see warnings"; the warnings are `dna start`'s
// console lines, which this tool never prints. The payload now carries `skipped`.
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-start-preview-skips-'))
  w(tmp, 'ds-lint.config.json', JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/tokens.css'] }))
  w(tmp, 'styles/tokens.css', ':root { --ink: #14141a; --odd: notacolor(1); --a\\:b: #123456; --bg: #ffffff; }\n.alt { --bg: #000000; }\n')
  w(tmp, 'styles/app.css', '.a { color: var(--ink); background: rgba(1, 2, 3, .5); }\n')
  w(tmp, 'styles/broken.css', '.x { color: \n')
  const before = snapshotTree(tmp)
  const server = fakeServer()
  startToolGroup.register(server, async () => ({ root: tmp }))
  const payload = parse(await server.tools.dna_start_preview({ cwd: tmp }))
  const real = await runStartQuiet(tmp, before)
  expect(payload.status === 'draft' && payload.skipped && typeof payload.skipped === 'object', `the draft carries "skipped" (got ${JSON.stringify(payload.skipped)})`)
  const byName = Object.fromEntries((payload.skipped?.files || []).map((f) => [f.file, f]))
  expect(payload.skipped?.count === 4 && payload.skipped.files.length === 4, `…with every skip, not a count alone (got ${payload.skipped?.count}: ${JSON.stringify(Object.keys(byName))})`)
  expect(byName['--odd']?.reason === 'unclassified-value' && /notacolor\(1\)/.test(byName['--odd'].detail), 'a custom property with an unclassifiable value is named, with the value')
  expect(byName['--a\\:b']?.reason === 'unsupported-token-name' && /escape/.test(byName['--a\\:b'].detail), 'a custom property whose name dna does not carry is named, with why')
  expect(byName['rgba(1, 2, 3, .5)']?.reason === 'unnamable-observed-color', 'an observed colour dna cannot name is named')
  expect(byName['styles/broken.css']?.reason === 'parse-error', 'a file that does not parse is named')
  expect(['parse-error', 'unclassified-value', 'unsupported-token-name', 'unnamable-observed-color'].every((r) => payload.skipped.byReason[r] === 1) && Object.keys(payload.skipped.byReason).length === 4, `byReason accounts for all four (got ${JSON.stringify(payload.skipped.byReason)})`)
  expect(/1 file\(s\), 2 token\(s\) and 1 value\(s\) skipped/.test(payload.summary), `the summary line counts them per unit (got ${payload.summary.match(/[^·]*skipped[^·]*/)?.[0]})`)
  expect(JSON.stringify(payload.skipped) === JSON.stringify(real.skipped), 'it is exactly the `skipped` the real `dna start` returns for the same project')
  // redefinedTokens was already forwarded (through the structured draft); pinned here
  expect(payload.redefinedTokens?.length === 1 && payload.redefinedTokens[0].name === 'bg' && payload.redefinedTokens[0].value === '#000000' && payload.redefinedTokens[0].others[0].value === '#ffffff', `"redefinedTokens" names the property declared twice, with both values (got ${JSON.stringify(payload.redefinedTokens)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
// a no-op draft says why, too: the only token source does not parse
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-start-preview-noop-skips-'))
  w(tmp, 'ds-lint.config.json', JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/tokens.css'] }))
  w(tmp, 'styles/tokens.css', ':root { --ink: \n')
  const server = fakeServer()
  startToolGroup.register(server, async () => ({ root: tmp }))
  const payload = parse(await server.tools.dna_start_preview({ cwd: tmp }))
  expect(payload.status === 'no-op' && payload.skipped?.files?.some((f) => f.file === 'styles/tokens.css' && f.reason === 'parse-error'), `a no-op preview names the file that could not be parsed (got ${JSON.stringify(payload)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
// the tool descriptions tell an agent these keys exist
{
  const described = {}
  const capture = { tool: (name, description) => { described[name] = description } }
  startToolGroup.register(capture, async () => ({ root: '.' }))
  const { checkToolGroup } = await import('../mcp/tools/check-tools.mjs')
  checkToolGroup.register(capture, async () => ({ root: '.' }))
  expect(/`skipped`/.test(described.dna_start_preview) && /unsupported-token-name/.test(described.dna_start_preview) && /unnamable-observed-color/.test(described.dna_start_preview), 'dna_start_preview\'s description documents `skipped` and its reasons')
  expect(/`redefinedTokens`/.test(described.dna_start_preview) && /LAST/.test(described.dna_start_preview), 'dna_start_preview\'s description documents `redefinedTokens`')
  expect(/"skipped\.unsupportedNames"/.test(described.dna_check) && /unsupported-token-name/.test(described.dna_check), 'dna_check\'s description documents "skipped.unsupportedNames"')
}

console.log(failures ? `\n✗ mcp start-preview tool fixture — ${failures} failure(s).` : '\n✓ mcp start-preview tool fixture — dna_start_preview returns the real draft identity as structured data; zero writes anywhere.')
process.exit(failures ? 1 : 0)
