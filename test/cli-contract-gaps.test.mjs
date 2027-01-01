#!/usr/bin/env node
/**
 * Issue #502 (items 4, 5 and 6) — three small gaps between what dna says and what it does.
 *
 *   4. `dna allow radius|color` need `--as`; the help text said it was optional. The help now
 *      gives those two axes their own usage line with `--as` required, and the command still
 *      refuses without it (so the help and the code are checked against each other).
 *   5. A rule written as a string (`"prefer-token": "error"`) is the short form of
 *      `{ "severity": "error" }`, not "off" with a warning. A string that is not a severity is
 *      a named config error, exit 1, in every command that reads the config.
 *   6. The published package.json has no script that points at a file the package does not ship
 *      (`test` pointed at scripts/run-checks.mjs; so do every `check:*`, `corpus` and the lifecycle
 *      scripts), so no `scripts` at all; in the repository `npm test` is unchanged. Checked on a COPY of
 *      the package — the real package.json is never touched by a test, since other checks read
 *      it while they run side by side.
 *   Issue #746 — the source repository is private, so npm points readers at the public issue
 *      tracker: the packed manifest carries `homepage` and `bugs` (github.com/thedeepadalja/dna)
 *      and no `repository` (that repository holds no source). A "please report it" line dna
 *      prints names the same issues URL.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mergeRules, loadConfig, DEFAULT_CONFIG, RuleSeverityError } from '../core/index.mjs'

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const DNA_BIN = path.join(PKG, 'bin', 'dna.mjs')
const ISSUES_HOME = 'https://github.com/thedeepadalja/dna#readme'
const ISSUES_URL = 'https://github.com/thedeepadalja/dna/issues'
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ncli-contract-gaps (issue #502) — help matches code; string rule entries; the packed manifest')

const dna = (cwd, args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd, encoding: 'utf8' })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
function project(rules) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-gaps-')))
  fs.mkdirSync(path.join(tmp, 'styles'))
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), ':root { --ink: #111111; }\n.a { color: var(--ink); padding: 12px; }\n')
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/app.css'], ...(rules ? { rules } : {}) }))
  return tmp
}

// ── 4. --as ───────────────────────────────────────────────────────────────────────
{
  const help = dna(PKG, ['help', 'allow']).out
  const lines = help.split('\n').filter((l) => /^ {2}dna allow /.test(l))
  const optional = lines.filter((l) => l.includes('[--as'))
  const required = lines.filter((l) => /--as <name>/.test(l) && !l.includes('[--as'))
  expect(optional.length === 1 && !/radius|color/.test(optional[0].split('<value>')[0]), `[help] the usage line that shows --as as optional names neither radius nor color (got ${JSON.stringify(optional)})`)
  expect(required.length === 1 && /<radius\|color>/.test(required[0]), `[help] radius and color have a usage line with --as required (got ${JSON.stringify(required)})`)
  const tmp = project()
  dna(tmp, ['start'])
  for (const axis of ['radius', 'color']) {
    const r = dna(tmp, ['allow', axis, axis === 'color' ? '#123456' : '6', '--why', 'x'])
    expect(r.code === 1 && /--as <name> is required/.test(r.out + r.err), `[code] dna allow ${axis} without --as is refused, exit 1 — what the help now says (exit ${r.code})`)
  }
}

// ── 5. string rule entries ────────────────────────────────────────────────────────
{
  const m = mergeRules(DEFAULT_CONFIG.rules, { 'prefer-token': 'error', 'ghost-tokens': 'off' })
  expect(m.rules['prefer-token'].severity === 'error' && m.malformed.length === 0 && m.invalidSeverity.length === 0, `[merge] "error" is { severity: "error" }, not malformed (got ${JSON.stringify(m.rules['prefer-token'])}, malformed ${JSON.stringify(m.malformed)})`)
  expect(m.rules['prefer-token'].severityReason === DEFAULT_CONFIG.rules['prefer-token'].severityReason && 'allow' in m.rules['ghost-tokens'] && m.rules['ghost-tokens'].severity === 'off', '[merge] ...on top of the rule\'s own defaults, as the object form is')
  const tmp = project({ 'prefer-token': 'error' })
  const cfg = loadConfig(tmp)
  expect(cfg.rules['prefer-token'].severity === 'error', '[loadConfig] a string entry loads as that severity')
  const doc = JSON.parse(dna(tmp, ['doctor', '--json']).out)
  const rules = doc.checks.find((c) => c.id === 'rules')
  expect(!/not an object|malformed/.test(rules?.detail ?? '') && /prefer-token/.test(rules?.detail ?? '') === false, `[doctor] the rules line no longer calls it malformed or off (got ${rules?.detail})`)
  const bad = project({ 'prefer-token': 'eror' })
  let thrown = null
  try { loadConfig(bad) } catch (e) { thrown = e }
  expect(thrown instanceof RuleSeverityError && /prefer-token/.test(thrown.message) && /"eror"/.test(thrown.message) && /"error", "warn", "off"/.test(thrown.message), `[loadConfig] an invalid string is a named error (got ${thrown?.message})`)
  const dr = JSON.parse(dna(bad, ['doctor', '--json']).out).checks.find((c) => c.id === 'rules')
  expect(dr?.status === 'unknown' && /prefer-token/.test(dr.detail) && /"eror"/.test(dr.detail) && /"error", "warn", "off"/.test(dr.fix), `[dna doctor] (advisory, exit 0 by contract) the rules line names the rule and the value, with a fix that is not about JSON syntax (got ${JSON.stringify(dr)})`)
  for (const args of [['check', '--audit'], ['start']]) {
    const r = dna(bad, args)
    const text = r.out + r.err
    expect(r.code === 1 && /prefer-token/.test(text) && /"eror"/.test(text), `[dna ${args[0]}] an invalid string exits 1 and names the rule and the value (exit ${r.code}: ${text.split('\n')[0]})`)
  }
  expect(!fs.existsSync(path.join(bad, '.dna')), '[start] ...and wrote nothing')
  // a non-string, non-object entry keeps its old reading: named malformed, nothing guessed
  const num = mergeRules(DEFAULT_CONFIG.rules, { 'prefer-token': 3 })
  expect(num.malformed.includes('prefer-token') && num.invalidSeverity.length === 0, '[merge] a number is still malformed (named, read as off), not an error')
}

// ── 6. the packed manifest ────────────────────────────────────────────────────────
{
  const pkg = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8'))
  expect(pkg.scripts.test === 'node scripts/run-checks.mjs', '[repo] `npm test` is unchanged in the repository')
  expect(!pkg.files.some((f) => f === 'scripts' || f.startsWith('scripts/')), '[repo] ...and scripts/ is not shipped (the reason the packed copy must not carry it)')
  expect(/pack-manifest\.mjs strip/.test(pkg.scripts.prepack ?? '') && /pack-manifest\.mjs restore/.test(pkg.scripts.postpack ?? ''), '[repo] prepack strips and postpack restores')

  const copy = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-pack-')))
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-pack-out-'))
  fs.mkdirSync(path.join(copy, 'scripts'))
  for (const f of ['package.json', 'README.md', 'LICENSE', 'index.mjs', 'scripts/pack-manifest.mjs']) fs.copyFileSync(path.join(PKG, f), path.join(copy, f))
  const before = fs.readFileSync(path.join(copy, 'package.json'))
  const r = spawnSync('npm', ['pack', '--json', '--pack-destination', out, '--ignore-scripts=false'], { cwd: copy, encoding: 'utf8', env: { ...process.env, npm_config_loglevel: 'error', npm_config_dry_run: undefined } })
  expect(r.status === 0, `[npm pack] succeeds (exit ${r.status}: ${r.stderr.slice(0, 300)})`)
  const tgz = fs.readdirSync(out).find((f) => f.endsWith('.tgz'))
  const t = tgz ? spawnSync('tar', ['-xOzf', path.join(out, tgz), 'package/package.json'], { encoding: 'utf8' }) : null
  let packed = null
  try { packed = JSON.parse(t.stdout) } catch { /* reported below */ }
  expect(packed != null, '[npm pack] the tarball holds a package.json')
  const remaining = Object.keys(packed?.scripts ?? {}).sort()
  expect(packed && !('test' in (packed.scripts ?? {})), '[npm pack] ...with no test script')
  expect(JSON.stringify(remaining) === JSON.stringify(['postpack', 'prepack', 'prepublishOnly']), `[npm pack] ...and exactly the three lifecycle hooks (npm never runs them for an installer) and nothing else: no check:*, no corpus (got ${JSON.stringify(remaining)})`)
  expect(packed?.version === pkg.version && packed?.name === pkg.name && packed?.bin?.dna === pkg.bin.dna && packed?.license === pkg.license, '[npm pack] ...and is otherwise the same manifest')
  expect(Buffer.compare(fs.readFileSync(path.join(copy, 'package.json')), before) === 0, '[npm pack] package.json is back to the exact bytes it had (postpack restored it)')
  expect(!fs.existsSync(path.join(copy, 'package.json.pack-backup')), '[npm pack] ...and no backup file is left')
  const files = spawnSync('tar', ['-tzf', path.join(out, tgz ?? 'none.tgz')], { encoding: 'utf8' }).stdout
  expect(!/pack-manifest|pack-backup/.test(files), '[npm pack] the helper script and the backup are not shipped')
  // public source repository: npm shows homepage, bugs, and repository (required for OIDC provenance)
  const REPO_URL = 'git+https://github.com/thedeepadalja/dna.git'
  expect(packed?.homepage === ISSUES_HOME && packed?.homepage === pkg.homepage, `[npm pack] (#746) homepage is the public dna repository's README (got ${JSON.stringify(packed?.homepage)})`)
  expect(packed?.bugs?.url === ISSUES_URL && JSON.stringify(packed?.bugs) === JSON.stringify(pkg.bugs), `[npm pack] (#746) bugs.url is the public issue tracker (got ${JSON.stringify(packed?.bugs)})`)
  expect(packed?.repository?.url === REPO_URL && pkg?.repository?.url === REPO_URL, `[npm pack] repository points to the public dna source repo (got ${JSON.stringify(packed?.repository)})`)
  fs.rmSync(copy, { recursive: true, force: true }); fs.rmSync(out, { recursive: true, force: true })
}

// ── 6a. (#746) a "please report it" line dna prints names the public issue tracker ──
{
  const shipped = ['bin', 'core', 'mcp', 'render']
  const sources = shipped.flatMap((d) => fs.readdirSync(path.join(PKG, d), { recursive: true }).filter((f) => /\.(?:mjs|cjs|js)$/.test(f)).map((f) => path.join(d, f)))
  const asks = []
  for (const f of sources) {
    fs.readFileSync(path.join(PKG, f), 'utf8').split('\n').forEach((line, i) => {
      if (/please report|file an issue|open an issue|report (?:this|it) (?:to|at|on)/i.test(line) && !/^\s*(?:\/\/|\*)/.test(line)) asks.push({ at: `${f}:${i + 1}`, line })
    })
  }
  expect(asks.length >= 1, `[report line] dna's source has its "please report it" line (found ${asks.length})`)
  const bare = asks.filter((a) => !a.line.includes(ISSUES_URL))
  expect(bare.length === 0, `[report line] ...and every one names ${ISSUES_URL} (without it: ${bare.map((a) => a.at).join(', ') || 'none'})`)
  const readme = fs.readFileSync(path.join(PKG, 'README.md'), 'utf8')
  const top = readme.slice(0, readme.indexOf('\n## '))
  expect(top.includes(ISSUES_URL) && top.includes(`${ISSUES_HOME.replace('#readme', '')}/security/advisories/new`), '[README] the intro names the issues URL and the private security reporting URL')
}

// ── 6b. a backup left by an earlier pack is never restored or overwritten by itself ──
{
  const copy = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-pack-stale-')))
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-pack-stale-out-'))
  fs.mkdirSync(path.join(copy, 'scripts'))
  for (const f of ['package.json', 'README.md', 'LICENSE', 'index.mjs', 'scripts/pack-manifest.mjs']) fs.copyFileSync(path.join(PKG, f), path.join(copy, f))
  // the state an interrupted pack leaves: a backup of the old manifest, and a package.json bumped since
  const bumped = fs.readFileSync(path.join(copy, 'package.json'), 'utf8').replace(/"version": "[^"]+"/, '"version": "9.9.9"')
  fs.writeFileSync(path.join(copy, 'package.json'), bumped)
  fs.writeFileSync(path.join(copy, 'package.json.pack-backup'), fs.readFileSync(path.join(PKG, 'package.json')))
  const r = spawnSync(process.execPath, ['scripts/pack-manifest.mjs', 'strip'], { cwd: copy, encoding: 'utf8' })
  expect(r.status === 1 && r.stderr.includes(path.join(copy, 'package.json.pack-backup')) && r.stderr.includes(path.join(copy, 'package.json')) && /earlier pack/.test(r.stderr) && /Compare it/.test(r.stderr), `[stale backup] strip refuses, exit 1, naming both files and what to check (exit ${r.status}: ${r.stderr.split('\n')[0]})`)
  expect(fs.readFileSync(path.join(copy, 'package.json'), 'utf8') === bumped && fs.readFileSync(path.join(copy, 'package.json.pack-backup'), 'utf8') === fs.readFileSync(path.join(PKG, 'package.json'), 'utf8'), '[stale backup] ...and changed neither file: the bump is not lost, the backup is not overwritten')
  const np = spawnSync('npm', ['pack', '--pack-destination', out, '--ignore-scripts=false'], { cwd: copy, encoding: 'utf8', env: { ...process.env, npm_config_loglevel: 'error', npm_config_dry_run: undefined } })
  expect(np.status !== 0 && !fs.readdirSync(out).some((f) => f.endsWith('.tgz')), `[stale backup] npm pack stops with it: no tarball (exit ${np.status})`)
  fs.rmSync(copy, { recursive: true, force: true }); fs.rmSync(out, { recursive: true, force: true })
}

// ── 6c. a pack that fails after prepack leaves a state the next pack and publish refuse ──
{
  const copy = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-pack-fail-')))
  fs.mkdirSync(path.join(copy, 'scripts'))
  for (const f of ['package.json', 'README.md', 'LICENSE', 'index.mjs', 'scripts/pack-manifest.mjs', 'scripts/license-gate.mjs', 'scripts/deps-gate.mjs']) fs.copyFileSync(path.join(PKG, f), path.join(copy, f))
  const original = fs.readFileSync(path.join(copy, 'package.json'))
  const env = { ...process.env, npm_config_loglevel: 'error', npm_config_dry_run: undefined }
  const missing = path.join(copy, 'no', 'such', 'dir')
  const bad = spawnSync('npm', ['pack', '--pack-destination', missing, '--ignore-scripts=false'], { cwd: copy, encoding: 'utf8', env })
  const stripped = fs.existsSync(path.join(copy, 'package.json.pack-backup')) && Buffer.compare(fs.readFileSync(path.join(copy, 'package.json')), original) !== 0
  expect(bad.status !== 0 && stripped, `[failed pack] a pack that fails after prepack (missing --pack-destination) leaves package.json stripped, with a backup (exit ${bad.status})`)
  const next = spawnSync('npm', ['pack', '--dry-run', '--ignore-scripts=false'], { cwd: copy, encoding: 'utf8', env })
  expect(next.status !== 0 && /was left by an earlier pack/.test(next.stderr + next.stdout), `[failed pack] the next npm pack refuses with the named message (exit ${next.status}: ${(next.stderr + next.stdout).split('\n').find((l) => /pack-manifest/.test(l))})`)
  const pub = spawnSync('npm', ['publish', '--dry-run', '--ignore-scripts=false'], { cwd: copy, encoding: 'utf8', env })
  expect(pub.status !== 0 && /was left by an earlier pack/.test(pub.stderr + pub.stdout), `[failed pack] npm publish --dry-run exits non-zero, at prepublishOnly, with the same message (exit ${pub.status})`)
  // the person compares and removes the backup: the manifest is whole again and a pack works
  fs.copyFileSync(path.join(copy, 'package.json.pack-backup'), path.join(copy, 'package.json'))
  fs.rmSync(path.join(copy, 'package.json.pack-backup'))
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-pack-fail-out-'))
  const good = spawnSync('npm', ['pack', '--pack-destination', out, '--ignore-scripts=false'], { cwd: copy, encoding: 'utf8', env })
  expect(good.status === 0 && Buffer.compare(fs.readFileSync(path.join(copy, 'package.json')), original) === 0, `[failed pack] after restoring the backup a pack works again, and leaves package.json as it was (exit ${good.status})`)
  fs.rmSync(copy, { recursive: true, force: true }); fs.rmSync(out, { recursive: true, force: true })
}

console.log(failures ? `\n✗ cli-contract-gaps: ${failures} failure(s)\n` : '\n✓ cli-contract-gaps: all checks passed\n')
process.exit(failures ? 1 : 0)
