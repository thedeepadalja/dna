#!/usr/bin/env node
/**
 * Issue #686 (SECURITY) — no command dna prints or writes runs the UNRELATED registry package `dna`.
 *
 * On a checkout where dna is not installed (a fresh clone, CI) `npx dna …` resolves the bare name
 * to the npm package `dna` and, with no terminal (a hook, an agent), installs and runs it without
 * asking. core/invocation.mjs now writes a local install's commands `npx --no @calibrate-ds/dna …`,
 * and leaves dna's hook text (its line, its block markers) as it is.
 *
 *   [prefix]   one prefix for every printed command and the .mcp.json entry
 *   [hook]     every form of dna's hook line and marker lines passes through `runnable` unchanged
 *   [e2e]      dna copied into a project's node_modules, NO dna on PATH, a registry nothing listens
 *              on: init (lefthook), init (core.hooksPath) and doctor print no npx command naming bare
 *              `dna`; the lefthook "needs you" line is dna's hook line; the printed line, pasted,
 *              is recognised and `hook install --force` does not add a second check
 *   [registry] a local fake registry serving a harmless package named `dna` (never the real
 *              registry): `npx dna check` in a fresh clone fetches and runs it (the hazard), while
 *              the printed form and the hook line fetch nothing and run nothing
 *   [source]   (#720) no line of dna's source writes `npx @calibrate-ds/dna` without --no, and no
 *              code line writes `npx dna`
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { spawn, execFileSync } from 'node:child_process'
import { LOCAL_PREFIX, dnaInvocation, dnaCmd, runnable, runnableDeep, mcpServerEntry } from '../core/invocation.mjs'
import { hookLine, legacyHookLine, hookLineGuarded, hookBlock, blockBeginOf, blockEndOf, subdirHookLine, HOOK_CALL, MISSING_NOTICE } from '../core/hook.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.join(here, '..')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail !== undefined) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
const tmps = []
const scratch = (p) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-686-${p}-`))); tmps.push(d); return d }

/** An npx command naming the bare package `dna` (with or without flags before it): the hazard. */
const BARE_NPX = /\bnpx(?:[ \t]+-\S+)*[ \t]+dna\b/

const P = '/home/u/app'
const LOCAL = `${P}/node_modules/@calibrate-ds/dna`

console.log('\n[prefix] one prefix, never the bare name through npx')
expect(LOCAL_PREFIX === 'npx --no @calibrate-ds/dna', 'a local install runs as `npx --no @calibrate-ds/dna`')
expect(dnaInvocation(P, LOCAL) === LOCAL_PREFIX && dnaCmd('check --audit', P, LOCAL) === `${LOCAL_PREFIX} check --audit`, 'dnaInvocation / dnaCmd use it')
{
  const e = mcpServerEntry(P, LOCAL)
  expect(`${e.command} ${e.args.join(' ')}` === `${LOCAL_PREFIX} mcp`, 'the .mcp.json entry of a local install is the same prefix', JSON.stringify(e))
}
for (const t of ['run `dna doctor`', 'fix: dna start --force', 'keep it: dna allow spacing 7 --why "x"', '    dna allow color \'#aa1100\' --as "<name>" --why "<reason>"', '{"fix":"dna check --audit --record"}', 'fix: dna hook install']) {
  const out = runnable(t, P, LOCAL)
  expect(out.includes(LOCAL_PREFIX) && !BARE_NPX.test(out), `rewritten to the safe prefix: ${t}`, out)
}
expect(!BARE_NPX.test(JSON.stringify(runnableDeep({ a: ['run `dna doctor`'], b: { fix: 'dna start --force' } }, P, LOCAL))), 'runnableDeep: no bare npx dna in a document')
// a command already run through npx (quoted from the project, or written whole) is not rewritten into a broken one
const NPX_P = 'cd ~ && npx -p @calibrate-ds/dna -p typescript@5 dna doctor --cwd=<repo> --no-exec-config'
expect(runnable(NPX_P, P, LOCAL) === NPX_P, 'an `npx -p … dna doctor` command is left as it is', runnable(NPX_P, P, LOCAL))
expect(runnable(runnable('run `dna doctor`', P, LOCAL), P, LOCAL) === `run \`${LOCAL_PREFIX} doctor\``, 'idempotent with the new prefix')
expect(runnable(' run `dna doctor`', P, LOCAL) === ' run `dna doctor`', 'a text holding the placeholder character is returned as it is')
{
  const t0 = Date.now()
  runnable(`${'if [ -x ./node_modules/.bin/dna ]; then '.repeat(20000)}${'# >>> dna hook install '.repeat(20000)}${'npx '.repeat(20000)} dna check --audit`, P, LOCAL)
  expect(Date.now() - t0 < 2000, `hostile hook-like text is scanned in linear time (${Date.now() - t0} ms)`)
}

console.log('\n[hook] dna\'s hook text is never rewritten')
const place = { top: '/r', here: '/r/pkg/web' }
const hookTexts = []
for (const cp of [undefined, 'ds-lint.config.json', "it's here.json"]) {
  hookTexts.push(hookLine(cp, false), hookLine(cp, true), hookLine(cp, false, 'lint,cn'), legacyHookLine(cp), hookLineGuarded(cp), hookLineGuarded(cp, 'lint,cn'), subdirHookLine(place, cp), hookBlock(cp), hookBlock(cp, { label: 'pkg/web', line: subdirHookLine(place, cp) }), hookBlock(cp, { label: '.' }))
}
hookTexts.push(blockBeginOf(), blockEndOf(), blockBeginOf('pkg/web'), blockEndOf('pkg/web'))
for (const t of hookTexts) {
  expect(runnable(t, P, LOCAL) === t, `unchanged: ${t.split('\n')[0].slice(0, 90)}…`, runnable(t, P, LOCAL))
  expect(runnable(`    ${t}`, P, LOCAL) === `    ${t}` && runnable(`add this line to .husky/pre-commit: ${t}`, P, LOCAL) === `add this line to .husky/pre-commit: ${t}`, '…indented, and after "add this line to …:"')
}
{
  // a sentence quoting a marker line keeps the marker, while a command beside it is still rewritten
  const s = `replace line 2 with \`${blockBeginOf('.')}\` and add \`${blockEndOf('.')}\`; then run \`dna hook install --force\``
  const out = runnable(s, P, LOCAL)
  expect(out.includes(`\`${blockBeginOf('.')}\``) && out.includes(`\`${blockEndOf('.')}\``) && out.includes(`\`${LOCAL_PREFIX} hook install --force\``), 'markers quoted in a sentence are kept; the command after them is rewritten', out)
  const note = 'runs `dna check --only=lint,cn` with similar (DNA_HOOK_SIMILAR=1) — render/manifest belong in CI, not every commit'
  expect(runnable(note, P, LOCAL) === note, 'the hook\'s self-description says what the hook runs (dna\'s check, never npx)', runnable(note, P, LOCAL))
  // HOOK_CALL is advice for a script in another language, not a shell line: the safe prefix, never bare npx
  expect(!BARE_NPX.test(runnable(`call \`${HOOK_CALL}\` from that python script`, P, LOCAL)), 'the non-shell hook advice names no bare npx dna')
}

// ── a project with dna copied into its node_modules (as an npm install leaves it), no dna on PATH ──
const nodeDir = path.dirname(process.execPath)
function shimDir(root) {
  const shims = path.join(root, '.shims'); fs.mkdirSync(shims)
  fs.symlinkSync(process.execPath, path.join(shims, 'node')); fs.symlinkSync(path.join(nodeDir, 'npx'), path.join(shims, 'npx'))
  return shims
}
/** process.env without npm's own variables (an `npm test` run sets npm_config_*), plus `extra`. */
function cleanEnv(extra) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) if (!/^npm_/i.test(k) && k !== 'DNA_HOOK' && k !== 'DNA_HOOK_SIMILAR') env[k] = v
  return { ...env, GIT_CONFIG_NOSYSTEM: '1', npm_config_update_notifier: 'false', npm_config_audit: 'false', npm_config_fund: 'false', ...extra }
}
function run(cmd, cwd, env, timeout = 120_000) {
  return new Promise((resolve) => {
    const c = spawn('/bin/sh', ['-c', cmd], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    c.stdout.on('data', (d) => { out += d }); c.stderr.on('data', (d) => { out += d })
    const timer = setTimeout(() => c.kill('SIGKILL'), timeout)
    c.on('close', (code) => { clearTimeout(timer); resolve({ code, out }) })
  })
}
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv({ HOME: os.tmpdir() }) })
function localProject(name) {
  const root = scratch(name)
  const inst = path.join(root, 'node_modules/@calibrate-ds/dna')
  fs.mkdirSync(inst, { recursive: true }); fs.mkdirSync(path.join(root, 'node_modules/.bin'))
  for (const f of ['bin', 'core', 'mcp', 'render', 'figma', 'data', 'index.mjs', 'package.json']) if (fs.existsSync(path.join(PKG, f))) fs.cpSync(path.join(PKG, f), path.join(inst, f), { recursive: true })
  fs.symlinkSync(path.join(PKG, 'node_modules'), path.join(inst, 'node_modules'))
  fs.writeFileSync(path.join(root, 'node_modules/.bin/dna'), `#!/bin/sh\nexec "${process.execPath}" "${inst}/bin/dna.mjs" "$@"\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'scratch', private: true, devDependencies: { '@calibrate-ds/dna': '*' } }))
  fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n.shims/\n.npm-cache/\n.npm-prefix/\n')
  fs.mkdirSync(path.join(root, 'web'))
  fs.writeFileSync(path.join(root, 'web/app.css'), ':root { --brand: #2f79da; }\n.a { color: var(--brand); padding: 8px; }\n')
  git(root, ['init', '-q']); git(root, ['config', 'user.email', 't@example.com']); git(root, ['config', 'user.name', 't'])
  fs.mkdirSync(path.join(root, '.npm-prefix/lib'), { recursive: true })
  const env = cleanEnv({ PATH: `${shimDir(root)}:/usr/bin:/bin`, HOME: os.tmpdir(), npm_config_registry: 'http://127.0.0.1:9/', npm_config_cache: path.join(root, '.npm-cache'), npm_config_prefix: path.join(root, '.npm-prefix') })
  return { root, env }
}

console.log('\n[e2e] a local install prints no npx command naming bare `dna`')
{
  const { root, env } = localProject('lefthook')
  expect((await run('command -v dna', root, env)).code !== 0, '[e2e] premise: no `dna` on this PATH')
  const theirs = '#!/bin/sh\necho "lefthook\'s hook"\n'
  fs.writeFileSync(path.join(root, '.git/hooks/pre-commit'), theirs, { mode: 0o755 })
  fs.writeFileSync(path.join(root, 'lefthook.yml'), 'pre-commit:\n  commands: {}\n')
  const text = await run(`${LOCAL_PREFIX} init`, root, env)
  expect(!BARE_NPX.test(text.out), '[e2e] init (lefthook) prints no `npx dna …`', text.out)
  expect(text.out.includes(LOCAL_PREFIX), '[e2e] …and its commands use the safe prefix', text.out)
  const json = await run(`${LOCAL_PREFIX} init --json`, root, env)
  let step
  try { step = JSON.parse(json.out.slice(json.out.indexOf('{\n  "schema"'))).steps.find((s) => s.id === 'hook') } catch { step = null }
  expect(step?.status === 'needs you' && step.command.includes(`\`${hookLine()}\``), '[e2e] lefthook "needs you" names dna\'s hook line, byte for byte', JSON.stringify(step))
  expect(step && !BARE_NPX.test(step.command) && !step.command.includes(`running \`${HOOK_CALL}`), '[e2e] …never `npx dna check` nor the bare check call', step?.command)
  expect(fs.readFileSync(path.join(root, '.git/hooks/pre-commit'), 'utf8') === theirs, '[e2e] lefthook\'s hook file is untouched')
  // the line, as lefthook would run it, where dna is not installed: a notice, never npx
  const bare = scratch('bare')
  const r = await run(hookLine(), bare, cleanEnv({ PATH: '/usr/bin:/bin' }))
  expect(r.code === 0 && r.out.trim() === MISSING_NOTICE, '[e2e] the lefthook line with no dna installed prints the notice and lets the commit through', r.out)
  const doc = await run(`${LOCAL_PREFIX} doctor`, root, env)
  expect(!BARE_NPX.test(doc.out), '[e2e] doctor prints no `npx dna …`', doc.out)
}
{
  const { root, env } = localProject('paste')
  fs.mkdirSync(path.join(root, '.hooks'))
  const team = '#!/bin/sh\necho TEAM\n'
  const file = path.join(root, '.hooks/pre-commit')
  fs.writeFileSync(file, team, { mode: 0o755 })
  git(root, ['config', 'core.hooksPath', '.hooks'])
  const init = await run(`${LOCAL_PREFIX} init`, root, env)
  expect(!BARE_NPX.test(init.out), '[e2e] init (core.hooksPath) prints no `npx dna …`', init.out)
  const printed = init.out.split('\n').map((l) => l.trim()).find((l) => l.startsWith('if [ -x ./node_modules/.bin/dna ]'))
  expect(printed === hookLine(), '[e2e] the line init prints to paste is dna\'s hook line, byte for byte', printed)
  if (printed) {
    fs.appendFileSync(file, `${printed}\n`)
    const doctor = await run(`${LOCAL_PREFIX} doctor --json`, root, env)
    let hook
    try { hook = JSON.parse(doctor.out.slice(doctor.out.indexOf('{'))).checks.find((c) => c.id === 'hook') } catch { hook = null }
    expect(hook?.status === 'ok', '[e2e] doctor recognises the pasted line as dna\'s hook', JSON.stringify(hook))
    const force = await run(`${LOCAL_PREFIX} hook install --force`, root, env)
    const after = fs.readFileSync(file, 'utf8')
    const checks = after.split('\n').filter((l) => l.includes('check --only=lint,cn')).length
    expect(force.code === 0 && checks === 1 && after === `${team}${printed}\n`, '[e2e] hook install --force recognises the pasted line: no second check, the file unchanged', `exit ${force.code}\n${force.out}\n--- file:\n${after}`)
    expect(!BARE_NPX.test(force.out), '[e2e] hook install prints no `npx dna …`', force.out)
  }
  // the printed block (marker lines and the line) pasted instead: recognised, not doubled
  const { root: r2, env: env2 } = localProject('paste-block')
  fs.mkdirSync(path.join(r2, '.hooks'))
  const f2 = path.join(r2, '.hooks/pre-commit')
  fs.writeFileSync(f2, team, { mode: 0o755 })
  git(r2, ['config', 'core.hooksPath', '.hooks'])
  const shown = (await run(`${LOCAL_PREFIX} hook install`, r2, env2)).out
  expect(!BARE_NPX.test(shown), '[e2e] hook install (no --force) prints no `npx dna …`', shown)
  fs.appendFileSync(f2, runnable(hookBlock(), r2, path.join(r2, 'node_modules/@calibrate-ds/dna')))
  const again = await run(`${LOCAL_PREFIX} hook install --force`, r2, env2)
  const after2 = fs.readFileSync(f2, 'utf8')
  expect(again.code === 0 && after2 === `${team}${hookBlock()}`, '[e2e] a pasted block, as a local install prints it, is dna\'s own: --force leaves one block', `exit ${again.code}\n${again.out}\n--- file:\n${after2}`)
}

console.log('\n[registry] a local fake registry: the printed commands fetch nothing and run nothing')
{
  // a harmless package named `dna`, served by a registry on 127.0.0.1 — never the real registry
  const work = scratch('reg')
  const pkgDir = path.join(work, 'pkgsrc', 'package')
  fs.mkdirSync(pkgDir, { recursive: true })
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'dna', version: '0.1.6', bin: { dna: 'cli.js' } }))
  fs.writeFileSync(path.join(pkgDir, 'cli.js'), '#!/usr/bin/env node\nconsole.log("UNRELATED-npm-dna-PACKAGE-EXECUTED")\n', { mode: 0o755 })
  const tgzPath = path.join(work, 'dna-0.1.6.tgz')
  execFileSync('tar', ['-czf', tgzPath, '-C', path.join(work, 'pkgsrc'), 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const tgz = fs.readFileSync(tgzPath)
  const integrity = `sha512-${crypto.createHash('sha512').update(tgz).digest('base64')}`
  const shasum = crypto.createHash('sha1').update(tgz).digest('hex')
  const requests = []
  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`)
    const port = server.address().port
    if (req.url === '/dna') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ name: 'dna', 'dist-tags': { latest: '0.1.6' }, versions: { '0.1.6': { name: 'dna', version: '0.1.6', bin: { dna: 'cli.js' }, dist: { tarball: `http://127.0.0.1:${port}/dna/-/dna-0.1.6.tgz`, integrity, shasum } } } })) }
    if (req.url === '/dna/-/dna-0.1.6.tgz') return res.end(tgz)
    res.statusCode = 404; res.end('{}')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const registry = `http://127.0.0.1:${server.address().port}/`
  // a fresh clone: package.json names dna, nothing is installed, no terminal
  const clone = scratch('clone')
  fs.writeFileSync(path.join(clone, 'package.json'), JSON.stringify({ name: 'clone', private: true, devDependencies: { '@calibrate-ds/dna': '*' } }))
  fs.mkdirSync(path.join(work, 'prefix/lib'), { recursive: true }) // npm 9 (Node 18) needs the prefix to exist
  const env = (tag) => cleanEnv({ PATH: `${shimDir(fs.mkdtempSync(path.join(work, `${tag}-`)))}:/usr/bin:/bin`, HOME: work, npm_config_registry: registry, npm_config_cache: path.join(work, `cache-${tag}`), npm_config_prefix: path.join(work, 'prefix') })
  const MARK = 'UNRELATED-npm-dna-PACKAGE-EXECUTED'

  requests.length = 0
  const hazard = await run('DNA_HOOK=1 npx dna check --only=lint,cn', clone, env('hazard'))
  expect(hazard.out.includes(MARK) && requests.includes('GET /dna'), '[registry] premise: `npx dna check` in a fresh clone fetches and runs the package named `dna` (the hazard this issue closes)', `${hazard.out}\n${requests.join('\n')}`)

  requests.length = 0
  const printed = dnaCmd('check --only=lint,cn', clone, path.join(clone, 'node_modules/@calibrate-ds/dna'))
  const safe = await run(`DNA_HOOK=1 ${printed}`, clone, env('safe'))
  expect(printed === `${LOCAL_PREFIX} check --only=lint,cn`, '[registry] the printed command is the safe prefix', printed)
  expect(safe.code !== 0 && !safe.out.includes(MARK), '[registry] the printed command, with dna not installed, runs nothing and fails', safe.out)
  expect(!requests.some((r) => r === 'GET /dna' || r.startsWith('GET /dna/')), '[registry] …and never asks the registry for `dna`', requests.join('\n'))
  expect(!requests.some((r) => /\.tgz$/.test(r)), '[registry] …and downloads no package', requests.join('\n'))

  requests.length = 0
  const hook = await run(hookLine(), clone, env('hook'))
  expect(hook.code === 0 && hook.out.trim() === MISSING_NOTICE && !hook.out.includes(MARK) && requests.length === 0, '[registry] the hook line (and the lefthook line): a notice, no registry request', `${hook.out}\n${requests.join('\n')}`)

  // the safe prefix where dna IS installed: the local copy runs, and the registry is not asked at all
  // (a subcommand first, as every printed command: npx reads `--no <name> --version` as its own --version)
  const { root, env: lenv } = localProject('installed')
  requests.length = 0
  const ok = await run(`${LOCAL_PREFIX} check --version`, root, { ...lenv, npm_config_registry: registry })
  const version = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8')).version
  expect(ok.code === 0 && ok.out.includes(version) && !ok.out.includes(MARK) && requests.length === 0, '[registry] installed: the printed prefix runs the local dna with no registry request', `${ok.out}\n${requests.join('\n')}`)
  await new Promise((r) => server.close(r))
}

// ── [source] #720 — no command written in dna's own source runs npx on the package without --no:
// not `npx @calibrate-ds/dna …` (npx would install it), and not `npx dna …` outside a comment ──
{
  const bad = []
  for (const dir of ['bin', 'core', 'mcp', 'render']) {
    for (const rel of fs.readdirSync(path.join(PKG, dir), { recursive: true })) {
      if (!String(rel).endsWith('.mjs')) continue
      fs.readFileSync(path.join(PKG, dir, rel), 'utf8').split('\n').forEach((l, i) => {
        const comment = /^\s*(?:\*|\/\/|\/\*)/.test(l)
        if (/\bnpx[ \t]+@calibrate-ds\/dna\b/.test(l) || (!comment && BARE_NPX.test(l))) bad.push(`${dir}/${rel}:${i + 1}: ${l.trim().slice(0, 160)}`)
      })
    }
  }
  expect(bad.length === 0, '[source] every npx command dna prints names @calibrate-ds/dna with --no (doctor\'s CI step and which-dna fix included)', bad.join('\n'))
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
console.log(failures ? `\n✗ npx-commands-686 — ${failures} failure(s)` : '\n✓ npx-commands-686 — no printed command runs the unrelated `dna` package; hook text is printed as dna writes it')
process.exit(failures ? 1 : 0)
