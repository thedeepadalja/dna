#!/usr/bin/env node
/**
 * Tri-state fixture — asserts the empty-input case of EVERY check does not render as
 * pass. A ✓ is a claim that something was verified; two unrelated checks (dna check in
 * a bare dir, check:generic on a clean tree) independently collapsed "nothing to check"
 * into "passed", so the rule is enforced here, per check, forever:
 *
 *   verified → ✓ + counts (status 'pass') · nothing to check → neutral, names the fix
 *   (status 'no-op'/'no-identity', NEVER a ✓) · failed → ✗ (status 'fail').
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runLint, runCheckCn, runInventory, runStart } from '../core/index.mjs'
import { runRendered } from '../render/rendered.mjs'
import { runCheckManifest } from '../figma/index.mjs'

let failures = 0
const results = []
function assertCase(name, { output, ret, wantStatus }) {
  const problems = []
  if (output.includes('✓')) problems.push(`emitted a ✓ over an empty input: "${output.trim().split('\n')[0]}"`)
  if (wantStatus && ret?.status !== wantStatus) problems.push(`status: expected '${wantStatus}', got '${ret?.status}'`)
  if ((ret?.code ?? ret) !== 0) problems.push(`exit code: expected 0, got ${ret?.code ?? ret}`)
  if (problems.length) { failures++; results.push(`  ✗ ${name}\n      ${problems.join('\n      ')}`) }
  else results.push(`  ✓ ${name}`)
}
async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { output: out, ret }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-tristate-'))
const dir = (name, files = {}) => {
  const d = path.join(tmp, name)
  fs.mkdirSync(d, { recursive: true })
  for (const [f, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true })
    fs.writeFileSync(path.join(d, f), content)
  }
  return d
}

// a minimal identity whose scope is EMPTY — config exists, nothing to lint.
const EMPTY_IDENTITY = JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'], rules: { 'arbitrary-values': { severity: 'error' } } })

// 1. lint, no identity at all → no-identity, never clean
assertCase('lint · bare dir (no identity)', { ...(await capture(() => runLint({ root: dir('bare') }))), wantStatus: 'no-identity' })
// 2. lint, identity present but zero declarations in scope → no-op
assertCase('lint · identity, empty scope', { ...(await capture(() => runLint({ root: dir('empty-scope', { 'ds-lint.config.json': EMPTY_IDENTITY }), audit: true }))), wantStatus: 'no-op' })
// 3. cn, no cn.module configured → no-op
assertCase('cn · no module configured', { ...(await capture(() => runCheckCn({ root: dir('cn-none', { 'ds-lint.config.json': EMPTY_IDENTITY }) }))), wantStatus: 'no-op' })
// 4. cn, module exists but the identity has zero size tokens → no-op (0 pairs is not a pass)
const cnDir = dir('cn-empty', {
  'ds-lint.config.json': JSON.stringify({ ...JSON.parse(EMPTY_IDENTITY), cn: { module: 'cn.mjs' } }),
  'cn.mjs': 'export const cn = (...a) => a.join(" ")\n',
})
assertCase('cn · identity with 0 size tokens', { ...(await capture(() => runCheckCn({ root: cnDir }))), wantStatus: 'no-op' })
// 5. rendered, no config → no-op
assertCase('rendered · no config', { ...(await capture(() => runRendered({ root: dir('render-none') }))), wantStatus: 'no-op' })
// 6. rendered, config with zero routes → no-op
const renderDir = dir('render-empty', { 'ds-lint.config.json': EMPTY_IDENTITY, 'check-rendered.config.json': JSON.stringify({ scopePaths: ['app'], routes: [] }) })
assertCase('rendered · 0 routes', { ...(await capture(() => runRendered({ root: renderDir, audit: true }))), wantStatus: 'no-op' })
// 7. manifest, no config → no-op
assertCase('manifest · no config', { ...(await capture(() => runCheckManifest({ root: dir('manifest-none') }))), wantStatus: 'no-op' })
// 8. manifest, empty manifest dir → no-op
const manDir = dir('manifest-empty', { 'manifest.config.json': JSON.stringify({ manifestDir: 'manifests', screens: {} }) })
fs.mkdirSync(path.join(manDir, 'manifests'), { recursive: true })
assertCase('manifest · dir with no manifests', { ...(await capture(() => runCheckManifest({ root: manDir }))), wantStatus: 'no-op' })
// 9. inventory, no dirs configured → no-op
assertCase('inventory · no dirs configured', { ...(await capture(() => runInventory({ root: dir('inv-none', { 'ds-lint.config.json': EMPTY_IDENTITY }) }))), wantStatus: 'no-op' })
// 10. inventory, dirs configured but empty → no-op
const invDir = dir('inv-empty', { 'ds-lint.config.json': JSON.stringify({ ...JSON.parse(EMPTY_IDENTITY), inventory: { dirs: ['components'] } }) })
fs.mkdirSync(path.join(invDir, 'components'), { recursive: true })
assertCase('inventory · empty component dir', { ...(await capture(() => runInventory({ root: invDir }))), wantStatus: 'no-op' })

// 11. start, truly empty dir → no-op, and it must WRITE nothing (no fabricated identity)
const startDir = dir('start-empty')
assertCase('start · empty dir (no sources)', { ...(await capture(() => runStart({ root: startDir }))), wantStatus: 'no-op' })
if (fs.existsSync(path.join(startDir, '.dna'))) { failures++; results.push('  ✗ start · empty dir wrote .dna/ despite having nothing to extract') }

// 12. start, the only token source is a JSON file that is not DTCG (#328) → no-op, never ✓,
// and the file is named, not silently dropped
const notDtcgDir = dir('start-not-dtcg', { 'ds-lint.config.json': JSON.stringify({ includePaths: ['app'], tokenSources: ['tokens.json'] }), 'app/a.css': '.a { display: block; }\n', 'tokens.json': JSON.stringify({ color: { brand: { value: '#ff8800' } } }) })
const notDtcg = await capture(() => runStart({ root: notDtcgDir }))
assertCase('start · only token source a non-DTCG JSON file', { ...notDtcg, wantStatus: 'no-op' })
if (!/not-dtcg: tokens\.json/.test(notDtcg.output)) { failures++; results.push('  ✗ start · the non-DTCG token file is not named (not-dtcg)') }
// 13. start, a DTCG file whose every token has a type dna does not read (#328) → no-op, never ✓
const shadowOnlyDir = dir('start-dtcg-unsupported', { 'ds-lint.config.json': JSON.stringify({ includePaths: ['app'], tokenSources: ['design.tokens.json'] }), 'app/a.css': '.a { display: block; }\n', 'design.tokens.json': JSON.stringify({ shadow: { card: { $type: 'shadow', $value: { color: '#000000', offsetX: '0px', offsetY: '1px', blur: '2px', spread: '0px' } } } }) })
const shadowOnly = await capture(() => runStart({ root: shadowOnlyDir }))
assertCase('start · DTCG file holding only unsupported token types', { ...shadowOnly, wantStatus: 'no-op' })
if (!/unsupported-token-type: design\.tokens\.json shadow\.card/.test(shadowOnly.output)) { failures++; results.push('  ✗ start · the unsupported DTCG token is not named') }

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\ntristate — empty input must never render as pass (${results.length} case(s))`)
for (const r of results) console.log(r)
console.log(failures ? `\n✗ tristate — ${failures} check(s) still claim verification over nothing.` : `\n✓ tristate — all ${results.length} empty-input cases refuse the green tick.`)
process.exit(failures ? 1 : 0)
