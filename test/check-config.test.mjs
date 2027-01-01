#!/usr/bin/env node
/**
 * Issue #214 — `dna check --config <path>` and `dna doctor --config <path>` read the
 * ds-lint config through the same `loadConfig`, and must therefore agree with each
 * other: two different configs produce two different `rules` reports. Before this fix,
 * `bin/dna.mjs`'s `check()` never parsed `--config` at all (it was silently dropped),
 * and `loadConfig` could not tell "the default ds-lint.config.json is absent" (fine —
 * built-in defaults) apart from "an EXPLICIT --config path is absent" (a typo/moved
 * file that should fail loudly, not silently fall back to defaults) — see
 * `ConfigNotFoundError` in core/lint.mjs.
 *
 * This fixture covers the CLI end-to-end (real `bin/dna.mjs` subprocess calls), not
 * just the library functions, since the bug was specifically in the CLI's argument
 * parsing.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { runStart } from '../core/index.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

console.log('\ncheck-config fixture (issue #214) — dna check --config / dna doctor --config agree, and an explicit missing path fails loudly')

function scratchRepo(prefix) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'src/app.css'), ':root{--ink:#14141a}\n.a{color:var(--ink)}\n') // generic-ok: test fixture, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  return tmp
}

function runDna(cwd, args) {
  try {
    const stdout = execFileSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' })
    return { code: 0, stdout, stderr: '' }
  } catch (e) {
    return { code: e.status ?? 1, stdout: e.stdout?.toString() ?? '', stderr: e.stderr?.toString() ?? '' }
  }
}

const rulesLine = (stdout) => stdout.split('\n').find((l) => l.includes('rules:'))

// ── Fixture 1: two configs with different `rules` → doctor --config=a/b print two
// different rules lines, matching what check --config=a/b enforces ─────────────────
{
  const repo = scratchRepo('dna-check-config-two-')
  await runStart({ root: repo })

  fs.writeFileSync(path.join(repo, 'a.json'), JSON.stringify({ rules: { 'prefer-token': { severity: 'off' } } }))
  fs.writeFileSync(path.join(repo, 'b.json'), JSON.stringify({ rules: { 'prefer-token': { severity: 'error' }, 'prefer-semantic': { severity: 'error' } } }))

  const doctorA = runDna(repo, ['doctor', '--config=a.json'])
  const doctorB = runDna(repo, ['doctor', '--config=b.json'])
  const lineA = rulesLine(doctorA.stdout)
  const lineB = rulesLine(doctorB.stdout)
  expect(!!lineA && lineA.includes('config: a.json (ok, from --config)'), 'fixture 1: doctor --config=a.json rules line names a.json')
  expect(!!lineB && lineB.includes('config: b.json (ok, from --config)'), 'fixture 1: doctor --config=b.json rules line names b.json')
  expect(lineA !== lineB, 'fixture 1: doctor --config=a.json and --config=b.json print DIFFERENT rules lines')
  expect(lineA.includes('prefer-token (config)'), 'fixture 1: config a — prefer-token reported off (config)')
  expect(!lineB.includes('prefer-token (config)'), 'fixture 1: config b — prefer-token is NOT off (it is active there)')

  // `check --config` reads the same rule table — a rule explicit-off in config a must
  // never be flagged there, and must show up as an active/known rule under config b.
  fs.appendFileSync(path.join(repo, 'src/app.css'), '\n.b { color: #ff00aa; }\n') // generic-ok: test fixture path
  const checkA = runDna(repo, ['check', '--record', '--audit', '--config=a.json'])
  const checkB = runDna(repo, ['check', '--record', '--audit', '--config=b.json'])
  expect(!/prefer-token'? matches no known rule/.test(checkA.stdout), 'fixture 1: check --config=a.json recognizes prefer-token as a real rule')
  expect(checkA.stdout !== checkB.stdout, 'fixture 1: check --config=a.json and --config=b.json produce different output (different rule tables enforced)')

  fs.rmSync(repo, { recursive: true, force: true })
}

// ── Fixture 2: no --config at all → default ds-lint.config.json absent is FINE (exit 0,
// built-in defaults, one informational line — not a failure) ──────────────────────────
{
  const repo = scratchRepo('dna-check-config-default-missing-')
  await runStart({ root: repo })
  // `dna start` writes a starter ds-lint.config.json in bare projects — remove it so
  // this fixture actually exercises "identity exists, no JSON config file at all",
  // a legitimate, fully-supported setup (see loadConfig's doc comment).
  fs.rmSync(path.join(repo, 'ds-lint.config.json'), { force: true })
  const r = runDna(repo, ['check', '--audit'])
  expect(r.code === 0, `fixture 2: check with no --config and no ds-lint.config.json exits 0 (got ${r.code})`)
  expect(r.stdout.includes('no ds-lint.config.json — built-in defaults'), 'fixture 2: stdout names the built-in-defaults fallback')
  fs.rmSync(repo, { recursive: true, force: true })
}

// ── Fixture 3: explicit --config path that does not exist → check fails loudly (exit
// 1, names the path) instead of silently falling back to defaults ─────────────────────
{
  const repo = scratchRepo('dna-check-config-missing-explicit-')
  await runStart({ root: repo })
  const r = runDna(repo, ['check', '--audit', '--config=nope.json'])
  expect(r.code === 1, `fixture 3: check --config=nope.json (does not exist) exits non-zero (got ${r.code})`)
  expect(r.stderr.includes('config file not found: nope.json'), `fixture 3: stderr names the missing path (got "${r.stderr}")`)
  expect(!/ds-lint — nothing to check/.test(r.stdout), 'fixture 3: never silently renders as "nothing to check" (no silent fallback to defaults)')
  fs.rmSync(repo, { recursive: true, force: true })
}

// ── Fixture 4: explicit --config path that does not exist → doctor reports it as
// `missing` on the rules line (never `unknown`), stays advisory (exit 0) ──────────────
{
  const repo = scratchRepo('dna-doctor-config-missing-explicit-')
  await runStart({ root: repo })
  const r = runDna(repo, ['doctor', '--config=nope.json'])
  expect(r.code === 0, `fixture 4: doctor is always advisory — exit 0 even with a missing --config path (got ${r.code})`)
  const line = rulesLine(r.stdout)
  expect(!!line && line.includes('✗'), 'fixture 4: rules line uses the `missing` icon (✗), not `unknown` (•)')
  expect(!!line && line.includes('nope.json'), 'fixture 4: rules line names the missing path')
  expect(!line || !line.includes('unknown'), 'fixture 4: rules line is never reported as unknown')

  const jsonResult = runDna(repo, ['doctor', '--config=nope.json', '--json'])
  const parsed = JSON.parse(jsonResult.stdout)
  const rules = parsed.checks.find((c) => c.id === 'rules')
  expect(rules.status === 'missing', `fixture 4: --json rules check status is "missing" (got "${rules.status}")`)
  expect(rules.detail.includes('nope.json'), 'fixture 4: --json rules check detail names the path')
  expect(typeof rules.fix === 'string' && rules.fix.length > 0, 'fixture 4: missing rules check carries a fix')
  fs.rmSync(repo, { recursive: true, force: true })
}

// ── Fixture 5 (issue #225) — `check --config=nope.json` prints the missing-config
// message EXACTLY ONCE, in both `--only=cn` forms. Before this fix, a full `check` ran
// `runLint` (prints it) THEN `runCheckCn` (reads the same bad path, prints it again) —
// the fix stops the whole run right after `runLint`'s own `ConfigNotFoundError`, so cn/
// render/manifest never get a chance to hit the same error a second time. `--only=cn`
// (lint never runs) must still print it exactly once, from cn's own catch — unchanged. ─
{
  const repo = scratchRepo('dna-check-config-once-')
  await runStart({ root: repo })

  const full = runDna(repo, ['check', '--audit', '--config=nope.json'])
  expect(full.code === 1, `fixture 5: check --config=nope.json exits non-zero (got ${full.code})`)
  const fullCount = (full.stderr.match(/config file not found: nope\.json/g) || []).length
  expect(fullCount === 1, `fixture 5: the message prints EXACTLY ONCE for a full check (got ${fullCount}, stderr: ${JSON.stringify(full.stderr)})`)
  expect(full.stdout === '', `fixture 5: no stdout at all — the run stops before render/manifest even report "nothing to check" (got ${JSON.stringify(full.stdout)})`)

  const onlyCn = runDna(repo, ['check', '--audit', '--only=cn', '--config=nope.json'])
  expect(onlyCn.code === 1, `fixture 5: check --only=cn --config=nope.json exits non-zero (got ${onlyCn.code})`)
  const onlyCnCount = (onlyCn.stderr.match(/config file not found: nope\.json/g) || []).length
  expect(onlyCnCount === 1, `fixture 5: --only=cn (lint never runs) still prints it exactly once, from cn's own catch (got ${onlyCnCount})`)

  fs.rmSync(repo, { recursive: true, force: true })
}

// ── Fixture 6 (issue #225, scope addition) — every CLI command that reads the ds-lint
// config honours an explicit --config path, and a missing one fails loudly by name —
// `similar`, `inventory`, `start`, `resolve` (previously `--config` was silently
// dropped for these; `similar`/`inventory`/`start` also threw an UNCAUGHT
// ConfigNotFoundError once threaded, rather than failing loudly like `check`) ─────────
{
  const repo = scratchRepo('dna-cli-config-missing-similar-')
  await runStart({ root: repo })
  const r = runDna(repo, ['similar', '--audit', '--config=nope.json'])
  expect(r.code === 1, `fixture 6: similar --config=nope.json exits non-zero (got ${r.code})`)
  expect(r.stderr.includes('config file not found: nope.json'), `fixture 6: similar names the missing path on stderr (got ${JSON.stringify(r.stderr)})`)
  fs.rmSync(repo, { recursive: true, force: true })
}
{
  const repo = scratchRepo('dna-cli-config-missing-inventory-')
  await runStart({ root: repo })
  const r = runDna(repo, ['inventory', '--config=nope.json'])
  expect(r.code === 1, `fixture 6: inventory --config=nope.json exits non-zero (got ${r.code})`)
  expect(r.stderr.includes('config file not found: nope.json'), `fixture 6: inventory names the missing path on stderr (got ${JSON.stringify(r.stderr)})`)
  fs.rmSync(repo, { recursive: true, force: true })
}
{
  const repo = scratchRepo('dna-cli-config-missing-start-')
  await runStart({ root: repo }) // creates the identity so the second run below reaches --force's config read, not the "identity already exists" no-op
  const r = runDna(repo, ['start', '--force', '--config=nope.json'])
  expect(r.code === 1, `fixture 6: start --force --config=nope.json exits non-zero (got ${r.code})`)
  expect(r.stderr.includes('config file not found: nope.json'), `fixture 6: start names the missing path on stderr (got ${JSON.stringify(r.stderr)})`)
  fs.rmSync(repo, { recursive: true, force: true })
}
{
  const repo = scratchRepo('dna-cli-config-missing-resolve-')
  await runStart({ root: repo })
  const r = runDna(repo, ['resolve', '#14141a', '--config=nope.json'])
  expect(r.code === 1, `fixture 6: resolve --config=nope.json exits non-zero (got ${r.code})`)
  expect(r.stdout.includes('config file not found: nope.json'), `fixture 6: resolve names the missing path (its own convention prints to stdout via formatResolve, got ${JSON.stringify(r.stdout)})`)
  fs.rmSync(repo, { recursive: true, force: true })
}
{
  const repo = scratchRepo('dna-cli-config-missing-allow-')
  await runStart({ root: repo })
  const r = runDna(repo, ['allow', 'spacing', '20', '--why', 'intentional outlier', '--config=nope.json'])
  expect(r.code === 1, `fixture 6: allow --config=nope.json exits non-zero (got ${r.code})`)
  const lines = r.stdout.split('\n').filter(Boolean)
  expect(lines.length === 1, `fixture 6: allow prints exactly ONE line (got ${JSON.stringify(r.stdout)})`)
  expect(r.stdout.includes('config file not found: nope.json'), `fixture 6: allow names the missing path (its own convention prints to stdout via bin/dna.mjs's console.log(r.message), got ${JSON.stringify(r.stdout)})`)
  fs.rmSync(repo, { recursive: true, force: true })
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall check-config checks passed\n')
process.exit(failures ? 1 : 0)
