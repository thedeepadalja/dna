#!/usr/bin/env node
/**
 * Issue #606 (from the #611 review) — the local-install warning under `--no-exec-config` also
 * covers a dna the project controls from ABOVE its root: a workspace root's install run from
 * `packages/app` (the project is inside the directory that owns a `node_modules` on dna's real
 * path), and a dna inside the project's git top-level. A warning only: what is imported does not
 * change (core/ts-capability.mjs `localInstallOf`).
 *
 *   [owners]   nodeModulesOwners: every `node_modules` segment of a real path (npm, pnpm, nested),
 *              any case, POSIX and win32 forms, a drive or filesystem root
 *   [local]    localInstallOf: inside (#611, unchanged), node-modules-owner, git-top-level, and
 *              null for a global, nvm, npx or sibling install; path-prefix look-alikes; win32
 *              (no case, another drive)
 *   [git]      gitTopOf: the nearest `.git` (directory, worktree file, or a link, never followed)
 *   [links]    real paths: a project reached through a link is still inside the workspace; a
 *              node_modules entry that links to a dna outside is that outside dna
 *   [e2e]      the #611 review's repro: a workspace root's dna run from packages/app with
 *              --no-exec-config: doctor warns and check --json names typescript.localInstall;
 *              the same dna run from a directory outside the workspace says nothing
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { nodeModulesOwners, localInstallOf, gitTopOf } from '../core/ts-capability.mjs'

const DNA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      ${String(typeof detail === 'function' ? detail() : detail).slice(0, 1500)}` : ''}`) } else console.log(`  ✓ ${msg}`) }
const J = JSON.stringify
const DIR_LINK = process.platform === 'win32' ? 'junction' : 'dir'
console.log('\nlocal-install-monorepo (issue #606) — a dna the project controls from above its root is named')

const P = path.posix, W = path.win32
// ── owners ─────────────────────────────────────────────────────────────────────────────────
expect(J(nodeModulesOwners('/ws/node_modules/@calibrate-ds/dna', P)) === J(['/ws']), '[owners] npm: the workspace root')
expect(J(nodeModulesOwners('/ws/node_modules/.pnpm/@calibrate-ds+dna@0.2.36/node_modules/@calibrate-ds/dna', P)) === J(['/ws', '/ws/node_modules/.pnpm/@calibrate-ds+dna@0.2.36']), '[owners] pnpm (the real path is in .pnpm): both owners, the workspace root first')
expect(J(nodeModulesOwners('/ws/node_modules/a/node_modules/@calibrate-ds/dna', P)) === J(['/ws', '/ws/node_modules/a']), '[owners] nested')
expect(J(nodeModulesOwners('/node_modules/@calibrate-ds/dna', P)) === J(['/']) && J(nodeModulesOwners('/ws/Node_Modules/x', P)) === J(['/ws']), '[owners] the filesystem root; any case')
expect(J(nodeModulesOwners('/ws/packages/dna', P)) === '[]' && J(nodeModulesOwners('/ws/node_modules_old/x', P)) === '[]', '[owners] no node_modules segment (a look-alike name is not one)')
expect(J(nodeModulesOwners('C:\\ws\\node_modules\\@calibrate-ds\\dna', W)) === J(['C:\\ws']) && J(nodeModulesOwners('C:\\node_modules\\x', W)) === J(['C:\\']), '[owners] win32: backslashes, a drive root')

// ── local ──────────────────────────────────────────────────────────────────────────────────
const L = (root, dna, gitTop = null, p = P) => localInstallOf(root, dna, { p, gitTop })
expect(L('/ws', '/ws/node_modules/@calibrate-ds/dna') === 'inside', '[local] dna inside the project: inside (#611)')
expect(L('/ws/packages/app', '/ws/node_modules/@calibrate-ds/dna') === 'node-modules-owner', '[local] the #611 review case: a workspace root\'s dna, run from packages/app')
expect(L('/ws/packages/app', '/ws/node_modules/.pnpm/@calibrate-ds+dna@0.2.36/node_modules/@calibrate-ds/dna') === 'node-modules-owner', '[local] the same with pnpm (dna\'s real path is in .pnpm)')
expect(L('/ws/packages/app', '/ws/node_modules/a/node_modules/@calibrate-ds/dna') === 'node-modules-owner', '[local] a nested install above the project')
expect(L('/ws2/app', '/ws/node_modules/@calibrate-ds/dna') === null && L('/wsx/app', '/ws/node_modules/@calibrate-ds/dna') === null && L('/ws/../other/app', '/ws/node_modules/@calibrate-ds/dna') === null, '[local] a path that only starts with the owner\'s text is not inside it')
expect(L('/home/u/code/app', '/usr/local/lib/node_modules/@calibrate-ds/dna', '/home/u/code/app') === null, '[local] a global install: not local')
expect(L('/home/u/code/app', '/home/u/.nvm/versions/node/v22.1.0/lib/node_modules/@calibrate-ds/dna', '/home/u/code/app') === null, '[local] an nvm global install: not local')
expect(L('/home/u/code/app', '/home/u/.npm/_npx/0123abcd/node_modules/@calibrate-ds/dna', '/home/u/code/app') === null, '[local] npx started outside: not local')
expect(L('/home/u/code/app', '/home/u/code/other/node_modules/@calibrate-ds/dna', '/home/u/code/app') === null, '[local] a sibling project\'s install: not local')
expect(L('/repo/apps/web', '/repo/tools/dna', '/repo') === 'git-top-level', '[local] dna inside the project\'s git top-level (no node_modules on its path)')
expect(L('/repo/apps/web', '/repo/tools/dna', null) === null && L('/repo/apps/web', '/repo/tools/dna', '/repo/apps/web') === null, '[local] ...not when there is no git top-level, or dna is outside it')
expect(L('C:\\ws\\packages\\app', 'c:\\WS\\node_modules\\@calibrate-ds\\dna', null, W) === 'node-modules-owner', '[local] win32: compared without case')
expect(L('C:\\ws2\\app', 'C:\\ws\\node_modules\\@calibrate-ds\\dna', null, W) === null && L('C:\\ws\\app', 'D:\\ws\\node_modules\\@calibrate-ds\\dna', null, W) === null, '[local] win32: a look-alike path, another drive: not local')
expect(L('C:\\repo\\apps\\web', 'C:\\Repo\\tools\\dna', 'C:\\repo', W) === 'git-top-level', '[local] win32: the git top-level, without case')

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-606-local-')))
try {
  // ── git ──────────────────────────────────────────────────────────────────────────────────
  const mk = (rel) => { const d = path.join(tmp, rel); fs.mkdirSync(d, { recursive: true }); return d }
  const outer = mk('g/outer'), inner = mk('g/outer/inner/a/b')
  fs.mkdirSync(path.join(outer, '.git'))
  expect(gitTopOf(inner) === outer, '[git] the nearest .git directory above', () => gitTopOf(inner))
  fs.writeFileSync(path.join(tmp, 'g/outer/inner/.git'), 'gitdir: /elsewhere\n')
  expect(gitTopOf(inner) === path.join(outer, 'inner'), '[git] a .git file (a worktree or submodule) is a top-level, the nearest wins')
  if (process.platform !== 'win32') {
    const lk = mk('g/linked/x')
    fs.symlinkSync(path.join(tmp, 'nowhere'), path.join(tmp, 'g/linked/.git'))
    expect(gitTopOf(lk) === path.join(tmp, 'g/linked'), '[git] a .git link counts, never followed (a dangling one too)')
  } else console.log('  - [git] the dangling .git link case is not exercised on win32')

  // ── links ────────────────────────────────────────────────────────────────────────────────
  const ws = mk('ws'), app = mk('ws/packages/app'), dnaAt = mk('ws/node_modules/@calibrate-ds/dna')
  fs.symlinkSync(app, path.join(tmp, 'alias'), DIR_LINK)
  expect(localInstallOf(fs.realpathSync(path.join(tmp, 'alias')), fs.realpathSync(dnaAt), { gitTop: null }) === 'node-modules-owner', '[links] a project reached through a link is still inside the workspace (real paths)')
  const outside = mk('outside/dna')
  fs.symlinkSync(outside, path.join(ws, 'node_modules', '@calibrate-ds', 'linked'), DIR_LINK)
  expect(localInstallOf(app, fs.realpathSync(path.join(ws, 'node_modules', '@calibrate-ds', 'linked')), { gitTop: null }) === null, '[links] a node_modules entry linking to a dna outside is that outside dna')

  // ── e2e ──────────────────────────────────────────────────────────────────────────────────
  // a workspace root with dna in its node_modules (a copy, so its real path is there), run from
  // packages/app; no .git anywhere in it, so only the node_modules rule can name it
  const root = mk('e2e/ws')
  const pkg = mk('e2e/ws/packages/app')
  fs.writeFileSync(path.join(root, 'package.json'), J({ name: 'ws', private: true, workspaces: ['packages/*'] }))
  fs.writeFileSync(path.join(pkg, 'package.json'), J({ name: 'app', version: '1.0.0', private: true }))
  fs.mkdirSync(path.join(pkg, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(pkg, 'styles/app.css'), ':root { --brand: #3366ff; }\n.a { color: var(--brand); }\n') // generic-ok: fixture
  const nm = path.join(root, 'node_modules')
  const at = path.join(nm, '@calibrate-ds', 'dna')
  for (const entry of ['bin', 'core', 'data', 'render', 'figma', 'mcp', 'index.mjs', 'package.json']) fs.cpSync(path.join(DNA, entry), path.join(at, entry), { recursive: true })
  for (const dep of fs.readdirSync(path.join(DNA, 'node_modules'))) {
    if (dep.startsWith('.')) continue
    const from = path.join(DNA, 'node_modules', dep)
    if (dep.startsWith('@')) { for (const sub of fs.readdirSync(from)) if (!(dep === '@calibrate-ds' && sub === 'dna')) { fs.mkdirSync(path.join(nm, dep), { recursive: true }); fs.symlinkSync(path.join(from, sub), path.join(nm, dep, sub), DIR_LINK) } }
    else fs.symlinkSync(from, path.join(nm, dep), DIR_LINK)
  }
  const LOCAL_BIN = path.join(at, 'bin', 'dna.mjs')
  const run = (cwd, args) => { const r = spawnSync(process.execPath, [LOCAL_BIN, ...args], { cwd, encoding: 'utf8', timeout: 180000 }); return { code: r.status, stdout: r.stdout ?? '', out: (r.stdout ?? '') + (r.stderr ?? '') } }
  const parse = (t) => { try { return JSON.parse(t) } catch { return null } }
  if (gitTopOf(pkg) && localInstallOf(pkg, fs.realpathSync(at), { gitTop: null }) !== null) console.log('  - [e2e] note: the temp dir is inside a git repository here')
  run(pkg, ['start', '--yes', '--no-exec-config'])
  const doc = run(pkg, ['doctor', '--json', '--no-exec-config'])
  const ts = parse(doc.stdout)?.checks?.find((c) => c.id === 'typescript')
  expect(ts?.status === 'warn' && /dna is installed in the node_modules of a directory this project is inside \(\.\.\/\.\.\/node_modules\/@calibrate-ds\/dna\).*--no-exec-config cannot protect you from this project/.test(ts.detail ?? ''), '[e2e] doctor from packages/app warns: dna is in the node_modules of a directory this project is inside', () => J(ts) + doc.out.slice(0, 500))
  const chk = run(pkg, ['check', '--audit', '--json', '--no-exec-config'])
  expect(typeof parse(chk.stdout)?.typescript?.localInstall === 'string', '[e2e] check --json names typescript.localInstall', () => chk.out.slice(0, 800))
  // control: the same dna, on a project outside the workspace (and outside any git repository it is in)
  const away = mk('e2e-away/app')
  fs.writeFileSync(path.join(away, 'package.json'), J({ name: 'away', version: '1.0.0', private: true }))
  fs.mkdirSync(path.join(away, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(away, 'styles/app.css'), ':root { --brand: #3366ff; }\n.a { color: var(--brand); }\n') // generic-ok: fixture
  run(away, ['start', '--yes', '--no-exec-config'])
  const awayTs = parse(run(away, ['doctor', '--json', '--no-exec-config']).stdout)?.checks?.find((c) => c.id === 'typescript')
  if (gitTopOf(away) && fs.realpathSync(at).startsWith(gitTopOf(away))) console.log('  - [e2e] control not exercised: the temp dir is inside a git repository that holds it')
  else expect(awayTs && !/dna is installed/.test(awayTs.detail ?? ''), '[e2e] control: the same dna on a project outside the workspace says nothing about a local install', () => J(awayTs))
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ local-install-monorepo: ${failures} failure(s)\n` : '\n✓ local-install-monorepo: all checks passed\n')
process.exit(failures ? 1 : 0)
