#!/usr/bin/env node
/**
 * Issue #229, bugs 1 and 2 — observed-colour auto-names must never collide with another
 * palette key, a duplicated key in identity.yaml is detected and reported (first
 * occurrence wins), and an observed value the palette already holds (declared or adopted)
 * is not re-listed as "declared nowhere" — and is counted, never silently skipped.
 *
 * Covers, in order:
 *   1. naming — an observed colour whose hue name equals a declared key gets a suffix
 *      (`green-2`); the written file has no duplicate key in any block; the declared
 *      values resolve to the declared names (library, CLI and MCP `dna_resolve`).
 *   2. parser — a hand-written duplicate is exposed as `duplicateKeys`, first wins.
 *   3. reporting — `dna check` (runLint output + result, CLI, MCP payload) and `dna doctor`
 *      (runDoctor, formatDoctor, `--json`, MCP) name each duplicate by key, line, value.
 *   4. `dna start --force` over a file with duplicates — no fabricated `~ value` line for
 *      the unchanged declared entry, and the repaired duplicates are named.
 *   5. bug 2 — an observed value equal (normalized) to an adopted or a declared entry is
 *      not re-listed; the summary line and `structured.observedCovered` count it.
 *   6. a routed (`--font-size-*`) type step written by one `dna start` is not written
 *      twice by the next `--force` (the same duplicate-key shape, found while fixing #229).
 *   7. a project with none of the above prints no new summary text and no new fields.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runStart, computeIdentity, runLint, runDoctor, formatDoctor, runResolve, parseIdentityText } from '../core/index.mjs'
import { resolveToolGroup } from '../mcp/tools/resolve-tools.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { doctorToolGroup } from '../mcp/tools/doctor-tools.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '..', 'bin', 'dna.mjs')

async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
function fakeServer() {
  const tools = {}
  return { tools, tool: (name, _description, _schema, handler) => { tools[name] = handler } }
}
const parse = (result) => JSON.parse(result.content[0].text)
const cli = (cwd, ...args) => {
  try { return execFileSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
  catch (e) { return String(e.stdout ?? '') }
}

console.log('\nidentity duplicate keys (issue #229) — observed names never collide; duplicates are reported, first occurrence wins; covered values are counted, not re-listed')

function mktmp(name) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-dupkeys-${name}-`))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({
    includePaths: ['components', 'styles'],
    tokenSources: ['styles/**/*.css'],
  }))
  return tmp
}
const read = (tmp) => fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
const paletteLines = (text) => {
  const lines = text.split('\n')
  const i = lines.indexOf('palette:')
  const out = []
  for (let j = i + 1; j < lines.length && /^ {2}\S/.test(lines[j]); j++) out.push(lines[j])
  return out
}

// The issue's own reproduction: `#28a745` and `#d2322d` name to `green` / `red` by hue,
// the same keys the declared tokens hold.
const DECLARED = ':root { --green: #1d9e75; --red: #e24b4a; }\n'
const USAGE = '.ok { color: #28a745; }\n.bad { color: #d2322d; }\n'

// ── 1. naming ────────────────────────────────────────────────────────────────────────
{
  const tmp = mktmp('naming')
  fs.writeFileSync(path.join(tmp, 'styles/global.css'), DECLARED)
  fs.writeFileSync(path.join(tmp, 'components/c.css'), USAGE)
  const { ret: started } = await capture(() => runStart({ root: tmp }))
  expect(started.status === 'pass', `[naming] dna start writes the identity (got ${started.status}${started.message ? `: ${started.message}` : ''})`)
  const text = fs.existsSync(path.join(tmp, '.dna/identity.yaml')) ? read(tmp) : ''
  const parsed = parseIdentityText(text)
  const pal = paletteLines(text)
  expect(pal.filter((l) => /^ {2}green:/.test(l)).length === 1 && pal.filter((l) => /^ {2}red:/.test(l)).length === 1,
    `[naming] exactly one "green:" and one "red:" key in palette (got ${JSON.stringify(pal)})`)
  expect(/^ {2}green-2: \{ value: "#28a745"/m.test(text), '[naming] the observed #28a745 whose hue name is the declared key "green" is written as "green-2"')
  expect(/^ {2}red-2: \{ value: "#d2322d"/m.test(text), '[naming] the observed #d2322d is written as "red-2"')
  expect(parsed.duplicateKeys.length === 0, `[naming] the written file has no duplicate key in any block (got ${JSON.stringify(parsed.duplicateKeys)})`)
  expect(parsed.palette.green?.value === '#1d9e75' && parsed.palette.red?.value === '#e24b4a', '[naming] the declared keys carry the declared values')

  const g = await runResolve({ root: tmp, value: '#1d9e75' })
  expect(g.status === 'resolved' && g.matches.some((m) => m.token === 'green'), `[naming] dna resolve '#1d9e75' → green (got ${JSON.stringify(g.matches)})`)
  const r = await runResolve({ root: tmp, value: '#e24b4a' })
  expect(r.status === 'resolved' && r.matches.some((m) => m.token === 'red'), `[naming] dna resolve '#e24b4a' → red, not "not in your identity" (got ${r.status})`)
  const cliOut = cli(tmp, 'resolve', '#1d9e75')
  expect(/resolves to/.test(cliOut) && /\bgreen\b/.test(cliOut) && !/green-2/.test(cliOut), `[naming] CLI \`dna resolve '#1d9e75'\` prints green (got ${JSON.stringify(cliOut)})`)
  const server = fakeServer()
  resolveToolGroup.register(server, async () => ({ root: tmp }))
  const mg = parse(await server.tools.dna_resolve({ value: '#1d9e75', cwd: tmp }))
  const mr = parse(await server.tools.dna_resolve({ value: '#e24b4a', cwd: tmp }))
  expect(mg.status === 'resolved' && mg.matches.some((m) => m.token === 'green'), '[naming] MCP dna_resolve #1d9e75 → green')
  expect(mr.status === 'resolved' && mr.matches.some((m) => m.token === 'red'), '[naming] MCP dna_resolve #e24b4a → red')

  // an observed name that equals an ADOPTED key is suffixed too — it used to be dropped
  // outright by a name-collision filter, with nothing said.
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), text.replace(/^palette:\n/m, 'palette:\n  violet: { value: "#5500aa", from: "dna allow", at: 2026-01-01, reason: "brand accent" }\n'))
  fs.appendFileSync(path.join(tmp, 'components/c.css'), '.v { color: #7b61ff; }\n')
  const draft = await computeIdentity({ root: tmp, force: true })
  const names = draft.structured.palette.map((p) => p.name)
  expect(draft.structured.palette.some((p) => p.value === '#7b61ff' && !p.adopted && p.name !== 'violet'),
    `[naming] an observed colour whose hue name equals an adopted key is listed under a free name, not dropped (got ${JSON.stringify(draft.structured.palette.map((p) => [p.name, p.value]))})`)
  expect(new Set(names).size === names.length, `[naming] no palette name appears twice in the draft (got ${JSON.stringify(names)})`)
  expect(parseIdentityText(draft.identityContent).duplicateKeys.length === 0, '[naming] the draft with an adopted key has no duplicate key')
}

// ── 2 + 3. a hand-written duplicate: parsed first-wins, reported by check and doctor ──
const BROKEN = [
  'palette:',
  '  green: { value: "#1d9e75", from: code, at: 2026-01-01 }   # declared',
  '  red: { value: "#e24b4a", from: code, at: 2026-01-01 }   # declared',
  '  green: { value: "#28a745", from: code, at: 2026-01-01 }   # seen 1× in usage, declared nowhere — REVIEW: token or delete',
  '  red: { value: "#d2322d", from: code, at: 2026-01-01 }   # seen 1× in usage, declared nowhere — REVIEW: token or delete',
  'scales:',
  '  type:',
  '    body: { value: "16", from: code, at: 2026-01-01 }',
  '  spacing: { value: "4", from: code, at: 2026-01-01 }',
  'families:',
  '  allowed: []',
  '',
].join('\n')
{
  const parsed = parseIdentityText(BROKEN)
  expect(parsed.palette.green?.value === '#1d9e75' && parsed.palette.red?.value === '#e24b4a', `[parser] FIRST occurrence wins (got green=${parsed.palette.green?.value}, red=${parsed.palette.red?.value})`)
  const g = parsed.duplicateKeys.find((d) => d.rule === 'palette.green')
  expect(parsed.duplicateKeys.length === 2, `[parser] both duplicated keys are exposed (got ${parsed.duplicateKeys.length})`)
  expect(g && g.block === 'palette' && g.key === 'green' && g.used.line === 2 && g.used.value === '#1d9e75', `[parser] used = line 2 "#1d9e75" (got ${JSON.stringify(g?.used)})`)
  expect(g && g.occurrences.map((o) => `${o.line}:${o.value}`).join(',') === '2:#1d9e75,4:#28a745', `[parser] occurrences list every line and value (got ${JSON.stringify(g?.occurrences)})`)
  expect(parsed.entriesByRule['palette.green']?.value === '#1d9e75', '[parser] entriesByRule agrees with palette (first wins on every map)')
  const typeDup = parseIdentityText(BROKEN.replace('    body: { value: "16", from: code, at: 2026-01-01 }', '    body: { value: "16", from: code, at: 2026-01-01 }\n    body: { value: "18", from: code, at: 2026-01-01 }'))
  expect(typeDup.type.body === 16 && typeDup.duplicateKeys.some((d) => d.rule === 'scales.type.body'), '[parser] a duplicate in another block (scales.type) is detected the same way, first wins')

  const tmp = mktmp('broken')
  fs.writeFileSync(path.join(tmp, 'styles/global.css'), DECLARED)
  fs.writeFileSync(path.join(tmp, 'components/c.css'), USAGE)
  fs.mkdirSync(path.join(tmp, '.dna'), { recursive: true })
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), BROKEN)

  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/duplicate identity key palette\.green/.test(out) && /lines 2, 4/.test(out) && /"#1d9e75" \(line 2\)/.test(out) && /"#28a745" \(line 4\)/.test(out),
    `[check] runLint prints the duplicated key with its lines and values (got ${JSON.stringify(out.split('\n').filter((l) => /duplicate/.test(l)))})`)
  expect(/using "#1d9e75" from line 2 \(first occurrence wins\)/.test(out), '[check] and says which value is in effect')
  expect(Array.isArray(ret.identityDuplicateKeys) && ret.identityDuplicateKeys.length === 2, `[check] result.identityDuplicateKeys carries both (got ${JSON.stringify(ret.identityDuplicateKeys)})`)
  const cliCheck = cli(tmp, 'check', '--audit')
  expect(/duplicate identity key palette\.red/.test(cliCheck), '[check] the CLI `dna check --audit` prints it')
  const cs = fakeServer()
  checkToolGroup.register(cs, async () => ({ root: tmp }))
  const payload = parse(await cs.tools.dna_check({ audit: true, cwd: tmp }))
  expect(Array.isArray(payload.identityDuplicateKeys) && payload.identityDuplicateKeys.some((d) => d.rule === 'palette.green' && d.occurrences.length === 2),
    `[check] the MCP dna_check payload forwards identityDuplicateKeys (got ${JSON.stringify(payload.identityDuplicateKeys)})`)

  const doc = await runDoctor({ root: tmp })
  const idc = doc.checks.find((c) => c.id === 'identity')
  expect(idc.status === 'warn', `[doctor] the identity line is warn, never ok, while keys are duplicated (got ${idc.status})`)
  expect(/palette\.green/.test(idc.detail) && /lines 2, 4/.test(idc.detail) && /"#28a745"/.test(idc.detail), '[doctor] detail names key, lines and values')
  expect(Array.isArray(idc.duplicateKeys) && idc.duplicateKeys.length === 2, '[doctor] the check carries duplicateKeys as structured data')
  expect(/duplicated key/.test(formatDoctor(doc)), '[doctor] formatDoctor (the CLI text) shows it')
  let json = null
  try { json = JSON.parse(cli(tmp, 'doctor', '--json')) } catch { /* reported below */ }
  expect(json?.checks?.find((c) => c.id === 'identity')?.duplicateKeys?.length === 2, '[doctor] `dna doctor --json` carries duplicateKeys')
  const ds = fakeServer()
  doctorToolGroup.register(ds, async () => ({ root: tmp }))
  const dp = parse(await ds.tools.dna_doctor({ cwd: tmp }))
  expect(dp.checks.find((c) => c.id === 'identity')?.duplicateKeys?.some((d) => d.rule === 'palette.red'), '[doctor] MCP dna_doctor carries duplicateKeys')

  // ── 4. --force over the broken file ──
  const { out: forced } = await capture(() => runStart({ root: tmp, force: true }))
  expect(!/~ green: value/.test(forced) && !/~ red: value/.test(forced), `[force] no fabricated "~ green: value …" line for the unchanged declared entry (got ${JSON.stringify(forced.split('\n').filter((l) => /~ (green|red)/.test(l)))})`)
  expect(/palette\.green: duplicate key repaired/.test(forced) && /palette\.red: duplicate key repaired/.test(forced), '[force] names each duplicate it repaired')
  expect(/line 4 "#28a745"/.test(forced), '[force] the repaired line is named with its line and value')
  expect(/\+ green-2: #28a745/.test(forced) && /\+ red-2: #d2322d/.test(forced), '[force] the observed values that held the duplicate keys are listed under free names')
  expect(/#28a745 is held by green-2/.test(forced) && /#d2322d is held by red-2/.test(forced), '[force] the repair line names the key that now holds each dropped value (observed, re-listed under a free name)')
  const after = parseIdentityText(read(tmp))
  expect(after.duplicateKeys.length === 0 && after.palette.green.value === '#1d9e75', '[force] the rewritten file has no duplicate key and the declared value keeps its name')
  const { out: again } = await capture(() => runStart({ root: tmp, force: true }))
  expect(/identity unchanged/.test(again) && !/duplicate key repaired/.test(again), '[force] a second --force reports nothing to repair')
}

// ── 4b. --force repair: a dropped value covered by an ADOPTED entry, and one held by no key ──
// The repair line must name where each dropped value lives in the REWRITTEN file — never
// claim "listed under its own name above" without looking (round 2 review: on a real
// consumer the dropped values were held by adopted entries, not re-listed).
{
  const tmp = mktmp('repair-held')
  fs.writeFileSync(path.join(tmp, 'styles/global.css'), DECLARED)
  fs.writeFileSync(path.join(tmp, 'components/c.css'), '.ok { color: #28a745; }\n')
  fs.mkdirSync(path.join(tmp, '.dna'), { recursive: true })
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), [
    'palette:',
    '  green: { value: "#1d9e75", from: code, at: 2026-01-01 }   # declared',
    '  red: { value: "#e24b4a", from: code, at: 2026-01-01 }   # declared',
    '  green: { value: "#28a745", from: code, at: 2026-01-01 }',
    '  red: { value: "#abcdef", from: code, at: 2026-01-01 }',
    '  brand-green-600: { value: "#28A745", from: "dna allow", at: 2026-01-01, reason: "brand" }',
    '',
  ].join('\n'))
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  expect(/palette\.green: duplicate key repaired/.test(out) && /#28a745 is held by brand-green-600/.test(out),
    `[force-held] a dropped value covered by an adopted entry names that entry (got ${JSON.stringify(out.split('\n').filter((l) => /repaired/.test(l)))})`)
  expect(!/listed under its own name/.test(out), '[force-held] the old unverified claim is gone')
  expect(/palette\.red: duplicate key repaired/.test(out) && /#abcdef is not in the rewritten file \(re-add it by hand if you want it\)/.test(out),
    '[force-held] a dropped value no key holds is said to be absent from the rewritten file')
}

// ── 5. bug 2: adopted / declared values are not re-listed as observed ────────────────
{
  const tmp = mktmp('covered')
  // `--brand` is declared as hsl(); its literal use is the hex it normalizes to — the
  // raw-hex "declared values" set could never see that, normColor (the comparison the rest
  // of start uses) can.
  fs.writeFileSync(path.join(tmp, 'styles/global.css'), ':root { --brand: hsl(0, 100%, 50%); }\n')
  fs.writeFileSync(path.join(tmp, 'components/c.css'), '.a { color: #7b61ff; }\n.b { color: #7B61FF; }\n.c { color: #FF0000; }\n.d { color: #123456; }\n')
  fs.mkdirSync(path.join(tmp, '.dna'), { recursive: true })
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), [
    'palette:',
    '  figma-component: { value: "#7b61ff", from: "dna allow", at: 2026-01-01, reason: "figma" }',
    '',
  ].join('\n'))
  const draft = await computeIdentity({ root: tmp, force: true })
  const observed = draft.structured.palette.filter((p) => !p.declared && !p.adopted)
  expect(!observed.some((p) => p.value === '#7b61ff'), `[covered] an observed value equal to an adopted entry (any case) is not re-listed as observed (got ${JSON.stringify(observed)})`)
  expect(!observed.some((p) => p.value === '#ff0000'), `[covered] an observed value equal to a declared hsl() value after normalization is not re-listed (got ${JSON.stringify(observed)})`)
  expect(observed.some((p) => p.value === '#123456'), '[covered] an uncovered observed value is still listed')
  expect(draft.structured.palette.find((p) => p.adopted && p.name === 'figma-component')?.stillObserved === true, '[covered] the adopted entry is still reported as observed in source')
  expect(/2 observed value\(s\) already covered by palette entries — 1 declared, 1 adopted — not re-listed/.test(draft.summaryLine), `[covered] the summary line counts them (got ${JSON.stringify(draft.summaryLine)})`)
  const oc = draft.structured.observedCovered ?? []
  expect(oc.some((c) => c.value === '#7b61ff' && c.coveredBy === 'adopted' && c.name === 'figma-component') && oc.some((c) => c.value === '#ff0000' && c.coveredBy === 'declared' && c.name === 'brand'),
    `[covered] structured.observedCovered names each covered value and the entry that covers it (got ${JSON.stringify(oc)})`)
  const ss = fakeServer()
  startToolGroup.register(ss, async () => ({ root: tmp }))
  const preview = parse(await ss.tools.dna_start_preview({ force: true, cwd: tmp }))
  expect(Array.isArray(preview.observedCovered) && preview.observedCovered.length === 2 && /already covered/.test(preview.summary), '[covered] the MCP dna_start_preview payload carries the count')
}

// ── 6. a routed type step is not written twice by --force ─────────────────────────────
{
  const tmp = mktmp('routed-type')
  fs.writeFileSync(path.join(tmp, 'styles/global.css'), ':root { --font-size-body: 16px; --ink: #111111; }\n.a { font-size: var(--font-size-body); color: var(--ink); }\n')
  await capture(() => runStart({ root: tmp }))
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  const text = read(tmp)
  expect((text.match(/^ {4}font-size-body:/gm) || []).length === 1, `[routed-type] the routed type step is written once after --force (got ${(text.match(/^ {4}font-size-body:/gm) || []).length})`)
  expect(parseIdentityText(text).duplicateKeys.length === 0, '[routed-type] no duplicate key in any block')
  expect(/identity unchanged/.test(out), `[routed-type] the re-extraction reproduces the file (got ${JSON.stringify(out.split('\n').slice(0, 4))})`)
}

// ── 7. control: nothing collides, nothing is covered → no new text, no new fields ─────
{
  const tmp = mktmp('control')
  fs.writeFileSync(path.join(tmp, 'styles/global.css'), ':root { --ink: #14141a; }\n.page { color: var(--ink); }\n.x { color: #123456; }\n')
  const { out } = await capture(() => runStart({ root: tmp }))
  expect(!/already covered/.test(out), '[control] no covered values → the summary line carries no new segment')
  const draft = await computeIdentity({ root: tmp, force: true })
  expect(!('observedCovered' in draft.structured), '[control] structured.observedCovered is absent, not empty')
  const { out: lint, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/duplicate identity key/.test(lint) && !('identityDuplicateKeys' in ret), '[control] dna check says nothing about duplicates and carries no new field')
  const doc = await runDoctor({ root: tmp })
  expect(!('duplicateKeys' in doc.checks.find((c) => c.id === 'identity')), '[control] dna doctor carries no duplicateKeys field')
}

console.log(failures === 0 ? '\n✓ identity duplicate keys: all checks passed\n' : `\n✗ identity duplicate keys — ${failures} failure(s).\n`)
process.exit(failures === 0 ? 0 : 1)
