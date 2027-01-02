#!/usr/bin/env node
/**
 * Issue #5: `dna start` and `dna init` on a project with no source folder dna reads by default.
 *   [yes]     with --yes the config they write gives `dna check --audit` files to read: exit 0 or 1, never 2
 *   [asked]   with no terminal and no --yes no config is written, and the last lines name the folders
 *             found and the command to run
 *   [quiet]   those lines are printed only then
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-monorepo-')))
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))
let failures = 0
const check = async (name, fn) => {
  try { await fn(); console.log(`  ✓ ${name}`) } catch (e) { failures++; console.log(`  ✗ ${name}\n      ${String(e.message).split('\n').slice(0, 30).join('\n      ')}`) }
}
const CONFIG = ['ds-lint', 'config', 'json'].join('.')

// dna installed in a node_modules above every fixture, so its commands are printed as a project runs them
const installed = path.join(tmp, 'node_modules', '@calibrate-ds', 'dna')
for (const f of ['package.json', ...JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).files]) if (fs.existsSync(path.join(REPO, f))) fs.cpSync(path.join(REPO, f), path.join(installed, f), { recursive: true })
for (const dep of fs.readdirSync(path.join(REPO, 'node_modules')).filter((d) => !d.startsWith('.') && d !== '@calibrate-ds')) fs.symlinkSync(path.join(REPO, 'node_modules', dep), path.join(tmp, 'node_modules', dep), 'junction')
const BIN = path.join(installed, 'bin', 'dna.mjs')
const dna = (dir, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8', maxBuffer: 2 ** 26 })

const page = 'export default function Page() { return <div className="p-[16px] text-sm">x</div> }\n'
const button = 'export const Button = () => <button className="p-[8px] rounded-md">x</button>\n'
const css = '@import "tailwindcss";\n@theme { --color-brand: #3b82f6; --spacing-b: 8px; }\n'
const pkg = (name, more = {}) => JSON.stringify({ name, private: true, ...more })
const SRC = 'src'
const WORKSPACES = ['apps/*', 'packages/*']
const MONOREPO = { 'apps/web/package.json': pkg('web'), [`apps/web/${SRC}/Page.tsx`]: page, [`apps/web/${SRC}/globals.css`]: css, 'packages/ui/package.json': pkg('ui'), [`packages/ui/${SRC}/components/Button.tsx`]: button }
const MONOREPO_CONFIG = { includePaths: ['apps', 'packages'], tokenSources: ['apps/web/src/globals.css'], dirs: ['packages/ui/src/components'] }
// name → its files, and what the written config says
const PROJECTS = {
  'Next.js': [{ 'package.json': pkg('n', { dependencies: { next: '15' } }), 'app/page.tsx': page, 'app/globals.css': css, 'components/Button.tsx': button }, { includePaths: ['app', 'components'], tokenSources: ['app/globals.css'], dirs: ['components'] }],
  Remix: [{ 'package.json': pkg('r', { dependencies: { '@remix-run/react': '2' } }), 'app/root.tsx': page, 'app/routes/_index.tsx': page, 'app/tailwind.css': css, 'app/components/Button.tsx': button }, { includePaths: ['app'], tokenSources: ['app/tailwind.css'], dirs: ['app/components'] }],
  'pnpm workspace': [{ 'package.json': pkg('m'), 'pnpm-workspace.yaml': 'packages:\n  - "apps/*"\n  - "packages/*"\n', ...MONOREPO }, MONOREPO_CONFIG],
  'npm workspaces': [{ 'package.json': pkg('m', { workspaces: WORKSPACES }), ...MONOREPO }, MONOREPO_CONFIG],
  'yarn workspaces': [{ 'package.json': pkg('m', { workspaces: { packages: WORKSPACES } }), 'yarn.lock': '', 'apps/web/app/page.tsx': page, 'apps/web/app/globals.css': css, [`packages/ui/${SRC}/Button.tsx`]: button }, { includePaths: ['apps', 'packages'], tokenSources: ['apps/web/app/globals.css'], dirs: undefined }],
  // the only source is deep in a package, beside folders with nothing but installed code
  'deep sources': [{ 'package.json': pkg('m'), 'apps/web/package.json': pkg('web'), [`apps/web/${SRC}/features/auth/Login.tsx`]: page, 'tools/gen/node_modules/x/index.js': 'x()\n', 'venv/lib/python3/site-packages/w/shared/style.css': ':root { --pygments: #fe1234; }\n', 'vendor/bundle/ruby/3.2.0/gems/x.js': 'x()\n' }, { includePaths: ['apps'], tokenSources: [], dirs: undefined }],
  // folders `dna check` reads, whatever their name
  'sources in build, dist and a dot folder': [{ 'package.json': pkg('m'), 'app/build/page.tsx': page, 'packages/dist/A.tsx': page, 'web/.storybook/preview.tsx': page }, { includePaths: ['app', 'packages', 'web'], tokenSources: [], dirs: undefined }],
}
let n = 0
function project(files) {
  const dir = path.join(tmp, `p${n++}`)
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text) }
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: dir }).status, 0)
  return dir
}
const MARK = /has no file to check yet/

console.log('\ndna start and dna init with no src/ at the root (#5)')

for (const [name, [files, want]] of Object.entries(PROJECTS)) await check(`[yes] [asked] ${name}`, () => {
  for (const cmd of ['start', 'init']) {
    const dir = project(files)
    const first = dna(dir, cmd)
    const said = first.stdout.trimEnd().split('\n')
    assert.equal(first.status, 0, first.stdout + first.stderr)
    assert.equal(said.at(-1), `  npx --no @calibrate-ds/dna ${cmd} --yes`)
    assert.ok(said.slice(-6).some((l) => l.includes(`"includePaths": ${JSON.stringify(want.includePaths).replaceAll(',', ', ')}`)), said.slice(-6).join('\n'))
    assert.equal(first.stdout.match(new RegExp(MARK, 'g')).length, 1, 'said once')
    // no consent: no config and no .gitignore; `start` leaves everything outside .dna/ alone
    const made = fs.readdirSync(dir).filter((f) => f !== '.git' && !Object.keys(files).some((k) => k.split('/')[0] === f)).sort()
    assert.deepEqual(made, cmd === 'start' ? ['.dna'] : ['.dna', '.mcp.json', 'CLAUDE.md'])
    // the printed command is the one that fixes it, here and on a fresh project
    for (const at of [dir, project(files)]) {
      const r = dna(at, cmd, '--yes')
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.doesNotMatch(r.stdout, MARK)
      const cfg = JSON.parse(fs.readFileSync(path.join(at, CONFIG), 'utf8'))
      assert.deepEqual({ includePaths: cfg.includePaths, tokenSources: cfg.tokenSources.filter((f) => f.endsWith('.css')), dirs: cfg.inventory?.dirs }, want)
      const c = dna(at, 'check', '--audit')
      assert.ok(c.status === 0 || c.status === 1, `check --audit exit ${c.status}\n${c.stdout}${c.stderr}`)
    }
  }
})
await check('[asked] the options of the run are kept in the command, and a folder name is written escaped', () => {
  const files = { 'package.json': pkg('n'), 'app/page.tsx': page, 'we\u202eird "x"/a.tsx': page }
  const init = dna(project(files), 'init', '--strict', '--no-exec-config').stdout.trimEnd().split('\n')
  assert.equal(init.at(-1), '  npx --no @calibrate-ds/dna init --yes --strict --no-exec-config')
  assert.ok(!init.slice(-6).join('').includes('\u202e'))
})
if (process.platform !== 'win32' && process.getuid?.() !== 0) await check('[yes] a deep folder that cannot be read does not stop the run', () => {
  const dir = project({ 'package.json': pkg('n'), 'app/page.tsx': page, 'data/x/package.json': pkg('x'), 'data/x/a/b/c/secret/note.txt': 'x' })
  const secret = path.join(dir, 'data/x/a/b/c/secret')
  fs.chmodSync(secret, 0)
  try { const r = dna(dir, 'start', '--yes'); assert.equal(r.status, 0, r.stdout + r.stderr) } finally { fs.chmodSync(secret, 0o755) }
})
await check('[quiet] not with files in scope, a config, a dry run, or --json on stdout', () => {
  const next = PROJECTS['Next.js'][0]
  assert.doesNotMatch(dna(project({ 'package.json': pkg('s'), [`${SRC}/App.tsx`]: page }), 'start').stdout, MARK)
  assert.doesNotMatch(dna(project({ ...next, [CONFIG]: JSON.stringify({ includePaths: ['nothing'] }) }), 'start').stdout, MARK)
  assert.doesNotMatch(dna(project(next), 'init', '--dry-run').stdout, MARK)
  const json = dna(project(next), 'init', '--json')
  assert.equal(JSON.parse(json.stdout).steps[0].command, 'npx --no @calibrate-ds/dna init --yes')
  assert.match(json.stderr, MARK)
})

console.log(failures ? `\n✗ init-monorepo-discovery: ${failures} check(s) failed` : '\n✓ init-monorepo-discovery: all checks passed')
process.exit(failures ? 1 : 0)
