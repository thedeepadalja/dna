#!/usr/bin/env node
/**
 * Issue #723 (4) — `dna doctor` and `dna check` make ONE staleness test and say one message
 * (`identityFreshness`, core/identity-out-of-date.mjs). On the same tree doctor used to say
 * "identity stale, run `dna start --force`" (any commit to checked source since the identity) while
 * check said "its declared values match the code — nothing to refresh".
 *
 *   [current]     commits since, values unchanged: check's ℹ line and doctor's `ok` line hold the
 *                 same text; neither says start --force.
 *   [out-of-date] a declared value changed: check's ⚠ line and doctor's `warn` line hold the same
 *                 text, with the refresh.
 *   [uncommitted] the value changed but not committed (no commit since): both still say out of date.
 *   [short fix]   (#720) doctor's `dna start --force` fix is one short line and a README section,
 *                 not the ~900-character paragraph.
 *   [unit]        identityFreshness: each state from its inputs.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { identityFreshness } from '../core/identity-out-of-date.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, got) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${got !== undefined ? ` (got ${typeof got === 'string' ? got : JSON.stringify(got)})` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nstaleness-one-test (#723) — doctor and check: one staleness test, one message')

const dirs = []
const git = (root, ...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe', encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } })
const write = (root, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) } }
const commitAll = (root, msg) => { git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', msg) }
const dna = (root, args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } }); return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout } }
function project(name, engine) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-723-stale-${name}-`)))
  dirs.push(root)
  write(root, {
    'web/index.css': ':root {\n  --brand: #4f6ef7;\n  --ink: #111827;\n}\n',
    'web/A.css': '.a { color: var(--brand); padding: 8px; }\n',
    'ds-lint.config.json': JSON.stringify({ ...(engine ? { engine } : {}), includePaths: ['web'], tokenSources: ['web/index.css'] }),
  })
  git(root, 'init', '-q')
  git(root, 'config', 'user.email', 't@example.com'); git(root, 'config', 'user.name', 't'); git(root, 'config', 'commit.gpgsign', 'false')
  const s = dna(root, ['start', '--yes'])
  if (s.code !== 0) throw new Error(`dna start failed: ${s.out}`)
  commitAll(root, 'base with identity')
  return root
}
const checkLine = (out) => out.split('\n').map((l) => l.trim()).find((l) => /^(ℹ|⚠) identity(:| is out of date:)/.test(l)) ?? null
const doctorIdentity = (root) => { const d = JSON.parse(dna(root, ['doctor', '--json']).stdout); return d.checks.find((c) => c.id === 'identity') }

for (const engine of ['old', null]) {
  const tag = engine ?? 'learned'
  // ── [current] ──
  {
    const root = project(`current-${tag}`, engine)
    write(root, { 'web/A.css': '.a { color: var(--brand); padding: 12px; }\n' })
    commitAll(root, 'two')
    const c = checkLine(dna(root, ['check', '--audit']).out)
    const d = doctorIdentity(root)
    const msg = 'identity: 1 commit(s) have touched checked source since; its declared values match the code — nothing to refresh'
    expect(c === `ℹ ${msg}`, `[current, ${tag}] dna check: the ℹ line`, c)
    expect(d.status === 'ok' && d.fix === null && d.detail === `present; ${msg}` && d.freshness === 'current', `[current, ${tag}] dna doctor: ok, the same text — no "stale, run start --force" (before #723: warn, "present, but stale")`, d)
  }
  // ── [out-of-date] ──
  {
    const root = project(`changed-${tag}`, engine)
    write(root, { 'web/index.css': ':root {\n  --brand: #14b8a6;\n  --ink: #111827;\n}\n' })
    commitAll(root, 'rebrand')
    const c = checkLine(dna(root, ['check', '--audit']).out)
    const d = doctorIdentity(root)
    expect(/^⚠ identity is out of date: 1 declared value changed \(palette\.brand #4f6ef7 → #14b8a6\) — run `dna start --force`/.test(c ?? ''), `[out-of-date, ${tag}] dna check: the ⚠ line`, c)
    expect(d.status === 'warn' && d.detail === `present, but ${c.replace(/^⚠ /, '')}; identity: 1 commit(s) have touched checked source since` && /^run `dna start --force` to refresh/.test(d.fix) && d.freshness === 'out-of-date', `[out-of-date, ${tag}] dna doctor: warn, the same text and the refresh (the commit count after it, as context)`, d)
  }
  // ── [uncommitted] ──
  {
    const root = project(`uncommitted-${tag}`, engine)
    write(root, { 'web/index.css': ':root {\n  --brand: #14b8a6;\n  --ink: #111827;\n}\n' })
    const c = checkLine(dna(root, ['check', '--audit']).out)
    const d = doctorIdentity(root)
    expect(/^⚠ identity is out of date/.test(c ?? '') && d.status === 'warn' && d.detail === `present, but ${c.replace(/^⚠ /, '')}`, `[uncommitted, ${tag}] no commit since, a changed declaration: both say out of date, in the same words (doctor said "present" before)`, [c, d])
  }
}

// ── [short fix] #720 — doctor's fix is one short line and the README section, not the whole --force paragraph ──
{
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-720-short-fix-')))
  dirs.push(root)
  // observed values only: nothing the identity holds can be compared, so the commit count decides (not-compared)
  write(root, { 'web/A.css': '.a { color: #4f6ef7; padding: 8px; }\n', 'ds-lint.config.json': JSON.stringify({ includePaths: ['web'] }) })
  git(root, 'init', '-q')
  git(root, 'config', 'user.email', 't@example.com'); git(root, 'config', 'user.name', 't'); git(root, 'config', 'commit.gpgsign', 'false')
  const st = dna(root, ['start', '--yes'])
  if (st.code !== 0) throw new Error(`dna start failed: ${st.out}`)
  commitAll(root, 'base with identity')
  write(root, { 'web/A.css': '.a { color: #4f6ef7; padding: 12px; }\n' })
  commitAll(root, 'two')
  const d = doctorIdentity(root)
  const readme = fs.readFileSync(path.join(path.dirname(BIN), '..', 'docs', 'REFERENCE.md'), 'utf8')
  expect(d.freshness === 'not-compared' && typeof d.fix === 'string' && d.fix.length < 300 && /^run `dna start --force`/.test(d.fix) && d.fix.includes('docs/REFERENCE.md, "`from`, seed rules and hand fixes"') && !/whose value is re-derived from code: to keep a value you set by hand there/.test(d.fix), '[short fix] dna doctor: the --force fix is one short line naming the reference section', d.fix)
  expect(readme.includes('\n### `from`, seed rules and hand fixes\n'), '[short fix] ...and that reference section exists')
}

// ── [unit] ──
{
  const staleness = { message: 'identity last extracted 3 day(s) ago; 2 commit(s) … — findings may be stale. …' }
  Object.defineProperty(staleness, 'brief', { value: 'identity: 2 commit(s) have touched checked source since' })
  const changed = { changed: [{ rule: 'palette.brand', recorded: '#111111', declared: '#222222' }], added: [], notCompared: 0, compared: 3 }
  const same = { changed: [], added: [], notCompared: 0, compared: 3 }
  const none = { changed: [], added: [], notCompared: 0, compared: 0 }
  expect(identityFreshness(null, same) === null && identityFreshness(null, null) === null, '[unit] no commits and nothing changed: nothing to say')
  expect(identityFreshness(null, changed)?.state === 'out-of-date' && identityFreshness(staleness, changed)?.state === 'out-of-date', '[unit] a changed value is out of date, commits or none')
  expect(identityFreshness(staleness, same)?.state === 'current' && /nothing to refresh$/.test(identityFreshness(staleness, same).line), '[unit] commits, values match: current')
  expect(identityFreshness(staleness, none)?.state === 'not-compared', '[unit] commits, nothing comparable: not-compared')
  expect(identityFreshness(staleness, { changed: [], added: [], notCompared: 2, compared: 0 })?.state === 'not-compared', '[unit] review round 1: values that could not be compared and none compared is not-compared (never current)')
  expect(identityFreshness(staleness, { ...same, error: 'boom' })?.state === 'stale' && identityFreshness(staleness, null)?.line === staleness.message, '[unit] values not compared: the commit count decides (the full message)')
  expect(identityFreshness({ notChecked: true, message: 'x' }, same) === null, '[unit] staleness not checked: left to the caller, which names it')
}

for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall staleness-one-test checks passed')
