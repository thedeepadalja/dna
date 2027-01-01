#!/usr/bin/env node
/**
 * Issue #494 — `dna check --json`, one stable machine-readable result.
 *
 *   1. shape: `schema: 1`, a top-level `exitCode`, every lint finding with
 *      { file, line, rule, severity, kind, value, message, hint? }, every step in
 *      `stepResults` with { id, status: pass|no-op|fail|skipped, examined, skipped, unread };
 *   2. stdout holds the JSON document alone; the human lines go to stderr;
 *   3. determinism: the same tree gives the same bytes, run after run and copy after copy;
 *   4. parity: the MCP `dna_check` tool returns the very same document (one builder);
 *   5. `exitCode` (and the process's exit code) is the one the human `dna check` exits with;
 *   6. render and manifest findings come from the steps' result objects, every printed
 *      manifest error is a finding, and a render failure printed on stderr reaches the document;
 *   7. the human output without --json is unchanged (pinned text, two fixtures);
 *   8. `writeJsonDocument` writes exactly `JSON.stringify(doc, null, 2) + '\n'`;
 *   9. `--json --fix` is refused, nothing run.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { writeJsonDocument, CHECK_JSON_SCHEMA } from '../core/check-document.mjs'
import { fullDocument, canonical } from './mcp-full-document.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { oldEngine } from './fixtures/old-engine.mjs'

const BIN = fileURLToPath(new URL('../bin/dna.mjs', import.meta.url))
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const dna = (root, ...args) => spawnSync(process.execPath, [BIN, ...oldEngine(args)], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } })
const w = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const tmpDirs = []
const tmp = (name) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `dna-check-json-${name}-`)); tmpDirs.push(d); return d }
const parseJson = (text) => { try { return JSON.parse(text) } catch { return null } }

// ── fixtures (each made fresh, the same bytes every time) ─────────────────────────────
const CSS = `:root { --ink: #14141a; --paper: #fbfbf9; --brand: #0a5c36; }
.page { color: var(--ink); background: var(--paper); padding: 16px; font-size: 16px; }
.title { font-size: 24px; color: var(--brand); }
.note { font-size: 12px; padding: 8px; border-radius: 8px; }
.cta { background: #0a5c36; padding: 12px; border-radius: 12px; }
`
const DRIFT = `.bad { color: #FF5533; padding: 18px; border-radius: 7px; font-size: 15px; }\n`
function cssProject({ start = true } = {}) {
  const r = tmp('css')
  w(r, 'styles/app.css', CSS)
  if (start) { dna(r, 'start', '--yes'); fs.appendFileSync(path.join(r, 'styles/app.css'), DRIFT) }
  return r
}
function tailwindProject() {
  const r = tmp('tailwind')
  w(r, 'tailwind.config.js', `module.exports = { content: ['app/**/*.tsx'], theme: { extend: { colors: { brand: '#0a5c36', ink: '#14141a' } } } }\n`) // generic-ok: test fixture path
  w(r, 'app/App.tsx', `export function App() { return <div className="bg-brand text-ink p-4 rounded-md">hi <span className="text-sm p-2">x</span></div> }\n`)
  dna(r, 'start', '--yes')
  fs.appendFileSync(path.join(r, 'app/App.tsx'), `export const B = () => <p className="p-[13px] text-[#ff5533]">b</p>\n`)
  return r
}
function manifestProject({ start = true } = {}) {
  const r = tmp('manifest')
  w(r, 'styles/app.css', `:root { --ink: #14141a; }\n.a { color: var(--ink); padding: 8px; }\n`)
  w(r, 'manifest.config.json', JSON.stringify({ screens: { home: { figma: 'x', page: 'app/Home.tsx' }, gone: { figma: 'y', page: 'app/Gone.tsx' } } }))
  w(r, 'manifests/home.json', JSON.stringify({ screen: 'home', figma: 'x', page: 'app/Home.tsx', sections: ['Hero', 'Features', 'Footer'] }))
  w(r, 'manifests/gone.json', JSON.stringify({ screen: 'gone', figma: 'y', page: 'app/Gone.tsx', sections: ['A'] }))
  w(r, 'manifests/noname.json', JSON.stringify({ figma: 'z', page: 'app/Home.tsx', sections: ['Hero'] }))
  w(r, 'manifests/broken.json', '{ not json')
  w(r, 'app/Home.tsx', `export function Home() { return <main><section data-section="Footer"/><section data-section="Hero"/><section data-section="Extra"/></main> }\n`)
  w(r, 'check-rendered.config.json', JSON.stringify({ scopePaths: ['src'], routes: [{ path: '/' }] }))
  if (start) dna(r, 'start', '--yes')
  return r
}

// ── 1. shape ─────────────────────────────────────────────────────────────────────────
console.log('\n1. the document\'s shape')
const css = cssProject()
const run1 = dna(css, 'check', '--audit', '--json')
const doc = parseJson(run1.stdout)
expect(doc !== null, `stdout is one JSON document (got ${JSON.stringify(run1.stdout.slice(0, 200))})`)
expect(doc?.schema === 1 && CHECK_JSON_SCHEMA === 1, `"schema": 1 (got ${doc?.schema})`)
expect(doc?.exitCode === 1 && run1.status === 1, `top-level exitCode, and the process exits with it (got ${doc?.exitCode} / ${run1.status})`)
const lintFindings = (doc?.findings ?? []).filter((f) => !f.source)
expect(lintFindings.length === 4, `the four planted lint findings (got ${lintFindings.length})`)
const KINDS = new Set(['color', 'spacing', 'fontSize', 'radius', 'fontFamily', 'ref', 'token', 'class', 'ignore-comment'])
for (const f of lintFindings) {
  const has = ['file', 'line', 'rule', 'severity', 'kind', 'value', 'message'].every((k) => k in f)
  expect(has && typeof f.file === 'string' && Number.isInteger(f.line) && ['error', 'warn'].includes(f.severity) && KINDS.has(f.kind) && typeof f.message === 'string',
    `${f.rule}: { file, line, rule, severity, kind, value, message } (got ${JSON.stringify(f)})`)
}
expect(JSON.stringify(lintFindings.map((f) => f.kind)) === JSON.stringify(['color', 'spacing', 'radius', 'fontSize']), `kind says what each finding is about (got ${lintFindings.map((f) => f.kind)})`)
const near = lintFindings.find((f) => f.value === 'font-size: 15px')
expect(near?.message === 'font-size: 15px (nearest type step: 16px (step-16); or dna allow type 15 --why "<reason>")', `message is the text the human line prints, near-match note included (got ${JSON.stringify(near?.message)})`)
expect(lintFindings.find((f) => f.rule === 'off-grid-spacing')?.hint === 'nearest on-grid value: 20px', 'hint, where there is one')
const ids = (doc?.stepResults ?? []).map((s) => s.id)
expect(JSON.stringify(ids) === JSON.stringify(['lint', 'cn', 'render', 'manifest']), `stepResults: one per step, in step order (got ${ids})`)
for (const s of doc?.stepResults ?? []) {
  expect(['pass', 'no-op', 'fail', 'skipped'].includes(s.status) && (s.examined === null || Number.isInteger(s.examined)) && Array.isArray(s.skipped) && Array.isArray(s.unread),
    `${s.id}: { id, status, examined, skipped, unread } (got ${JSON.stringify(s)})`)
}
expect(doc?.stepResults?.[0]?.status === 'fail' && doc.stepResults[0].examined === 1, `lint: fail, 1 file examined (got ${JSON.stringify(doc?.stepResults?.[0])})`)
expect(doc?.stepResults?.[1]?.status === 'no-op' && doc.stepResults[1].reason === 'cn-not-configured', 'cn: no-op with its reason')
expect(doc?.steps?.lint?.status === 'fail' && doc?.summary?.errors === 4, 'the dna_check fields are all still there (steps, summary)')

// ── 2. stdout holds the document alone ───────────────────────────────────────────────
console.log('\n2. stdout is the document; the human lines are on stderr')
expect(run1.stdout.endsWith('}\n') && run1.stdout.startsWith('{'), 'stdout starts and ends with the document')
expect(/✗ ds-lint — 4 error\(s\)/.test(run1.stderr) && !/✗ ds-lint/.test(run1.stdout), `the human report went to stderr (got ${JSON.stringify(run1.stderr.slice(0, 120))})`)
{
  // a project's own console.log (a theme config's top level) never reaches the document
  const r = tmp('noisy')
  w(r, 'tailwind.config.js', `console.log('hello from the theme config')\nmodule.exports = { content: ['app/**/*.tsx'], theme: { extend: { colors: { brand: '#0a5c36' } } } }\n`) // generic-ok: test fixture path
  w(r, 'app/App.tsx', `export const A = () => <div className="bg-brand p-4">x</div>\n`)
  dna(r, 'start', '--yes')
  const res = dna(r, 'check', '--audit', '--json')
  expect(parseJson(res.stdout) !== null && !res.stdout.includes('hello from the theme config'), `project output never lands in the document (stdout parses: ${parseJson(res.stdout) !== null})`)
}

// ── 3. determinism ───────────────────────────────────────────────────────────────────
console.log('\n3. the same tree gives the same bytes')
{
  const run2 = dna(css, 'check', '--audit', '--json')
  const run3 = dna(css, 'check', '--audit', '--json')
  expect(run2.stdout === run3.stdout, 'two runs on one tree: byte-identical')
  expect(run1.stdout === run2.stdout, 'the first run and the next: byte-identical')
  const other = cssProject()
  expect(dna(other, 'check', '--audit', '--json').stdout === run1.stdout, 'a second copy of the same tree: byte-identical')
  const m1 = manifestProject(), m2 = manifestProject()
  // #543 (o) — with the render step's dependencies installed (a root `pnpm install` puts them where
  // `npm ci` does not), a message names the project's own directory, which differs between copies by
  // construction; the copies are compared with their own root name replaced
  const a = dna(m1, 'check', '--audit', '--json').stdout.split(m1).join('<root>'), b = dna(m2, 'check', '--audit', '--json').stdout.split(m2).join('<root>')
  expect(a === b && parseJson(a) !== null, 'lint + manifest findings: byte-identical across copies')
}

// ── 4. parity with dna_check ─────────────────────────────────────────────────────────
console.log('\n4. dna_check returns the same document')
const tools = {}
checkToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root: process.cwd() }))
// #665: the MCP result is paged; the whole document is read page by page (test/mcp-full-document.mjs).
// Parity is the same document: the same fields and values, findings in file order, key order aside.
const norm = (text) => { const d = JSON.parse(text); if (Array.isArray(d.findings)) d.findings = d.findings.map(canonical).sort(); return canonical(d) }
async function mcp(args) { return norm(JSON.stringify(await fullDocument(tools.dna_check, args))) }
{
  const a = cssProject(), b = cssProject()
  const viaMcp = await mcp({ cwd: a, audit: true })
  const viaCli = dna(b, 'check', '--audit', '--json').stdout
  expect(viaMcp === norm(viaCli), 'CSS fixture: the MCP document and the --json document are the same')
  const m1 = manifestProject(), m2 = manifestProject()
  expect(await mcp({ cwd: m1, audit: true, only: ['manifest'] }) === norm(dna(m2, 'check', '--audit', '--only=manifest', '--json').stdout), 'manifest fixture, only manifest: the same document')
  const t1 = tailwindProject(), t2 = tailwindProject()
  expect(await mcp({ cwd: t1, audit: true }) === norm(dna(t2, 'check', '--audit', '--json').stdout), 'Tailwind fixture: the same document')
  const n1 = cssProject({ start: false }), n2 = cssProject({ start: false })
  expect(await mcp({ cwd: n1, audit: true }) === norm(dna(n2, 'check', '--audit', '--json').stdout), 'no identity: the same document')
  const bad = JSON.stringify(await fullDocument(tools.dna_check, { cwd: n1, only: ['lnt'] }))
  expect(parseJson(bad)?.status === 'error' && parseJson(bad)?.exitCode === 1, 'an only that names no step: status error, exitCode 1')
}

// ── 5. exitCode is dna check's exit code ─────────────────────────────────────────────
console.log('\n5. exitCode is the code the human dna check exits with')
{
  // a ds-lint config that is not JSON: `dna check` stops on it only at the lint step
  const badConfig = manifestProject()
  w(badConfig, 'ds-lint.config.json', '{ bad')
  const projects = { css: cssProject(), cssNoIdentity: cssProject({ start: false }), manifest: manifestProject(), manifestNoIdentity: manifestProject({ start: false }), badConfig }
  const variants = [['--audit'], ['--audit', '--only=lint'], ['--audit', '--only=cn'], ['--audit', '--only=manifest'], ['--audit', '--only=render'], ['--audit', '--only=cn,render'], ['--audit', '--only=render,manifest'], [], ['--audit', '--config=missing.json'],
    ['--audit', '--only=render', '--config=missing.json'], ['--audit', '--only=manifest', '--config=missing.json'], ['--audit', '--only=render,manifest', '--config=missing.json']]
  for (const [name, r] of Object.entries(projects)) {
    for (const v of variants) {
      const human = dna(r, 'check', ...v)
      const json = dna(r, 'check', ...v, '--json')
      const d = parseJson(json.stdout)
      expect(d !== null && d.exitCode === human.status && json.status === human.status, `${name} ${v.join(' ') || '(diff mode)'}: --json ${json.status} / exitCode ${d?.exitCode} = human ${human.status}`)
    }
  }
  // a ds-lint config cn and render cannot read fails the run, and cn says why
  for (const only of ['cn', 'render', 'cn,render', 'cn,manifest']) {
    const res = dna(badConfig, 'check', '--audit', `--only=${only}`, '--json')
    const bd = parseJson(res.stdout)
    expect(bd?.status === 'fail' && bd.exitCode === 1 && res.status === 1, `badConfig --only=${only}: status fail, exit 1 (got ${bd?.status}, ${bd?.exitCode}, ${res.status})`)
  }
  {
    const bd = parseJson(dna(badConfig, 'check', '--audit', '--only=cn', '--json').stdout)
    expect(/^ds-lint\.config\.json is not valid JSON \(.*\) — nothing was checked$/.test(bd?.steps?.cn?.message ?? ''), `badConfig --only=cn: steps.cn.message carries the config error (got ${JSON.stringify(bd?.steps?.cn)})`)
  }
  // the reason a step gives is never lost: cn with no identity says so
  const d = parseJson(dna(projects.cssNoIdentity, 'check', '--audit', '--only=cn', '--json').stdout)
  const cn = d?.stepResults?.find((s) => s.id === 'cn')
  expect(d?.steps?.cn?.status === 'no-op' && d.steps.cn.reason === 'no-identity' && cn?.status === 'no-op' && cn.reason === 'no-identity',
    `--only=cn, no identity: cn is no-op with reason no-identity (got ${JSON.stringify(d?.steps?.cn)} / ${JSON.stringify(cn)})`)
}

// ── 6. render and manifest findings from result objects ──────────────────────────────
console.log('\n6. every manifest error is a finding; a stderr-only render failure reaches the document')
{
  const d = parseJson(dna(manifestProject(), 'check', '--audit', '--only=manifest', '--json').stdout)
  const rules = (d?.findings ?? []).map((f) => f.rule)
  expect(JSON.stringify(rules) === JSON.stringify(['manifest-page-not-found', 'manifest-section-missing', 'manifest-section-order', 'manifest-extra-section', 'manifest-no-screen', 'manifest-extra-section', 'manifest-extra-section']), `the manifest findings, in manifest path order (got ${rules})`)
  expect(d?.summary?.errors === 3 && d?.summary?.warnings === 4, `summary matches the printed "3 error(s), 4 warning(s)" (got ${JSON.stringify(d?.summary)})`)
  const m = d?.stepResults?.find((s) => s.id === 'manifest')
  expect(m?.status === 'fail' && m.examined === 3 && m.skipped.length === 1 && m.skipped[0].file === 'manifests/broken.json' && m.skipped[0].reason === 'invalid-json', `manifest: 3 read, the broken one skipped by name (got ${JSON.stringify(m)})`)
  {
    // `skipped` is sorted by file: a page that does not parse (met while checking `b`), then
    // two manifests that are not JSON (met first, in path order)
    const p = manifestProject()
    w(p, 'manifests/zz.json', '[')
    w(p, 'manifests/b.json', JSON.stringify({ screen: 'b', figma: 'x', page: 'pages/Broken.tsx', sections: ['Hero'] }))
    w(p, 'pages/Broken.tsx', 'export function B() { return <main>\n')
    const s = parseJson(dna(p, 'check', '--audit', '--only=manifest', '--json').stdout)?.stepResults?.find((x) => x.id === 'manifest')
    const files = (s?.skipped ?? []).map((x) => x.file)
    expect(JSON.stringify(files) === JSON.stringify(['manifests/broken.json', 'manifests/zz.json', 'pages/Broken.tsx']) && s.skipped[2].reason === 'parse-error', `manifest skipped, sorted by file (got ${JSON.stringify(s?.skipped)})`)
  }
  const r = cssProject()
  w(r, 'check-rendered.config.json', '{ "routes": ')
  const rd = parseJson(dna(r, 'check', '--audit', '--only=render', '--json').stdout)
  const f = rd?.findings?.[0]
  expect(rd?.exitCode === 1 && f?.rule === 'rendered-step-failed' && /check-rendered\.config\.json is not valid JSON/.test(f.value) && f.kind === 'step' && rd?.steps?.render?.reason === 'config-invalid',
    `the render config failure (printed on stderr) is a finding (got ${JSON.stringify(rd?.findings)})`)
}

// ── 7. the human output without --json is unchanged ──────────────────────────────────
console.log('\n7. the human output, pinned')
{
  const h = dna(cssProject(), 'check', '--audit')
  const want = `
✗ ds-lint — 4 error(s), 0 warning(s) — audit (whole repo) — examined 1 · skipped 0
  ERROR  color-family-allowlist styles/app.css:6  color: #FF5533 (or dna allow color '#ff5533' --as "<name>" --why "<reason>")
  ERROR  off-grid-spacing     styles/app.css:6  padding: 18px → not a multiple of 4; to keep it: dna allow spacing 18 --why "…"
  ERROR  arbitrary-values     styles/app.css:6  border-radius: 7px (or dna allow radius 7 --as "<name>" --why "<reason>")
  ERROR  arbitrary-values     styles/app.css:6  font-size: 15px (nearest type step: 16px (step-16); or dna allow type 15 --why "<reason>")

  logs → .dna/log.jsonl · decisions → .dna/decisions.jsonl   ·   ignore: // ds-lint-ignore-line <rule> — <reason>   ·   block: // ds-lint-ignore-start <rule> — <reason> … // ds-lint-ignore-end
check:cn — nothing to check (no cn.module configured in lint config)
check:rendered — nothing to check (no check-rendered config)
check:manifest — nothing to check (no manifest config)
  ℹ 3 identity values are unreviewed (type 3) — run \`dna doctor\` to see them
`
  expect(h.status === 1 && h.stdout === want && h.stderr === '', `CSS fixture: stdout byte-identical to the pinned text (got ${JSON.stringify(h.stdout)})`)
  const m = dna(manifestProject(), 'check', '--audit', '--only=manifest')
  const wantM = `✗ manifests/broken.json is not valid JSON (line 1, column 3: Expected property name or '}') — this screen was not checked; fix the file or re-run gen-manifest
✗ gone: page not found (app/Gone.tsx)
✗ home: frame [Hero · Features · Footer] vs page [Footer · Hero · Extra]
    ERROR  section 'Features' is MISSING from the page
    ERROR  section 'Footer' is out of order
    warn   page has extra section 'Extra' (not in the frame manifest)
⚠ manifests/noname.json: "screen" is missing — checked anyway; re-run gen-manifest to write it
⚠ manifests/noname.json (no screen name): frame [Hero] vs page [Footer · Hero · Extra]
    warn   page has extra section 'Footer' (not in the frame manifest)
    warn   page has extra section 'Extra' (not in the frame manifest)

✗ check:manifest — 3 screen(s) checked, 1 manifest(s) not read: 3 error(s), 4 warning(s) — structural (presence + order); density/hierarchy stay with the visual audit.
`
  // the JSON parse message is Node's own: compare the lines around it
  const strip = (s) => s.replace(/is not valid JSON \([^)]*\)/, 'is not valid JSON (…)')
  expect(m.status === 1 && strip(m.stdout) === strip(wantM), `manifest fixture: stdout byte-identical to the pinned text (got ${JSON.stringify(m.stdout)})`)
}

// ── 8. writeJsonDocument = JSON.stringify(doc, null, 2) + '\n' ────────────────────────
console.log('\n8. writeJsonDocument writes JSON.stringify\'s bytes, in chunks')
{
  const big = Array.from({ length: 3000 }, (_, i) => ({ rule: 'r', file: `f${i}.css`, line: i, value: 'x'.repeat(40), nested: { list: [1, [], {}, null], s: 'a\nb"c' } }))
  const docs = [{}, { a: [] }, { a: [1, undefined, null], b: undefined, c: { d: [] } }, { schema: 1, findings: big, stepResults: [{ id: 'lint', skipped: [], unread: [] }] }, { s: 'line\nbreak   "q"' }]
  for (const [i, d] of docs.entries()) {
    const chunks = []
    writeJsonDocument(d, (t) => chunks.push(t))
    expect(chunks.join('') === JSON.stringify(d, null, 2) + '\n', `document ${i}: the same bytes`)
    if (i === 3) expect(chunks.length > 1 && chunks.every((c) => c.length < 200 * 1024), `a large document is written in several chunks (got ${chunks.length})`)
  }
}

// ── 9. --json with --fix ─────────────────────────────────────────────────────────────
console.log('\n9. --json --fix is refused')
{
  const r = cssProject()
  const before = fs.readFileSync(path.join(r, 'styles/app.css'), 'utf8')
  const res = dna(r, 'check', '--audit', '--json', '--fix', '--yes')
  expect(res.status === 1 && res.stdout === '' && /--json reports what dna check finds, and --fix changes files — nothing was run/.test(res.stderr), `exit 1, named, nothing on stdout (got ${res.status}, ${JSON.stringify(res.stderr)})`)
  expect(fs.readFileSync(path.join(r, 'styles/app.css'), 'utf8') === before, 'no file was changed')
}

for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true })
// ── #694 review: the learned engine (the default) — the same document ────────────────────────
{
  const r = tmp('learned')
  w(r, 'styles/app.css', `:root { --font-size-sm: 12px; --font-size-body: 16px; --font-size-lg: 24px; }\n${CSS}`) // a declared type scale: 15px is a near miss of 16px
  spawnSync(process.execPath, [BIN, 'start', '--yes'], { cwd: r, encoding: 'utf8' })
  fs.appendFileSync(path.join(r, 'styles/app.css'), DRIFT)
  const run = spawnSync(process.execPath, [BIN, 'check', '--audit', '--json'], { cwd: r, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } })
  const d = parseJson(run.stdout)
  expect(d !== null && run.stdout.trim().startsWith('{') && !/ds-lint/.test(run.stdout) && /ds-lint/.test(run.stderr), '[learned] stdout holds the JSON document alone; the human lines are on stderr')
  const errs = (d?.findings ?? []).filter((f) => f.severity === 'error')
  expect(d?.exitCode === 1 && run.status === 1 && errs.length >= 1, `[learned] an error finding: exitCode 1, and the process exits 1 (got ${d?.exitCode} / ${run.status}, ${errs.length} error(s))`)
  expect((d?.findings ?? []).length > 0 && d.findings.every((f) => ['rule', 'severity', 'file', 'line', 'kind', 'value', 'message'].every((k) => k in f)) && d.findings.every((f) => ['off-system-near-miss', 'unusual-value', 'raw-value', 'prefer-token-class'].includes(f.rule)), '[learned] each finding has rule, severity, file, line, kind, value and message, and a learned rule', JSON.stringify(d?.findings?.[0]))
  expect(d?.stepResults?.[0]?.id === 'lint' && d.stepResults[0].status === 'fail', `[learned] the lint step is "fail" (got ${JSON.stringify(d?.stepResults?.[0])})`)
}

console.log(failures ? `\n${failures} failure(s)` : '\nall check-json checks passed')
process.exit(failures ? 1 : 0)
