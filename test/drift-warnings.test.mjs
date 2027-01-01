#!/usr/bin/env node
/**
 * Issue #165 — two non-failing `dna check` warnings for silent drift the tool
 * previously said nothing about:
 *
 *   1. `inventoryDriftWarning` — `typography-role.allowFiles` and `inventory.dirs`
 *      both answer "where do components live?" independently, and can drift. A
 *      directory-shaped entry in `allowFiles` that `inventory.dirs` doesn't cover
 *      (equal to, or nested under, one of its entries) means those components are
 *      invisible to `dna inventory`/`dna similar` with nothing saying so. Runs on
 *      every invocation (not audit-gated); silent when `inventory.dirs` is unset,
 *      when `allowFiles` has nothing directory-shaped, or when the sets already
 *      agree.
 *   2. `deadLedgerPathsWarning` — the append-only decision ledger keeps `ignore`-
 *      type entries whose file `scope` no longer exists (deleted or moved) with no
 *      signal. `--audit` only, so the fast pre-commit hook path stays quiet. Only
 *      `ignore`-type, path-scoped decisions are checked — `severity`/`severity-
 *      change`/`allow` scopes are never path-checked. The ledger itself is never
 *      edited or pruned.
 *
 * Neither ever changes `code`/`status` (tri-state untouched). Both are unit-tested
 * directly against `runLint` (library call, not a child process — mirrors
 * identity-staleness.test.mjs / agent-block.test.mjs's later cases).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { runLint, inventoryDriftWarning, deadLedgerPathsWarning } from '../core/index.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

console.log('\ndna check drift-warnings fixture — inventory.dirs/allowFiles drift + dead ledger paths (#165)')

function scratch(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function seedIdentity(dir) {
  fs.mkdirSync(path.join(dir, '.dna'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.dna/identity.yaml'), '# identity\npalette: {}\n')
}

function writeConfig(dir, config) {
  fs.writeFileSync(path.join(dir, 'ds-lint.config.json'), JSON.stringify(config, null, 2))
}

function mkComponentDir(dir, rel) {
  fs.mkdirSync(path.join(dir, rel), { recursive: true })
  fs.writeFileSync(path.join(dir, rel, 'index.tsx'), 'export const X = () => null\n')
}

// ── Warning 1: inventory.dirs / allowFiles drift ──────────────────────────────────

// --- allowFiles has an uncovered directory → warning names only that dir --------------
{
  const tmp = scratch('dna-drift-warn1-uncovered-')
  seedIdentity(tmp)
  mkComponentDir(tmp, 'src/features/a/components') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  mkComponentDir(tmp, 'src/components') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  fs.mkdirSync(path.join(tmp, 'src/typography'), { recursive: true }) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  fs.writeFileSync(path.join(tmp, 'src/typography/index.tsx'), 'export const T = () => null\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  writeConfig(tmp, {
    rules: { 'typography-role': { severity: 'error', allowFiles: ['src/features/a/components', 'src/typography/index.tsx'] } }, // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
    inventory: { dirs: ['src/components'] }, // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  })
  const r = await runLint({ root: tmp, audit: true })
  expect(!!r.inventoryDriftWarning, 'warning 1: present when an allowFiles directory is not covered by inventory.dirs')
  expect(r.inventoryDriftWarning?.includes('src/features/a/components'), 'warning 1: names the uncovered directory') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  expect(!r.inventoryDriftWarning?.includes('src/typography/index.tsx'), 'warning 1: a single-FILE allowFiles entry is never named (not a component dir)') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  expect(['pass', 'no-op', 'fail'].includes(r.status), 'warning 1: status stays within tri-state')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- adding the dir to inventory.dirs (as a parent) silences the warning --------------
{
  const tmp = scratch('dna-drift-warn1-covered-parent-')
  seedIdentity(tmp)
  mkComponentDir(tmp, 'src/features/a/components') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  writeConfig(tmp, {
    rules: { 'typography-role': { severity: 'error', allowFiles: ['src/features/a/components'] } }, // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
    inventory: { dirs: ['src/features'] }, // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  })
  const r = await runLint({ root: tmp, audit: true })
  expect(!r.inventoryDriftWarning, 'warning 1: silent once a parent dir in inventory.dirs covers the child allowFiles entry')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- removing inventory.dirs entirely → silent (its own message covers that case) -----
{
  const tmp = scratch('dna-drift-warn1-no-inventory-')
  seedIdentity(tmp)
  mkComponentDir(tmp, 'src/features/a/components') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  writeConfig(tmp, {
    rules: { 'typography-role': { severity: 'error', allowFiles: ['src/features/a/components'] } }, // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  })
  const r = await runLint({ root: tmp, audit: true })
  expect(!r.inventoryDriftWarning, 'warning 1: silent when inventory.dirs is unset entirely')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- an allowFiles entry that doesn't exist on disk at all → not reported -------------
{
  const tmp = scratch('dna-drift-warn1-nonexistent-')
  seedIdentity(tmp)
  mkComponentDir(tmp, 'src/components') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  writeConfig(tmp, {
    rules: { 'typography-role': { severity: 'error', allowFiles: ['src/does/not/exist'] } }, // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
    inventory: { dirs: ['src/components'] }, // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  })
  const r = await runLint({ root: tmp, audit: true })
  expect(!r.inventoryDriftWarning, 'warning 1: silent when the allowFiles entry does not exist on disk (neither file nor dir)')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- runs on diff-mode too (not audit-gated) -------------------------------------------
{
  const tmp = scratch('dna-drift-warn1-diffmode-')
  seedIdentity(tmp)
  execFileSync('git', ['init', '-q'], { cwd: tmp }); execFileSync('git', ['config', 'maintenance.auto', 'false'], { cwd: tmp }); execFileSync('git', ['config', 'gc.auto', '0'], { cwd: tmp })
  execFileSync('git', ['config', 'user.email', 'a@b.c'], { cwd: tmp })
  execFileSync('git', ['config', 'user.name', 'a'], { cwd: tmp })
  mkComponentDir(tmp, 'src/features/a/components') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  mkComponentDir(tmp, 'src/components') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  writeConfig(tmp, {
    rules: { 'typography-role': { severity: 'error', allowFiles: ['src/features/a/components'] } }, // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
    inventory: { dirs: ['src/components'] }, // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  })
  execFileSync('git', ['add', '.'], { cwd: tmp })
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: tmp })
  const r = await runLint({ root: tmp, audit: false })
  expect(!!r.inventoryDriftWarning, 'warning 1: fires in diff mode too (every run, not audit-gated)')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- direct unit: covered means equal-to OR nested-under, not substring -------------
{
  const tmp = scratch('dna-drift-warn1-unit-')
  fs.mkdirSync(path.join(tmp, 'src/features2/a'), { recursive: true }) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  fs.writeFileSync(path.join(tmp, 'src/features2/a/index.tsx'), 'x') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  const cfg = { rules: { 'typography-role': { allowFiles: ['src/features2/a'] } }, inventory: { dirs: ['src/features'] } } // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  const msg = inventoryDriftWarning(tmp, cfg)
  expect(!!msg, 'unit: "src/features" does not cover "src/features2/a" — prefix match is path-segment aware, not substring') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- allowFiles is the PARENT, inventory.dirs is the CHILD → still warns --------------
// covered() only checks one direction (an inventory.dirs entry covering an allowFiles
// entry) — a broader allowFiles dir with only a narrower inventory.dirs entry underneath
// it is NOT covered (the parent directory's other children are still invisible), and
// must still warn. Guards against a bidirectional covered() (either side contains the
// other) silently passing this case.
{
  const tmp = scratch('dna-drift-warn1-parent-in-allow-')
  fs.mkdirSync(path.join(tmp, 'src/comp/deep'), { recursive: true }) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  fs.writeFileSync(path.join(tmp, 'src/comp/deep/index.tsx'), 'x') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  const cfg = { rules: { 'typography-role': { allowFiles: ['src/comp'] } }, inventory: { dirs: ['src/comp/deep'] } } // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  const msg = inventoryDriftWarning(tmp, cfg)
  expect(!!msg, 'unit: allowFiles parent dir "src/comp" is NOT covered by a narrower inventory.dirs child "src/comp/deep" — still warns') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  expect(msg?.includes('src/comp') && !msg?.includes('src/comp/deep'), 'unit: names the allowFiles parent, not the inventory.dirs child') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- leading "./" and a trailing slash normalise to the same directory on either side -
// Defect fix: norm() previously stripped trailing slashes but not a leading "./", so a
// dot-relative allowFiles entry vs its plain inventory.dirs spelling — the SAME
// directory — was reported as uncovered (a false positive, the opposite failure mode
// from the prefix trap: two spellings of one real path, not two different paths). // generic-ok: doc comment, not a leak
{
  const tmp = scratch('dna-drift-warn1-dotslash-')
  fs.mkdirSync(path.join(tmp, 'src/comp'), { recursive: true }) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  fs.writeFileSync(path.join(tmp, 'src/comp/index.tsx'), 'x') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  const cfg1 = { rules: { 'typography-role': { allowFiles: ['./src/comp/'] } }, inventory: { dirs: ['src/comp'] } } // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  expect(inventoryDriftWarning(tmp, cfg1) === null, 'unit: "./src/comp/" (allowFiles) vs "src/comp" (inventory.dirs) — same dir, silent') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  const cfg2 = { rules: { 'typography-role': { allowFiles: ['src/comp'] } }, inventory: { dirs: ['./src/comp/'] } } // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  expect(inventoryDriftWarning(tmp, cfg2) === null, 'unit: "src/comp" (allowFiles) vs "./src/comp/" (inventory.dirs) — same dir, silent') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- "a/./b" normalises the same as "a/b" ----------------------------------------------
{
  const tmp = scratch('dna-drift-warn1-dotmid-')
  fs.mkdirSync(path.join(tmp, 'src/comp'), { recursive: true }) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  fs.writeFileSync(path.join(tmp, 'src/comp/index.tsx'), 'x') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  const cfg = { rules: { 'typography-role': { allowFiles: ['src/./comp'] } }, inventory: { dirs: ['src/comp'] } } // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  expect(inventoryDriftWarning(tmp, cfg) === null, 'unit: "src/./comp" normalises the same as "src/comp" — silent') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── Warning 2: dead ledger paths ──────────────────────────────────────────────────

// --- inline ignore recorded, then the file moves → --audit names the old path ---------
{
  const tmp = scratch('dna-drift-warn2-moved-')
  execFileSync('git', ['init', '-q'], { cwd: tmp }); execFileSync('git', ['config', 'maintenance.auto', 'false'], { cwd: tmp }); execFileSync('git', ['config', 'gc.auto', '0'], { cwd: tmp })
  execFileSync('git', ['config', 'user.email', 'a@b.c'], { cwd: tmp })
  execFileSync('git', ['config', 'user.name', 'a'], { cwd: tmp })
  seedIdentity(tmp)
  fs.mkdirSync(path.join(tmp, 'src/old'), { recursive: true }) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  fs.writeFileSync(
    path.join(tmp, 'src/old/x.tsx'), // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
    'export const X = () => <div className="bg-[#123456]" /> // ds-lint-ignore-line color-family-allowlist — legacy\n'
  )
  writeConfig(tmp, {})
  execFileSync('git', ['add', '.'], { cwd: tmp })
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: tmp })
  const r1 = await runLint({ root: tmp, audit: true })
  expect(!r1.deadLedgerPathsWarning, 'warning 2: silent immediately after recording — the path still exists')

  fs.mkdirSync(path.join(tmp, 'src/new'), { recursive: true }) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  fs.renameSync(path.join(tmp, 'src/old/x.tsx'), path.join(tmp, 'src/new/x.tsx')) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  fs.rmdirSync(path.join(tmp, 'src/old')) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  // Re-record the same ignore under the new path (mirrors the reproduction in #165).
  const r2 = await runLint({ root: tmp, audit: true })
  expect(!!r2.deadLedgerPathsWarning, 'warning 2: present once the old path no longer exists')
  expect(r2.deadLedgerPathsWarning?.includes('src/old/x.tsx'), 'warning 2: names the dead old path') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  expect(!r2.deadLedgerPathsWarning?.includes('src/new/x.tsx'), 'warning 2: does not name the live new path') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  expect(['pass', 'no-op', 'fail'].includes(r2.status), 'warning 2: status stays within tri-state')

  // Non-audit (diff mode) run stays quiet — hook path must not slow down / get noisy.
  const r3 = await runLint({ root: tmp, audit: false })
  expect(!r3.deadLedgerPathsWarning, 'warning 2: silent outside --audit')

  // The ledger itself is append-only — never edited or pruned by the tool.
  const decisionsPath = path.join(tmp, '.dna/decisions.jsonl')
  const before = fs.readFileSync(decisionsPath, 'utf8')
  await runLint({ root: tmp, audit: true })
  const after = fs.readFileSync(decisionsPath, 'utf8')
  expect(before === after, 'warning 2: decisions.jsonl is byte-for-byte unchanged across repeated audit runs')

  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- non-ignore decision types are never path-checked ----------------------------------
{
  const tmp = scratch('dna-drift-warn2-nonpath-')
  seedIdentity(tmp)
  fs.mkdirSync(path.join(tmp, '.dna'), { recursive: true })
  const decisionsPath = path.join(tmp, '.dna/decisions.jsonl')
  const lines = [
    { type: 'severity', rule: 'ghost-tokens', scope: 'warn', reason: null },
    { type: 'severity-change', rule: 'off-grid-spacing', scope: 'off→warn', reason: null },
    { type: 'allow', rule: 'ghost-tokens', scope: '--brand-blue', reason: 'legacy' },
  ]
  fs.writeFileSync(decisionsPath, lines.map((l) => JSON.stringify({ ts: new Date().toISOString(), ...l })).join('\n') + '\n')
  const msg = deadLedgerPathsWarning(tmp, decisionsPath)
  expect(msg === null, 'warning 2: severity/severity-change/allow scopes are never treated as dead paths')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- custom ledgerDir/decisionsFile respected -------------------------------------------
{
  const tmp = scratch('dna-drift-warn2-customdir-')
  seedIdentity(tmp)
  fs.mkdirSync(path.join(tmp, 'src/gone'), { recursive: true }) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  fs.writeFileSync(
    path.join(tmp, 'src/gone/y.tsx'), // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
    'export const Y = () => <div className="bg-[#abcdef]" /> // ds-lint-ignore-line color-family-allowlist — legacy\n'
  )
  writeConfig(tmp, {})
  process.env.DNA_LEDGER_DIR = path.join(tmp, '.custom-dna') // #685: a config's ledgerDir is ignored; the user's directory moves it
  await runLint({ root: tmp, audit: true })
  expect(fs.existsSync(path.join(tmp, '.custom-dna/decisions.jsonl')), 'warning 2: custom ledgerDir honored for decisions.jsonl location')
  fs.rmSync(path.join(tmp, 'src/gone'), { recursive: true, force: true }) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  const r = await runLint({ root: tmp, audit: true })
  expect(!!r.deadLedgerPathsWarning, 'warning 2: dead-path detection works against a custom ledgerDir')
  expect(r.deadLedgerPathsWarning?.includes('src/gone/y.tsx'), 'warning 2: names the dead path under the custom ledgerDir') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  delete process.env.DNA_LEDGER_DIR
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- no identity → zero writes, no warnings ---------------------------------------------
// No ds-lint.config.json either: `loadConfig` only returns null (real "no identity"
// state, gating every identity-fed signal including these two) when there's neither an
// identity file NOR a config file — a config file alone is a valid partial state.
{
  const tmp = scratch('dna-drift-warn-noidentity-')
  mkComponentDir(tmp, 'src/features/a/components') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  const before = fs.readdirSync(tmp).sort()
  const r = await runLint({ root: tmp, audit: true })
  expect(r.status === 'no-identity', 'no-identity: status is no-identity')
  expect(!r.inventoryDriftWarning && !r.deadLedgerPathsWarning, 'no-identity: neither warning present')
  const after = fs.readdirSync(tmp).sort()
  expect(JSON.stringify(before) === JSON.stringify(after), 'no-identity: zero writes to the project root (no .dna/ created)')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall dna check drift-warnings checks passed\n')
process.exit(failures ? 1 : 0)
