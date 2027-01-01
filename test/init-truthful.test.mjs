#!/usr/bin/env node
/**
 * Issue #687 — `dna init` says `done` only when the next commit is checked. A step that would not
 * work is `needs you: <exact command>`:
 *   1. an npx run (and pnpm dlx / bun x / yarn dlx): the hook finds no dna → the install command
 *      for the project's package manager; `.mcp.json` gets the pinned npx entry, never `dna mcp`;
 *   2. no terminal: nothing outside .dna/ is changed → `dna init --yes`, which now makes the
 *      changes over an existing identity; 0 files in scope is never `done`;
 *   3. a workspace package: the hook block also looks in each directory above the package (a real
 *      commit runs the dna hoisted to the top);
 *   4. Yarn Plug'n'Play: `yarn dna mcp`, `yarn dna …`, and the hook is `needs you`;
 *   5. one-run paths (pnpm dlx, bun x, yarn dlx) are told apart from a global install;
 *   6. the agent block's commands are the project's invocation, never a bare `npx dna`;
 *   and an existing `dna mcp` entry with no dna on PATH is `needs you`.
 * `runInit` is called directly where a child process cannot vary how dna is installed (`pkgDir`,
 * `env`, `pnp`); the real `bin/dna.mjs` runs the no-terminal and workspace journeys.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync, spawnSync } from 'node:child_process'
import { runInit, dnaOnPath, installCommand, PNP_HOOK_FIX } from '../core/init.mjs'
import { installKind, isOneOffRun, mcpServerEntry, dnaInvocation, agentInvocation, runnable, pnpFileOf, LOCAL_PREFIX, PNP_PREFIX } from '../core/invocation.mjs'
import { agentInstructionsBlock, MARKER_START } from '../core/agent-instructions.mjs'
import { abovePath, MISSING_NOTICE } from '../core/hook.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')
const OWN = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version
const WIN = process.platform === 'win32'
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ninit-truthful (issue #687) — dna init says done only when the next commit is checked')

const scratches = []
const scratch = (prefix) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-687-${prefix}-`))); scratches.push(d); return d }
const SYS_PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(path.delimiter)
const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: os.tmpdir(), PATH: `${path.dirname(process.execPath)}${path.delimiter}${SYS_PATH}` }
const git = (cwd, args, env = gitEnv) => execFileSync('git', args, { cwd, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] })
const read = (p) => fs.readFileSync(p, 'utf8')
const write = (root, rel, text, mode) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text, mode ? { mode } : undefined) }
/** An executable `dna` in `dir` that prints `marker` (or runs the real dna). */
const fakeDna = (dir, marker) => write(dir, 'dna', marker ? `#!/bin/sh\necho "${marker}" >&2\nexit 0\n` : `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(BIN)} "$@"\n`, 0o755)
const NO_DNA_ENV = { PATH: SYS_PATH }
function project({ isGit = true, files = { 'web/app.css': ':root { --brand: #2f79da; }\n.a { color: var(--brand); padding: 8px; }\n' }, pkg = { name: 'app', private: true } } = {}) {
  const dir = scratch('p')
  for (const [rel, text] of Object.entries(files)) write(dir, rel, text)
  if (pkg) write(dir, 'package.json', `${JSON.stringify(pkg, null, 2)}\n`)
  if (isGit) { git(dir, ['init', '-q']); git(dir, ['config', 'user.email', 't@example.com']); git(dir, ['config', 'user.name', 't']) }
  return dir
}
/** runInit with its own and dna start's console lines kept out of the test's output. */
async function init(opts) {
  const lines = []
  const keep = { log: console.log, error: console.error }
  console.log = (...a) => lines.push(a.join(' ')); console.error = (...a) => lines.push(a.join(' '))
  try { return { ...(await runInit({ log: console.log, error: console.error, pnp: undefined, ...opts })), out: lines.join('\n') } } finally { Object.assign(console, keep) }
}
const step = (r, id) => r.steps.find((s) => s.id === id)
const show = (s) => () => JSON.stringify(s)
// a CLI run: no terminal (stdin ignored), PATH as given
function dna(cwd, args, env) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', env: { ...gitEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}
const jsonOf = (r) => { try { return JSON.parse(r.stdout) } catch { return null } }
const BARE_NPX = /\bnpx (?:--no |-y )?dna\b/

// ── 1. an npx run: the hook finds no dna, the install command for the project's package manager ──
{
  const dir = project()
  const cache = scratch('npxcache')
  const pkgDir = path.join(cache, '_npx/0a1b/node_modules/@calibrate-ds/dna')
  // npx puts its own copy's bin on PATH for the run: that one is gone at the next commit
  const npxBin = path.join(cache, '_npx/0a1b/node_modules/.bin')
  fakeDna(npxBin)
  const env = { PATH: `${npxBin}${path.delimiter}${SYS_PATH}` }
  const r = await init({ root: dir, yes: true, pkgDir, env })
  const h = step(r, 'hook'), m = step(r, 'mcp')
  expect(r.code === 0 && h.status === 'needs you' && h.command === 'npm i -D @calibrate-ds/dna', '1: npx run — hook "needs you: npm i -D @calibrate-ds/dna" (exit 0)', show(h))
  expect(h.detail.includes(MISSING_NOTICE) && h.detail.includes('fetched for this one run'), '1: …the detail says commits go through unchecked, and why', show(h))
  expect(fs.existsSync(path.join(dir, '.git/hooks/pre-commit')), '1: …the hook itself is written (it works once dna is installed)')
  const e = JSON.parse(read(path.join(dir, '.mcp.json'))).mcpServers.dna
  expect(m.status === 'done' && JSON.stringify([e.command, ...e.args]) === JSON.stringify(['npx', '-y', `@calibrate-ds/dna@${OWN}`, 'mcp']), '1: ….mcp.json gets the pinned npx entry, and the mcp step is done', () => JSON.stringify([m, e]))
  const block = read(path.join(dir, 'CLAUDE.md'))
  expect(block.includes(`\`${LOCAL_PREFIX} resolve <value>\``) && block.includes(`\`${LOCAL_PREFIX} start --force\``) && !/`dna (?:resolve|allow|start|hook)/.test(block) && !BARE_NPX.test(block), '1: …the agent block runs dna as the project will (npx --no @calibrate-ds/dna), never bare', () => block)
  // installed: the next run finds it
  fakeDna(path.join(dir, 'node_modules/.bin'))
  const r2 = await init({ root: dir, yes: true, pkgDir, env })
  expect(step(r2, 'hook').status === 'already set', '1: with ./node_modules/.bin/dna installed, the next init says "already set"', show(step(r2, 'hook')))
  // strict: the detail says commits are blocked
  const s = project()
  const rs = await init({ root: s, yes: true, strict: true, pkgDir, env })
  expect(step(rs, 'hook').status === 'needs you' && step(rs, 'hook').detail.includes('every commit is blocked'), '1: --strict — "needs you", commits blocked', show(step(rs, 'hook')))
  // the package manager's own install command
  for (const [name, files, pkg, want] of [
    ['pnpm-lock.yaml', { 'pnpm-lock.yaml': '' }, undefined, 'pnpm add -D @calibrate-ds/dna'],
    ['a pnpm workspace root', { 'pnpm-lock.yaml': '', 'pnpm-workspace.yaml': 'packages: []\n' }, undefined, 'pnpm add -D -w @calibrate-ds/dna'],
    ['yarn.lock', { 'yarn.lock': '' }, undefined, 'yarn add -D @calibrate-ds/dna'],
    ['bun.lock', { 'bun.lock': '' }, undefined, 'bun add -d @calibrate-ds/dna'],
    ['packageManager yarn@4 (before any lockfile)', { 'package-lock.json': '{}' }, { name: 'x', packageManager: 'yarn@4.5.0' }, 'yarn add -D @calibrate-ds/dna'],
    ['package-lock.json', { 'package-lock.json': '{}' }, undefined, 'npm i -D @calibrate-ds/dna'],
  ]) {
    const d = project({ isGit: false, files: { 'web/a.css': '.a{}\n', ...files }, pkg: pkg ?? { name: 'x' } })
    expect(installCommand(d, d) === want, `1: ${name} → ${want}`, () => installCommand(d, d))
  }
  // dry run: said, nothing written
  const dr = project()
  const before = fs.readdirSync(dr).sort().join(',')
  const rd = await init({ root: dr, dryRun: true, pkgDir, env })
  expect(step(rd, 'hook').status === 'would do' && step(rd, 'hook').detail.includes('would find no dna') && step(rd, 'hook').detail.includes('npm i -D @calibrate-ds/dna') && fs.readdirSync(dr).sort().join(',') === before, '1: --dry-run says the hook would find no dna, writes nothing', show(step(rd, 'hook')))
}

// ── 1b. dnaOnPath: a package manager's one-run PATH entries never count ──
{
  const base = scratch('path')
  const dirs = ['a/node_modules/.bin', 'c/_npx/x', 'd/dlx/h/1', 'e/bunx-501-dna', 'f/xfs-abc', 'g/dlx-123']
  for (const d of dirs) fakeDna(path.join(base, d))
  const env = { PATH: [...dirs.map((d) => path.join(base, d)), 'relative/bin', SYS_PATH].join(path.delimiter) }
  expect(dnaOnPath(env) === null, '1b: node_modules/.bin, _npx, dlx, bunx-, xfs- and relative PATH entries are not a dna on PATH', () => dnaOnPath(env))
  fakeDna(path.join(base, 'global/bin'))
  write(base, 'noexec/dna', '#!/bin/sh\n', 0o644)
  expect(dnaOnPath({ PATH: [path.join(base, 'noexec'), path.join(base, 'global/bin')].join(path.delimiter) }) === path.join(base, 'global/bin/dna') || WIN, '1b: a global bin dir counts; a file that cannot run does not', () => dnaOnPath({ PATH: path.join(base, 'global/bin') }))
}

// ── 2. no terminal: nothing outside .dna/ changed → "dna init --yes", which makes the changes ──
{
  const fake = scratch('bin'); fakeDna(fake)
  const env = { PATH: `${fake}${path.delimiter}${SYS_PATH}` }
  // a Next app: no src/, so dna's built-in includePaths: [src] reads nothing
  const dir = project({ files: { 'app/page.tsx': 'export default function P() { return <div className="a" /> }\n', 'components/Button.module.css': ':root { --brand: #2f79da; }\n.b { color: var(--brand); padding: 8px; }\n' } })
  const r = dna(dir, ['init', '--json'], env)
  const doc = jsonOf(r)
  const id = doc?.steps.find((s) => s.id === 'identity')
  expect(r.code === 0 && id?.status === 'needs you' && id.command === 'dna init --yes', '2: Next app, no terminal — identity "needs you: dna init --yes", never "done"', () => `${r.code} ${JSON.stringify(id)} ${r.stderr.slice(-400)}`)
  expect(id?.detail.includes('no file is in scope'), '2: …the detail says no file is in scope', () => id?.detail)
  expect(fs.existsSync(path.join(dir, '.dna/identity.yaml')) && !fs.existsSync(path.join(dir, 'ds-lint.config.json')) && !fs.existsSync(path.join(dir, '.gitignore')), '2: …the identity is written; nothing outside .dna/ (no terminal, no --yes)')
  const y = jsonOf(dna(dir, ['init', '--yes', '--json'], env))
  const yi = y?.steps.find((s) => s.id === 'identity')
  expect(yi?.status === 'done' && fs.existsSync(path.join(dir, 'ds-lint.config.json')) && read(path.join(dir, '.gitignore')).includes('.dna/log.jsonl'), '2: dna init --yes over that identity writes the starter config and the .gitignore lines — "done"', () => JSON.stringify(yi))
  const cfg = JSON.parse(read(path.join(dir, 'ds-lint.config.json')))
  expect(cfg.includePaths?.includes('components') && cfg.includePaths?.includes('app'), '2: …the starter config names the folders found here', () => JSON.stringify(cfg.includePaths))
  expect(fs.readFileSync(path.join(dir, '.dna/identity.yaml'), 'utf8').length > 0, '2: …the identity is kept (never re-extracted)')
  const again = jsonOf(dna(dir, ['init', '--json'], env))
  expect(again?.steps.find((s) => s.id === 'identity')?.status === 'already set', '2: a third run (no terminal) — "already set"', () => JSON.stringify(again?.steps))
  // .dna/log.jsonl is not committed after the --yes run
  git(dir, ['add', '-A'])
  expect(!git(dir, ['diff', '--cached', '--name-only']).split('\n').includes('.dna/log.jsonl'), '2: ….dna/log.jsonl is ignored (git add -A leaves it out)')
}
{
  // a project with src/ (in scope), no terminal: the .gitignore and starter config are still unmade → needs you
  const fake = scratch('bin'); fakeDna(fake)
  const env = { PATH: `${fake}${path.delimiter}${SYS_PATH}` }
  const dir = project({ files: { 'src/app.css': ':root { --brand: #2f79da; }\n.a { color: var(--brand); padding: 8px; }\n' } }) // generic-ok: a fixture with dna's built-in includePaths folder (src/), the case under test
  const id = jsonOf(dna(dir, ['init', '--json'], env))?.steps.find((s) => s.id === 'identity')
  expect(id?.status === 'needs you' && id.command === 'dna init --yes' && /not changed: .*\.gitignore/.test(id.detail) && /not an interactive terminal/.test(id.detail), '2: src/ project, no terminal — "needs you: dna init --yes", naming the files not changed', () => JSON.stringify(id))
}
{
  // a config whose includePaths match nothing: the command names the key to edit
  const fake = scratch('bin'); fakeDna(fake)
  const env = { PATH: `${fake}${path.delimiter}${SYS_PATH}` }
  const dir = project()
  dna(dir, ['start', '--yes'], env)
  write(dir, 'ds-lint.config.json', `${JSON.stringify({ ...JSON.parse(read(path.join(dir, 'ds-lint.config.json'))), includePaths: ['nowhere'] }, null, 2)}\n`)
  const id = jsonOf(dna(dir, ['init', '--yes', '--json'], env))?.steps.find((s) => s.id === 'identity')
  expect(id?.status === 'needs you' && id.command.includes('"includePaths" of ds-lint.config.json'), '2: includePaths that match nothing — "needs you" naming includePaths', () => JSON.stringify(id))
}

// ── 3. a workspace package: the block looks in each directory above it; a real commit runs the hoisted dna ──
if (!WIN) {
  const top = project({ files: { 'packages/web/src/app.css': ':root { --brand: #2f79da; }\n.a { color: var(--brand); padding: 8px; }\n', 'package-lock.json': '{}' }, pkg: { name: 'mono', private: true, workspaces: ['packages/*'] } })
  write(top, 'packages/web/package.json', '{ "name": "web" }\n')
  const web = path.join(top, 'packages/web')
  write(top, '.gitignore', 'node_modules/\n')
  git(top, ['add', '-A']); git(top, ['commit', '-q', '-m', 'base'])
  // no dna anywhere: the package's hook finds none → the install command
  dna(web, ['start', '--yes'], NO_DNA_ENV)
  const r0 = jsonOf(dna(web, ['init', '--yes', '--json'], NO_DNA_ENV))
  const h0 = r0?.steps.find((s) => s.id === 'hook')
  expect(h0?.status === 'needs you' && h0.command === 'npm i -D @calibrate-ds/dna' && h0.detail.includes('in this package or above it'), '3: workspace package, dna installed nowhere — hook "needs you: npm i -D @calibrate-ds/dna"', () => JSON.stringify(h0))
  const hookFile = path.join(top, '.git/hooks/pre-commit')
  const text = read(hookFile)
  expect(text.includes(`(cd 'packages/web' && unset GIT_DIR GIT_WORK_TREE && ${abovePath('packages/web')} && if [ -x ./node_modules/.bin/dna ]`) && abovePath('packages/web') === 'PATH="$PWD/../node_modules/.bin:$PWD/../../node_modules/.bin:$PATH"', '3: …the package\'s line puts each directory above it on PATH', () => text)
  // hoisted to the top: found, and a real commit runs it
  write(top, 'node_modules/.bin/dna', '#!/bin/sh\necho "HOISTED DNA RAN in $(basename "$PWD")" >&2\nexit 0\n', 0o755)
  const r1 = jsonOf(dna(web, ['init', '--yes', '--json'], NO_DNA_ENV))
  expect(r1?.steps.find((s) => s.id === 'hook')?.status === 'already set', '3: dna hoisted to the top\'s node_modules/.bin — hook "already set"', () => JSON.stringify(r1?.steps.find((s) => s.id === 'hook')))
  write(top, 'packages/web/src/app.css', ':root { --brand: #2f79da; }\n.a { color: var(--brand); padding: 12px; }\n')
  git(top, ['add', '-A'])
  const c = spawnSync('git', ['commit', '-m', 'change'], { cwd: top, encoding: 'utf8', env: { ...gitEnv, PATH: SYS_PATH } })
  expect(c.status === 0 && c.stderr.includes('HOISTED DNA RAN in web') && !c.stderr.includes(MISSING_NOTICE), '3: …a real commit runs the hoisted dna, in the package', () => `${c.status} ${c.stderr}`)
  // the line dna wrote before #687 is dna's, outdated, and replaced by init --yes (one block)
  const old = text.replace(`${abovePath('packages/web')} && `, '')
  fs.writeFileSync(hookFile, old, { mode: 0o755 })
  const r2 = jsonOf(dna(web, ['init', '--yes', '--json'], NO_DNA_ENV))
  const now = read(hookFile)
  expect(r2?.steps.find((s) => s.id === 'hook')?.status === 'done' && now.includes(abovePath('packages/web')) && now.split('# >>> dna hook install (packages/web)').length === 2, '3: the pre-#687 package line is rewritten by dna init --yes, one block', () => `${JSON.stringify(r2?.steps.find((s) => s.id === 'hook'))}\n${now}`)
  const doctor = dna(web, ['doctor', '--json'], NO_DNA_ENV)
  fs.writeFileSync(hookFile, old, { mode: 0o755 })
  const d2 = jsonOf(dna(web, ['doctor', '--json'], NO_DNA_ENV))?.checks.find((x) => x.id === 'hook')
  expect(jsonOf(doctor)?.checks.find((x) => x.id === 'hook')?.status === 'ok' && d2?.status === 'warn' && /outdated/.test(d2.detail), '3: doctor — the current block ok, the pre-#687 one outdated', () => JSON.stringify(d2))
}

// ── 4. Yarn Plug'n'Play: yarn dna, and the hook is "needs you" ──
{
  const dir = project({ pkg: { name: 'app', packageManager: 'yarn@4.5.0', devDependencies: { '@calibrate-ds/dna': '*' } } })
  write(dir, '.pnp.cjs', '/* pnp */\n')
  const home = scratch('home')
  const pkgDir = path.join(home, '.yarn/berry/cache/@calibrate-ds-dna-npm-0.2.42-abc-10c0.zip/node_modules/@calibrate-ds/dna')
  const env = { PATH: SYS_PATH, NODE_OPTIONS: `--require ${path.join(dir, '.pnp.cjs')} --experimental-loader ${path.join(dir, '.pnp.loader.mjs')}` }
  expect(installKind(dir, pkgDir, { env }) === 'pnp', '4: NODE_OPTIONS requiring the project\'s .pnp.cjs → pnp')
  expect(installKind(path.join(dir, 'web'), pkgDir, { env }) === 'pnp', '4: …from a directory below it too')
  expect(installKind(dir, pkgDir, { env: {}, pnp: '3' }) === 'pnp', '4: the PnP runtime (process.versions.pnp) and a .pnp.cjs in the project → pnp')
  expect(dnaInvocation(dir, pkgDir, { env }) === PNP_PREFIX && runnable('run `dna check --audit`', dir, pkgDir, { env }) === 'run `yarn dna check --audit`', '4: printed commands are yarn dna …', () => runnable('run `dna check --audit`', dir, pkgDir, { env }))
  expect(runnable('needs you: dna init --yes — x', dir, pkgDir, { env }) === 'needs you: yarn dna init --yes — x', '4: …init\'s "needs you: dna init --yes" too', () => runnable('needs you: dna init --yes — x', dir, pkgDir, { env }))
  const r = await init({ root: dir, yes: true, pkgDir, env })
  const e = JSON.parse(read(path.join(dir, '.mcp.json'))).mcpServers.dna
  expect(JSON.stringify([e.command, ...e.args]) === '["yarn","dna","mcp"]' && step(r, 'mcp').status === 'done', '4: .mcp.json runs yarn dna mcp', () => JSON.stringify(e))
  expect(step(r, 'hook').status === 'needs you' && step(r, 'hook').command === PNP_HOOK_FIX && step(r, 'hook').detail.includes("Plug'n'Play"), `4: hook "needs you: ${PNP_HOOK_FIX}"`, show(step(r, 'hook')))
  const block = read(path.join(dir, 'CLAUDE.md'))
  expect(block.includes('`yarn dna resolve <value>`') && block.includes('`yarn dna allow family <name>`') && !/(?<!yarn )`?dna (?:resolve|allow|start|hook) /.test(block.replace(/`yarn dna /g, '')), '4: the agent block runs yarn dna …', () => block)
  // yarn dlx: Plug'n'Play from a project of its own → a one-run copy
  const tmpProj = scratch('xfs-dlx')
  write(tmpProj, '.pnp.cjs', '')
  expect(installKind(dir, pkgDir, { env: { NODE_OPTIONS: `--require "${path.join(tmpProj, '.pnp.cjs')}"` } }) === 'one-off', '4: yarn dlx (a .pnp.cjs that is not the project\'s) → one-off')
  expect(installKind(project({ isGit: false }), pkgDir, { env: {}, pnp: '3' }) === 'one-off', '4: the PnP runtime and no .pnp.cjs in the project → one-off')
  expect(pnpFileOf({ NODE_OPTIONS: '--max-old-space-size=4096 -r /a b/.pnp.cjs' }) === null && pnpFileOf({ NODE_OPTIONS: "--require='/a b/.pnp.cjs'" }) === '/a b/.pnp.cjs', '4: pnpFileOf reads --require <file>, quoted or not')
  expect(runnable('`yarn dna allow family red` and `dna check --audit`', '/home/u/app', '/home/u/app/node_modules/@calibrate-ds/dna', { env: {} }) === `\`yarn dna allow family red\` and \`${LOCAL_PREFIX} check --audit\``, '4: a yarn dna command is never rewritten again')
}

// ── 5. one-run copies: pnpm dlx, bun x, yarn dlx — never taken for a global install ──
{
  const P = '/home/u/app'
  for (const [name, p] of [
    ['pnpm dlx', '/home/u/Library/Caches/pnpm/dlx/abc123/19a-77/node_modules/.pnpm/@calibrate-ds+dna@0.2.42/node_modules/@calibrate-ds/dna'],
    ['older pnpm dlx', '/tmp/dlx-4242/node_modules/.pnpm/@calibrate-ds+dna@0.2.42/node_modules/@calibrate-ds/dna'],
    ['bun x', '/tmp/bunx-501-@calibrate-ds/dna@latest/node_modules/@calibrate-ds/dna'],
    ['npx', '/home/u/.npm/_npx/0a1b/node_modules/@calibrate-ds/dna'],
  ]) {
    const entry = mcpServerEntry(P, p, '1.2.3', { env: {} })
    expect(isOneOffRun(p) && installKind(P, p, { env: {} }) === 'one-off' && JSON.stringify(entry) === '{"command":"npx","args":["-y","@calibrate-ds/dna@1.2.3","mcp"]}', `5: ${name} → one-off, .mcp.json pinned npx (never dna mcp)`, () => JSON.stringify(entry))
  }
  for (const p of ['/usr/local/lib/node_modules/@calibrate-ds/dna', '/home/u/dlx-notes/lib/node_modules/@calibrate-ds/dna', '/home/u/.nvm/versions/node/v22/lib/node_modules/@calibrate-ds/dna']) {
    expect(!isOneOffRun(p) && installKind(P, p, { env: {} }) === 'global', `5: ${p} → global`)
  }
  expect(installKind(P, `${P}/node_modules/@calibrate-ds/dna`, { env: { NODE_OPTIONS: '--require /x/.pnp.cjs' } }) === 'local', '5: a local install stays local whatever NODE_OPTIONS says')
  // runInit with a pnpm dlx copy: the hook needs an install, the mcp entry is pinned
  const dir = project({ files: { 'web/app.css': '.a { padding: 8px; }\n', 'pnpm-lock.yaml': '' } })
  const r = await init({ root: dir, yes: true, pkgDir: path.join(scratch('pnpmcache'), 'dlx/abc/1-2/node_modules/.pnpm/x/node_modules/@calibrate-ds/dna'), env: NO_DNA_ENV })
  const e = JSON.parse(read(path.join(dir, '.mcp.json'))).mcpServers.dna
  expect(step(r, 'hook').command === 'pnpm add -D @calibrate-ds/dna' && e.command === 'npx' && e.args[0] === '-y', '5: runInit from pnpm dlx — hook "needs you: pnpm add -D @calibrate-ds/dna", mcp pinned npx', () => JSON.stringify([step(r, 'hook'), e]))
}

// ── 6. the agent block: the project's invocation, never a bare npx dna ──
{
  const local = project()
  expect(agentInvocation(local, path.join(local, 'node_modules/@calibrate-ds/dna'), { env: {} }) === LOCAL_PREFIX, '6: local install → npx --no @calibrate-ds/dna')
  const declared = project({ pkg: { name: 'x', devDependencies: { '@calibrate-ds/dna': '^0.2.42' } } })
  expect(agentInvocation(declared, '/usr/local/lib/node_modules/@calibrate-ds/dna', { env: {} }) === LOCAL_PREFIX, '6: a global dna in a project whose package.json lists dna → npx --no @calibrate-ds/dna (no flip-flop)')
  write(declared, 'packages/web/package.json', '{ "name": "web" }\n')
  expect(agentInvocation(path.join(declared, 'packages/web'), '/usr/local/lib/node_modules/@calibrate-ds/dna', { env: {} }) === LOCAL_PREFIX, '6: …a package of it too (the workspace root lists dna)')
  const plain = project()
  expect(agentInvocation(plain, '/usr/local/lib/node_modules/@calibrate-ds/dna', { env: {} }) === 'dna', '6: a global dna in a project that does not list it → dna')
  const fake = scratch('bin'); fakeDna(fake)
  const r = await init({ root: plain, yes: true, pkgDir: '/usr/local/lib/node_modules/@calibrate-ds/dna', env: { PATH: `${fake}${path.delimiter}${SYS_PATH}` } })
  const block = read(path.join(plain, 'CLAUDE.md'))
  expect(step(r, 'agent').status === 'done' && block.includes(agentInstructionsBlock()) && block.startsWith(MARKER_START), '6: …its block is the block dna has always written (byte for byte)', () => block)
  for (const p of [LOCAL_PREFIX, PNP_PREFIX, 'dna']) expect(!BARE_NPX.test(agentInstructionsBlock(p)), `6: the block with ${p} holds no bare npx dna`)
  // a second run with the same invocation changes nothing
  const r2 = await init({ root: plain, yes: true, pkgDir: '/usr/local/lib/node_modules/@calibrate-ds/dna', env: { PATH: `${fake}${path.delimiter}${SYS_PATH}` } })
  expect(r2.steps.every((s) => s.status === 'already set'), '6: a second run — every step "already set"', () => JSON.stringify(r2.steps))
}

// ── 7. an existing `dna mcp` entry with no dna on PATH is "needs you" ──
{
  const dir = project()
  const theirs = '{"mcpServers":{"dna":{"command":"dna","args":["mcp"]}}}\n'
  write(dir, '.mcp.json', theirs)
  const r = await init({ root: dir, yes: true, pkgDir: path.join(dir, 'node_modules/@calibrate-ds/dna'), env: NO_DNA_ENV })
  const m = step(r, 'mcp')
  expect(m.status === 'needs you' && m.command === `set "dna" in "mcpServers" in .mcp.json to {"command":"npx","args":["--no","@calibrate-ds/dna","mcp"]}` && m.detail.includes('ENOENT') && read(path.join(dir, '.mcp.json')) === theirs, '7: "dna mcp" in .mcp.json, no dna on PATH — "needs you" with the entry to use; the file untouched', show(m))
  const fake = scratch('bin'); fakeDna(fake)
  const r2 = await init({ root: dir, yes: true, pkgDir: path.join(dir, 'node_modules/@calibrate-ds/dna'), env: { PATH: `${fake}${path.delimiter}${SYS_PATH}` } })
  expect(step(r2, 'mcp').status === 'already set', '7: …with a dna on PATH — "already set"', show(step(r2, 'mcp')))
  const g = project()
  const rg = await init({ root: g, yes: true, pkgDir: '/usr/local/lib/node_modules/@calibrate-ds/dna', env: NO_DNA_ENV })
  expect(step(rg, 'mcp').status === 'needs you' && step(rg, 'mcp').command === 'npm i -g @calibrate-ds/dna', '7: a global-looking dna not on PATH — "needs you: npm i -g @calibrate-ds/dna"', show(step(rg, 'mcp')))
}

// ── 8. the summary the CLI prints: init's own command is written as it runs ──
{
  const P = '/home/u/app'
  const local = `${P}/node_modules/@calibrate-ds/dna`
  expect(runnable('  identity needs you: dna init --yes — x', P, local, { env: {} }) === `  identity needs you: ${LOCAL_PREFIX} init --yes — x` && runnable('dna init --yes', P, local, { env: {} }) === `${LOCAL_PREFIX} init --yes`, '8: a local install prints "needs you: npx --no @calibrate-ds/dna init --yes"')
}

for (const d of scratches) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `\n${failures} failure(s)\n` : '\n✓ init-truthful: all checks passed\n')
process.exit(failures ? 1 : 0)
