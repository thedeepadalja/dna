#!/usr/bin/env node
/**
 * Issue #683 — `dna init`: identity (dna start), pre-commit hook (dna hook install), agent block
 * (dna agent-block) and a `.mcp.json` "dna" entry, then one line per step and what to commit.
 * Runs the real `bin/dna.mjs` in scratch projects, plus `runInit` / `mcpServerEntry` /
 * `addNestedMember` directly for what a child process cannot vary (where dna is installed).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { runInit } from '../core/init.mjs'
import { mcpServerEntry, isNpxRun } from '../core/invocation.mjs'
import { addNestedMember } from '../core/config-edit.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ninit (issue #683) — dna init sets dna up: identity, hook, agent block, .mcp.json')

const scratches = []
const scratch = (prefix) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-init-${prefix}-`))); scratches.push(d); return d }
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
// #687 — init checks that the hook and `dna mcp` find a dna to run: a `dna` on PATH stands for a global install
const FAKE_BIN = scratch('bin')
fs.writeFileSync(path.join(FAKE_BIN, 'dna'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(BIN)} "$@"\n`, { mode: 0o755 })
const ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: os.tmpdir(), PATH: `${FAKE_BIN}${path.delimiter}${process.env.PATH}` }
function dna(cwd, args) {
  try { return { code: 0, stdout: execFileSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', env: ENV, stdio: ['ignore', 'pipe', 'pipe'] }), stderr: '' } } catch (e) { return { code: e.status ?? 1, stdout: e.stdout?.toString() ?? '', stderr: e.stderr?.toString() ?? '' } }
}
const read = (p) => fs.readFileSync(p, 'utf8')
function project({ git: isGit = true } = {}) {
  const dir = scratch('p')
  fs.mkdirSync(path.join(dir, 'web'))
  fs.writeFileSync(path.join(dir, 'web/app.css'), ':root { --brand: #2f79da; }\n.a { color: var(--brand); padding: 8px; }\n')
  if (isGit) { git(dir, ['init', '-q']); git(dir, ['config', 'user.email', 't@example.com']); git(dir, ['config', 'user.name', 't']) }
  return dir
}
/** Every file under `dir` (links as links, `.git/objects` skipped) → its hash. */
function tree(dir) {
  const out = {}
  const walk = (d) => {
    for (const n of fs.readdirSync(d)) {
      const p = path.join(d, n)
      const rel = path.relative(dir, p)
      if (rel === path.join('.git', 'objects') || rel === path.join('.git', 'logs')) continue
      const st = fs.lstatSync(p)
      if (st.isSymbolicLink()) out[rel] = `link:${fs.readlinkSync(p)}`
      else if (st.isDirectory()) { out[`${rel}/`] = 'dir'; walk(p) }
      else out[rel] = `${crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex')}:${st.mode & 0o777}`
    }
  }
  walk(dir)
  return out
}
const sameTree = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const treeDiff = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).join(', ')
const stepOf = (r, id) => JSON.parse(r.stdout).steps.find((s) => s.id === id)

// ── 1. a fresh project, then a second run that changes nothing ──
{
  const dir = project()
  const r = dna(dir, ['init', '--yes'])
  expect(r.code === 0, '1: fresh project — exit 0', () => r.stderr + r.stdout)
  expect(fs.existsSync(path.join(dir, '.dna/identity.yaml')), '1: .dna/identity.yaml created')
  expect(read(path.join(dir, '.git/hooks/pre-commit')).includes('installed by `dna hook install`'), '1: the pre-commit hook installed')
  expect(read(path.join(dir, 'CLAUDE.md')).includes('<!-- dna:agent-instructions:start -->'), '1: the agent block written to CLAUDE.md')
  const mcp = JSON.parse(read(path.join(dir, '.mcp.json')))
  expect(mcp.mcpServers?.dna?.args?.includes('mcp'), '1: .mcp.json has a "dna" server running mcp', () => JSON.stringify(mcp))
  for (const id of ['identity', 'hook', 'agent', 'mcp']) expect(new RegExp(`^  ${id} +done — `, 'm').test(r.stdout), `1: summary line "${id} done"`, () => r.stdout)
  expect(/commit: .*\.dna\/identity\.yaml.*CLAUDE\.md.*\.mcp\.json/.test(r.stdout) && !/commit: .*\.git\//.test(r.stdout), '1: names the files to commit (not .git/hooks)', () => r.stdout.split('\n').find((l) => l.includes('commit')))
  const a = tree(dir)
  const r2 = dna(dir, ['init', '--yes'])
  expect(r2.code === 0, '1: second run — exit 0')
  expect(sameTree(a, tree(dir)), '1: second run changes no byte', () => treeDiff(a, tree(dir)))
  for (const id of ['identity', 'hook', 'agent', 'mcp']) expect(new RegExp(`^  ${id} +already set — `, 'm').test(r2.stdout), `1: second run "${id} already set"`, () => r2.stdout)
  expect(r2.stdout.includes('nothing new to commit'), '1: second run — nothing new to commit')
  const j = dna(dir, ['init', '--json'])
  let doc = null
  try { doc = JSON.parse(j.stdout) } catch {}
  expect(doc?.schema === 1 && doc.exitCode === 0 && doc.steps.length === 4 && doc.steps.every((s) => s.status === 'already set') && Array.isArray(doc.commit), '--json: one document on stdout, every step "already set"', () => j.stdout.slice(0, 300))
}

// ── 2. an existing identity is kept (and named when out of date) ──
{
  const dir = project()
  dna(dir, ['start', '--yes'])
  const id = path.join(dir, '.dna/identity.yaml')
  const before = read(id)
  fs.writeFileSync(path.join(dir, 'web/app.css'), ':root { --brand: #d0342c; }\n.a { color: var(--brand); padding: 8px; }\n')
  const r = dna(dir, ['init', '--yes'])
  expect(r.code === 0, '2: exit 0')
  expect(read(id) === before, '2: the existing identity is byte-identical (never --force)')
  expect(/identity +already set — \.dna\/identity\.yaml kept/.test(r.stdout), '2: identity "already set"', () => r.stdout)
  expect(r.stdout.includes('identity is out of date') && r.stdout.includes('dna start --force'), '2: the out-of-date line is printed', () => r.stdout)
}

// ── 3. existing hooks are preserved: plain .git/hooks, husky (.husky), core.hooksPath ──
{
  const dir = project()
  const hook = path.join(dir, '.git/hooks/pre-commit')
  const theirs = '#!/bin/sh\necho "their hook"\n'
  fs.writeFileSync(hook, theirs, { mode: 0o755 })
  const r = dna(dir, ['init', '--yes', '--json'])
  const s = stepOf(r, 'hook')
  expect(r.code === 0, '3a: plain hook — exit 0 (needs you is not a failure)', () => r.stderr)
  expect(read(hook) === theirs, '3a: the plain .git/hooks/pre-commit is byte-identical (no --force, no backup)')
  expect(!fs.readdirSync(path.dirname(hook)).some((n) => n.includes('dna-backup')), '3a: …and no backup copy was made')
  expect(s?.status === 'needs you' && s.command.startsWith('add this line to .git/hooks/pre-commit: ') && s.command.includes('dna check'), '3a: "needs you" with the exact line to add', () => JSON.stringify(s))
  fs.writeFileSync(path.join(dir, 'lefthook.yml'), 'pre-commit:\n  commands: {}\n')
  const l = stepOf(dna(dir, ['init', '--json']), 'hook')
  expect(l?.status === 'needs you' && l.command.includes('lefthook') && read(hook) === theirs, '3a: with a lefthook config, the step says to add the check there', () => JSON.stringify(l))
}
{
  const dir = project()
  fs.mkdirSync(path.join(dir, '.husky'))
  const file = path.join(dir, '.husky/pre-commit')
  const theirs = '#!/bin/sh\nnpx lint-staged\n'
  fs.writeFileSync(file, theirs, { mode: 0o755 })
  git(dir, ['config', 'core.hooksPath', '.husky'])
  const r = dna(dir, ['init', '--json'])
  const s = stepOf(r, 'hook')
  expect(r.code === 0 && read(file) === theirs, '3b: husky, no --yes — .husky/pre-commit byte-identical, exit 0')
  expect(s?.status === 'needs you' && s.command === 'dna hook install --force', '3b: …"needs you: dna hook install --force" (the marked block)', () => JSON.stringify(s))
  const y = dna(dir, ['init', '--yes'])
  const now = read(file)
  expect(y.code === 0 && now.startsWith(theirs) && now.includes('# >>> dna hook install >>>'), '3b: --yes appends dna\'s marked block; the husky lines are kept byte for byte', () => now)
  expect(/hook +done — /.test(y.stdout) && /commit: .*\.husky\/pre-commit/.test(y.stdout), '3b: …"done", and .husky/pre-commit is in the files to commit', () => y.stdout)
  const again = tree(dir)
  dna(dir, ['init', '--yes'])
  expect(sameTree(again, tree(dir)), '3b: a second run changes nothing', () => treeDiff(again, tree(dir)))
}
{
  const dir = project()
  fs.mkdirSync(path.join(dir, '.githooks'))
  const file = path.join(dir, '.githooks/pre-commit')
  const theirs = '#!/bin/sh\n./scripts/check.sh\n'
  fs.writeFileSync(file, theirs, { mode: 0o755 })
  git(dir, ['config', 'core.hooksPath', '.githooks'])
  const r = dna(dir, ['init', '--yes', '--strict'])
  const now = read(file)
  expect(r.code === 0 && now.startsWith(theirs) && now.includes('# >>> dna hook install >>>') && now.includes('commit blocked'), '3c: core.hooksPath — block appended (with --strict passed through), the original kept', () => now)
}

{
  // husky 9: core.hooksPath .husky/_ (generated, gitignored with `*`); its stubs are never written
  const dir = project()
  fs.mkdirSync(path.join(dir, '.husky/_'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.husky/_/.gitignore'), '*\n')
  fs.writeFileSync(path.join(dir, '.husky/_/pre-commit'), '#!/bin/sh\n. "$(dirname "$0")/h"\n', { mode: 0o755 })
  fs.writeFileSync(path.join(dir, '.husky/pre-commit'), '#!/bin/sh\nnpx lint-staged\n', { mode: 0o755 })
  git(dir, ['config', 'core.hooksPath', '.husky/_'])
  const before = tree(dir)
  for (const args of [['--dry-run'], [], ['--yes']]) {
    const r = dna(dir, ['init', ...args, '--json'])
    const s = stepOf(r, 'hook')
    expect(r.code === 0 && s?.status === 'needs you' && s.command.startsWith('add this line to .husky/pre-commit: ') && s.command.includes('dna check --only=lint,cn'), `3d: husky 9 (.husky/_ ignored), ${args.join(' ') || 'no flag'} — "needs you: add this line to .husky/pre-commit: <line>"`, () => JSON.stringify(s))
  }
  expect(read(path.join(dir, '.husky/_/pre-commit')).includes('/h"') && read(path.join(dir, '.husky/pre-commit')) === '#!/bin/sh\nnpx lint-staged\n', '3d: …neither husky file is written')
  const changed = treeDiff(before, tree(dir)).split(', ').filter((k) => k && k.includes('husky'))
  expect(changed.length === 0, '3d: …nothing under .husky changed', () => changed.join(', '))
}

// ── 2b. an existing identity, a theme config that fails to import: named, as dna check names it ──
{
  const dir = project()
  dna(dir, ['start', '--yes'])
  fs.writeFileSync(path.join(dir, 'tailwind.config.mjs'), "import x from 'not-installed-plugin'\nexport default { theme: { colors: x } }\n")
  const cfg = JSON.parse(read(path.join(dir, 'ds-lint.config.json')))
  cfg.tokenSources = [...(cfg.tokenSources ?? []), 'tailwind.config.mjs']
  fs.writeFileSync(path.join(dir, 'ds-lint.config.json'), JSON.stringify(cfg, null, 2) + '\n')
  const r = dna(dir, ['init', '--yes'])
  const all = r.stdout + r.stderr
  expect(r.code === 0 && all.includes('⚠ config-load-error: tailwind.config.mjs') && all.includes('not-installed-plugin'), '2b: the theme config that failed to import is named (config-load-error)', () => all.split('\n').filter((l) => l.includes('config')).join(' | '))
}

// ── 4. .mcp.json: other servers kept, an unparseable file never rewritten ──
{
  const dir = project()
  const file = path.join(dir, '.mcp.json')
  const theirs = '{\n    "mcpServers": {\n        "other": { "command": "other-server", "args": ["--x"] }\n    },\n    "extra": true\n}\n'
  fs.writeFileSync(file, theirs)
  const r = dna(dir, ['init', '--yes'])
  const now = read(file)
  const parsed = JSON.parse(now)
  expect(r.code === 0 && parsed.mcpServers.other.command === 'other-server' && parsed.extra === true && parsed.mcpServers.dna?.args?.includes('mcp'), '4a: "dna" added beside the other server; other keys kept', () => now)
  expect(now.startsWith('{\n    "mcpServers": {\n        "other": { "command": "other-server", "args": ["--x"] },\n        "dna": ') && now.endsWith('    "extra": true\n}\n'), '4a: …in the file\'s own formatting (4-space indent, the other lines untouched)', () => now)
  const before = read(file)
  dna(dir, ['init', '--yes'])
  expect(read(file) === before, '4a: a second run leaves it as it is')
}
{
  const dir = project()
  const file = path.join(dir, '.mcp.json')
  const theirs = '{ "mcpServers": { "other": {} }, }\n'
  fs.writeFileSync(file, theirs)
  const r = dna(dir, ['init', '--yes'])
  expect(r.code === 0 && read(file) === theirs, '4b: unparseable .mcp.json is byte-identical, exit 0')
  expect(/mcp +needs you: add "dna": /.test(r.stdout) && r.stdout.includes('"mcpServers": {') && r.stdout.includes('not valid JSON'), '4b: …"needs you", the reason and the snippet printed', () => r.stdout)
}
{
  const dir = project()
  const file = path.join(dir, '.mcp.json')
  const theirs = '{"mcpServers":{"design":{"command":"npx","args":["dna","mcp"]}}}'
  fs.writeFileSync(file, theirs)
  const r = dna(dir, ['init', '--yes', '--json'])
  expect(read(file) === theirs && stepOf(r, 'mcp')?.status === 'already set', '4c: another key that already runs dna mcp — "already set", nothing added')
}
{
  const r = addNestedMember('{"a": 1}', ['mcpServers', 'dna'], { command: 'dna', args: ['mcp'] })
  expect(r.text === '{"a": 1, "mcpServers": {"dna": {"command": "dna", "args": ["mcp"]}}}', '4d: addNestedMember keeps a one-line file one-line', () => r.text)
  expect(addNestedMember('{"mcpServers": {"dna": 1}}', ['mcpServers', 'dna'], {}).problem?.kind === 'exists', '4d: addNestedMember never replaces an existing key')
  expect(addNestedMember('{"mcpServers": []}', ['mcpServers', 'dna'], {}).problem?.kind === 'not-object', '4d: addNestedMember refuses a path through a non-object')
  const crlf = addNestedMember('{\r\n\t"x": 1\r\n}\r\n', ['mcpServers', 'dna'], { command: 'dna' })
  expect(crlf.text === '{\r\n\t"x": 1,\r\n\t"mcpServers": {\r\n\t\t"dna": {\r\n\t\t\t"command": "dna"\r\n\t\t}\r\n\t}\r\n}\r\n', '4d: CRLF and tab indentation kept', () => JSON.stringify(crlf.text))
}

// ── 5. the invocation written into .mcp.json: local, global, npx ──
{
  const P = '/home/u/app'
  expect(JSON.stringify(mcpServerEntry(P, `${P}/node_modules/@calibrate-ds/dna`)) === '{"command":"npx","args":["--no","@calibrate-ds/dna","mcp"]}', '5: local install → npx --no @calibrate-ds/dna mcp (the full name, never fetched)')
  expect(JSON.stringify(mcpServerEntry(P, '/usr/local/lib/node_modules/@calibrate-ds/dna')) === '{"command":"dna","args":["mcp"]}', '5: global install → dna mcp')
  expect(JSON.stringify(mcpServerEntry(P, '/home/u/.npm/_npx/0a1b2c/node_modules/@calibrate-ds/dna', '1.2.3')) === '{"command":"npx","args":["-y","@calibrate-ds/dna@1.2.3","mcp"]}', '5: npx run → npx -y @calibrate-ds/dna@<exact version> mcp')
  const own = JSON.parse(read(path.join(__dirname, '../package.json'))).version
  expect(mcpServerEntry(P, '/home/u/.npm/_npx/0a1b2c/node_modules/@calibrate-ds/dna').args[1] === `@calibrate-ds/dna@${own}`, `5: …pinned to this dna's own version (${own}) by default`)
  expect(!isNpxRun('/home/u/_npx-notes/dna') && isNpxRun('/home/u/.npm/_npx/0a/node_modules/@calibrate-ds/dna'), '5: isNpxRun reads the npx cache layout only')
  const quiet = { log: () => {}, error: () => {} }
  for (const [name, pkgDir, want] of [
    ['local', (d) => path.join(d, 'node_modules/@calibrate-ds/dna'), ['npx', '--no', '@calibrate-ds/dna', 'mcp']],
    ['global', () => '/usr/local/lib/node_modules/@calibrate-ds/dna', ['dna', 'mcp']],
    ['npx', () => path.join(os.tmpdir(), '.npm/_npx/ab12/node_modules/@calibrate-ds/dna'), ['npx', '-y', `@calibrate-ds/dna@${own}`, 'mcp']],
  ]) {
    const dir = project({ git: false })
    fs.mkdirSync(path.join(dir, '.dna'))
    fs.writeFileSync(path.join(dir, '.dna/identity.yaml'), 'palette: {}\n')
    const r = await runInit({ root: dir, pkgDir: pkgDir(dir), env: ENV, pnp: undefined, ...quiet })
    const e = JSON.parse(read(path.join(dir, '.mcp.json'))).mcpServers.dna
    expect(r.code === 0 && JSON.stringify([e.command, ...e.args]) === JSON.stringify(want), `5: runInit, ${name} dna → .mcp.json runs ${want.join(' ')}`, () => JSON.stringify(e))
  }
}

// ── 6. --dry-run writes nothing ──
{
  const dir = project()
  fs.writeFileSync(path.join(dir, '.mcp.json'), '{"mcpServers": {}}\n')
  const a = tree(dir)
  const r = dna(dir, ['init', '--dry-run', '--yes'])
  expect(r.code === 0, '6: --dry-run — exit 0', () => r.stderr)
  expect(sameTree(a, tree(dir)), '6: --dry-run writes nothing', () => treeDiff(a, tree(dir)))
  for (const id of ['identity', 'hook', 'agent', 'mcp']) expect(new RegExp(`^  ${id} +would do — `, 'm').test(r.stdout), `6: plan line "${id} would do"`, () => r.stdout)
  expect(r.stdout.includes('nothing was written'), '6: says nothing was written')
  const j = dna(dir, ['init', '--dry-run', '--json'])
  expect(JSON.parse(j.stdout).dryRun === true && sameTree(a, tree(dir)), '6: --dry-run --json — the plan as JSON, still nothing written')
}

// ── 7. not a git repository ──
{
  const dir = project({ git: false })
  const r = dna(dir, ['init', '--yes'])
  expect(r.code === 0, '7: not a git repository — exit 0', () => r.stderr)
  expect(/hook +needs you: git init — /.test(r.stdout), '7: hook "needs you: git init"', () => r.stdout)
  expect(/identity +done/.test(r.stdout) && /agent +done/.test(r.stdout) && /mcp +done/.test(r.stdout), '7: identity, agent and mcp are done', () => r.stdout)
  expect(!fs.existsSync(path.join(dir, '.git')), '7: no repository is created')
}

// ── 8. symlink refusal for each written file ──
{
  const outside = scratch('outside')
  const target = path.join(outside, 'target.txt')
  const cases = [
    ['CLAUDE.md', 'agent'],
    ['.mcp.json', 'mcp'],
    ['.git/hooks/pre-commit', 'hook'],
  ]
  for (const [rel, id] of cases) {
    fs.writeFileSync(target, 'outside\n')
    const dir = project()
    fs.symlinkSync(target, path.join(dir, rel))
    const r = dna(dir, ['init', '--yes', '--json'])
    const s = stepOf(r, id)
    expect(r.code === 1 && s?.status === 'refused', `8: ${rel} a link outside the project — "${id}" refused, exit 1`, () => `${r.code} ${JSON.stringify(s)} ${r.stderr.slice(-300)}`)
    expect(read(target) === 'outside\n', `8: …the file outside is untouched (${rel})`)
  }
  {
    const dir = project()
    const out = path.join(outside, 'dna-dir')
    fs.mkdirSync(out, { recursive: true })
    fs.symlinkSync(out, path.join(dir, '.dna'))
    const r = dna(dir, ['init', '--yes', '--json'])
    const s = stepOf(r, 'identity')
    expect(r.code === 1 && (s?.status === 'error' || s?.status === 'refused') && fs.readdirSync(out).length === 0, '8: .dna a link outside the project — identity refused, nothing written there, exit 1', () => `${r.code} ${JSON.stringify(s)}`)
  }
  {
    // a link inside the project is followed, as agent-block does (#685: the one link allowed) (CLAUDE.md -> AGENTS.md)
    const dir = project()
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# agents\n')
    fs.symlinkSync('AGENTS.md', path.join(dir, 'CLAUDE.md'))
    const r = dna(dir, ['init', '--yes'])
    expect(r.code === 0 && read(path.join(dir, 'AGENTS.md')).includes('dna:agent-instructions:start') && fs.lstatSync(path.join(dir, 'CLAUDE.md')).isSymbolicLink(), '8: CLAUDE.md -> AGENTS.md inside the project — written into AGENTS.md, the link kept')
  }
}

// ── help ──
{
  const h = dna(os.tmpdir(), ['init', '--help'])
  expect(h.code === 0 && h.stdout.startsWith('  dna init [--yes] [--dry-run]'), 'help: dna init --help prints its usage')
}

for (const d of scratches) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `\n${failures} failure(s)\n` : '\n✓ init: all checks passed\n')
process.exit(failures ? 1 : 0)
