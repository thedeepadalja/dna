#!/usr/bin/env node
/**
 * Issue #673 — a Tailwind 4 `@theme` that declares type sizes, radius steps or colours keeps the
 * values the stylesheets use OBSERVED in the identity, next to the declared ones (#663 regression).
 *
 * Root cause: `dna start` reads the sizes a project's CSS uses (`step-<px>`) only while the type
 * scale is otherwise empty — a theme config's `theme.fontSize` stands in for them. #663 made a
 * `@theme` `--text-*` a declared type token, so on a Tailwind 4 project the scale was no longer
 * empty and the usage scan stopped: every observed step vanished from the identity, and each CSS
 * `font-size` it covered became a new `arbitrary-values` error. Before #663 those `@theme` sizes
 * were not type tokens and the scan ran. Now a scale made only of `@theme` steps still runs it; a
 * size a declared step holds is counted as covered (`typeObservedCovered`, `declared`).
 *
 * Covers:
 *   1. type: `@theme --text-*` declared steps + undeclared CSS sizes used many times → the sizes
 *      stay `step-<px>` entries with their counts, a size a declared step holds is counted as
 *      covered, and `dna check --audit` has no error on them; `--force` gives the same file;
 *   2. type: an `@theme` step named like a scan step (`--text-step-12`) holding another size —
 *      the observed size takes the next free name, never a duplicate key;
 *   3. radius: `@theme --radius-*` + undeclared `border-radius` values → observed `radius-<px>`
 *      steps stay, no error;
 *   4. colour: `@theme --color-*` + undeclared CSS colours → observed palette entries stay, no error.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, got) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${got !== undefined ? ` (got ${typeof got === 'string' ? got : JSON.stringify(got)})` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ntheme-observed-steps (issue #673) — an @theme keeps the observed sizes, radii and colours in the identity')

const dirs = []
function project(name, files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-673-${name}-`)))
  dirs.push(root)
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'x', devDependencies: { tailwindcss: '4.1.0' } }))
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['web'], tokenSources: ['web/global.css'] }))
  return root
}
const dna = (root, ...args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } })
  return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout }
}
const identity = (root) => fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8')
const block = (text, head) => { const i = text.indexOf(`\n${head}`); if (i === -1) return ''; const rest = text.slice(i + 1); const end = rest.slice(1).search(/\n\S/); return end === -1 ? rest : rest.slice(0, end + 1) }
const subBlock = (text, head) => { const i = text.indexOf(`\n${head}`); if (i === -1) return ''; const rest = text.slice(i + 1); const end = rest.slice(1).search(/\n {0,2}\S/); return end === -1 ? rest : rest.slice(0, end + 1) }
const errorsIn = (root, file) => {
  const r = dna(root, 'check', '--only=lint', '--audit', '--json')
  let f
  try { f = JSON.parse(r.stdout).findings ?? [] } catch { return [{ unparsed: r.out.slice(0, 400) }] }
  return f.filter((x) => x.file === file && x.severity === 'error').map((x) => `${x.rule}:${x.line}:${x.value}`)
}
const THEME = '@import "tailwindcss";\n@theme {\n  --text-sm: 14px;\n  --text-lg: 18px;\n  --radius-lg: 8px;\n  --color-brand: #4f6ef7;\n}\n'
const rules = (prop, values) => values.map((v, i) => `.r${i} { ${prop}: ${v}; }`).join('\n') + '\n'

// ── 1. type ──────────────────────────────────────────────────────────────────────────────────
{
  const sizes = ['11px', '11px', '11px', '13px', '13px', '13px', '13px', '13px', '15px', '12px', '12px', '14px', '14px', '18px']
  const root = project('type', {
    'web/global.css': THEME,
    'web/repl.css': rules('font-size', sizes),
    'web/A.tsx': 'export const A = () => <div className="text-sm">a</div>\n',
  })
  const s = dna(root, 'start', '--yes')
  const type = subBlock(identity(root), '  type:')
  expect(/\n {4}sm: \{ value: "14"/.test(type) && /\n {4}lg: \{ value: "18"/.test(type), '[type] the @theme --text-sm / --text-lg are declared steps', type)
  expect(/\n {4}step-11: \{ value: "11".*# seen 3×/.test(type) && /\n {4}step-12: \{ value: "12".*# seen 2×/.test(type) && /\n {4}step-13: \{ value: "13".*# seen 5×/.test(type) && /\n {4}step-15: \{ value: "15".*# seen once — REVIEW/.test(type), '[type] the undeclared CSS sizes stay observed steps, with their counts', type)
  expect(!/step-14|step-18/.test(type), '[type] a size a declared step holds is not re-listed', type)
  expect(/type scale: 6 step\(s\) \(2 observed value\(s\) already covered by type entries — 2 declared — not re-listed\)/.test(s.out), '[type] the summary line counts the covered sizes as declared', (s.out.match(/type scale:[^·]*/) ?? [s.out.slice(0, 300)])[0])
  const errs = errorsIn(root, 'web/repl.css')
  expect(errs.length === 0, '[type] dna check --audit: no error on the observed sizes', errs)
  const before = identity(root)
  dna(root, 'start', '--force', '--yes')
  expect(identity(root) === before, '[type] dna start --force writes the same identity (no duplicate, nothing dropped)', subBlock(identity(root), '  type:'))
  // (the draft dna_start_preview returns: the covered sizes are listed in structured.typeObservedCovered)
  const pre = spawnSync(process.execPath, ['--input-type=module', '-e', `const { computeIdentity } = await import(${JSON.stringify(new URL('../core/index.mjs', import.meta.url).href)}); const log = console.log; console.log = () => {}; const d = await computeIdentity({ root: process.cwd(), force: true }); log(JSON.stringify(d.structured?.typeObservedCovered ?? null))`], { cwd: root, encoding: 'utf8' })
  let covered = null
  try { covered = JSON.parse(pre.stdout.trim().split('\n').at(-1)) } catch { /* named below */ }
  expect(JSON.stringify(covered) === JSON.stringify([{ value: 14, coveredBy: 'declared', name: 'sm' }, { value: 18, coveredBy: 'declared', name: 'lg' }]), '[type] typeObservedCovered lists each covered size with the declared step', covered ?? `${pre.stdout}${pre.stderr}`.slice(0, 300))
}

// ── 2. an @theme step named like a scan step ─────────────────────────────────────────────────
{
  const root = project('type-name', {
    'web/global.css': '@import "tailwindcss";\n@theme {\n  --text-step-12: 13px;\n}\n',
    'web/repl.css': rules('font-size', ['12px', '12px', '13px']),
    'web/A.tsx': 'export const A = () => <div>a</div>\n',
  })
  dna(root, 'start', '--yes')
  const type = subBlock(identity(root), '  type:')
  expect(/\n {4}step-12: \{ value: "13"/.test(type) && /\n {4}step-12-2: \{ value: "12".*# seen 2×/.test(type) && (type.match(/\n {4}step-12:/g) ?? []).length === 1, '[type-name] the observed 12px takes the next free name beside the declared step-12', type)
  expect(errorsIn(root, 'web/repl.css').length === 0, '[type-name] no error on the observed size', errorsIn(root, 'web/repl.css'))
}

// ── 3. radius ────────────────────────────────────────────────────────────────────────────────
{
  const root = project('radius', {
    'web/global.css': THEME,
    'web/repl.css': rules('border-radius', ['7px', '7px', '7px', '7px', '10px', '10px', '8px']),
    'web/A.tsx': 'export const A = () => <div className="rounded-lg">a</div>\n',
  })
  dna(root, 'start', '--yes')
  const radius = subBlock(identity(root), '  radius:')
  expect(/\n {4}lg: \{ value: "8"/.test(radius) && /\n {4}radius-7: \{ value: "7"/.test(radius) && /\n {4}radius-10: \{ value: "10"/.test(radius) && !/radius-8/.test(radius), '[radius] the undeclared radii stay observed beside the @theme --radius-lg', radius)
  const errs = errorsIn(root, 'web/repl.css')
  expect(errs.length === 0, '[radius] dna check --audit: no error on the observed radii', errs)
}

// ── 4. colour ────────────────────────────────────────────────────────────────────────────────
{
  const root = project('colour', {
    'web/global.css': THEME,
    'web/repl.css': rules('color', ['#1a7f37', '#1a7f37', '#1a7f37', '#cf222e', '#cf222e', '#4f6ef7']),
    'web/A.tsx': 'export const A = () => <div className="text-brand">a</div>\n',
  })
  dna(root, 'start', '--yes')
  const pal = block(identity(root), 'palette:')
  expect(/\n {2}brand: \{ value: "#4f6ef7"/.test(pal) || /\n {2}color-brand: /.test(pal), '[colour] the @theme --color-brand is declared', pal)
  expect(/"#1a7f37".*# seen 3×/.test(pal) && /"#cf222e".*# seen 2×/.test(pal), '[colour] the undeclared CSS colours stay observed palette entries', pal)
  const errs = errorsIn(root, 'web/repl.css')
  expect(errs.length === 0, '[colour] dna check --audit: no error on the observed colours', errs)
}

for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n✗ theme-observed-steps: ${failures} failure(s).`); process.exit(1) }
console.log('\n✓ theme-observed-steps: an @theme keeps the observed sizes, radii and colours in the identity, and dna check does not newly error on them.')
