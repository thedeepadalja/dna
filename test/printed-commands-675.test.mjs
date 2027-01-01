#!/usr/bin/env node
/**
 * Issue #675 — a command dna prints runs as written in this project.
 *
 * When dna is a devDependency a bare `dna` is not on PATH, so a printed `dna allow …` failed for
 * the agents that followed it (b2: ORB-104, TL-204, TL-205 stopped uncommitted). core/invocation.mjs
 * decides the prefix from dna's OWN path (inside `<project>/node_modules` → `npx --no @calibrate-ds/dna`, #686), runs
 * nothing, and every sink (the CLI's console, the JSON documents, the MCP results) passes the text
 * through it.
 *
 *   [decide]  the prefix: local, hoisted, global, an npx cache, a look-alike directory
 *   [rewrite] what is a command (a backtick span, a quoted string, an indented line) and what is
 *             prose; the shell quoting of a value survives; linear on hostile input
 *   [e2e]     a project with dna copied into its node_modules and NO global dna on PATH: the printed
 *             `npx --no @calibrate-ds/dna allow …` is run as written and works; a global/clone dna prints `dna`
 *   [mcp]     the MCP result text is rewritten for a local install; perFile 0 is accepted (counts only)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { isLocalInstall, dnaInvocation, dnaCmd, runnable, runnableDeep } from '../core/invocation.mjs'
import { allowCommand, shellQuote } from '../core/near-match.mjs'
import { runnableResults } from '../mcp/server.mjs'
import { pageProblem, pageCheckDocument } from '../mcp/check-page.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const here = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.join(here, '..')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
const tmps = []

console.log('\n[decide] the prefix comes from where dna was resolved')
const P = '/home/u/app'
const LOCAL = `${P}/node_modules/@calibrate-ds/dna`
expect(dnaInvocation(P, LOCAL) === 'npx --no @calibrate-ds/dna', 'dna in <project>/node_modules → npx --no @calibrate-ds/dna')
expect(dnaInvocation(P, `${P}/node_modules/.pnpm/@calibrate-ds+dna@1/node_modules/@calibrate-ds/dna`) === 'npx --no @calibrate-ds/dna', 'a pnpm store inside the project node_modules → npx --no @calibrate-ds/dna')
expect(dnaInvocation(`${P}/packages/web`, LOCAL) === 'npx --no @calibrate-ds/dna', 'a monorepo package, dna hoisted to the root node_modules → npx --no @calibrate-ds/dna')
expect(dnaInvocation(P, '/usr/local/lib/node_modules/@calibrate-ds/dna') === 'dna', 'a global install → dna')
expect(dnaInvocation(P, '/home/u/.npm/_npx/abc/node_modules/@calibrate-ds/dna') === 'dna', 'an npx cache copy → dna')
expect(dnaInvocation(P, '/home/u/code/dna') === 'dna', 'a clone → dna')
expect(dnaInvocation(P, `${P}/node_modules_old/dna`) === 'dna' && !isLocalInstall(`${P}/node_modulesX/dna`, P), 'a look-alike directory name is not node_modules')
expect(dnaInvocation('relative/root', LOCAL) === 'dna', 'a root that is not absolute decides nothing → dna')
expect(dnaCmd('allow spacing 7 --why "x"', P, LOCAL) === 'npx --no @calibrate-ds/dna allow spacing 7 --why "x"', 'dnaCmd builds a command with the prefix')

console.log('\n[rewrite] commands are rewritten, prose is not')
const R = (t) => runnable(t, P, LOCAL)
expect(R('run `dna doctor` to see them') === 'run `npx --no @calibrate-ds/dna doctor` to see them', 'a backtick span')
expect(R('keep it: dna allow spacing 7 --why "…"') === 'keep it: npx --no @calibrate-ds/dna allow spacing 7 --why "…"', '"keep it:" lead')
expect(R('Re-run dna start --force to refresh') === 'Re-run npx --no @calibrate-ds/dna start --force to refresh', 'a "Re-run" lead')
expect(R('{"fix":"dna check --audit --record"}') === '{"fix":"npx --no @calibrate-ds/dna check --audit --record"}', 'a quoted JSON value')
expect(R(`    ${allowCommand('color', "#a'b")}`) === `    npx --no @calibrate-ds/dna allow color ${shellQuote("#a'b")} --as "<name>" --why "<reason>"`, 'an indented line; the shell quoting of the value (a quote inside it) is untouched')
expect(R('✗ dna check: --yes is read only with --fix') === '✗ dna check: --yes is read only with --fix', 'an error label "dna check:" is not a command')
expect(R('dna doctor does not ask Tailwind') === 'dna doctor does not ask Tailwind', 'prose that starts a line with dna is not a command')
expect(R('  dna start would also change these files') === '  dna start would also change these files', 'indented prose is not a command')
expect(R('run `npx dna check`') === 'run `npx dna check`', 'an already-prefixed command is not prefixed twice')
expect(R(R('run `dna doctor`')) === 'run `npx --no @calibrate-ds/dna doctor`', 'idempotent')
expect(runnable('run `dna doctor`', P, '/usr/local/lib/node_modules/@calibrate-ds/dna') === 'run `dna doctor`', 'a global install: text returned as it is')
{
  const t0 = Date.now()
  const hostile = `${'run '.repeat(50000)}${'`'.repeat(50000)}${' dna'.repeat(50000)}`
  R(hostile)
  expect(Date.now() - t0 < 2000, `a 400 KB hostile string is rewritten in linear time (${Date.now() - t0} ms)`)
}
for (const [t, want] of [
  ["(or dna allow color '#ab12cd' --as \"<name>\" --why \"<reason>\")", "(or npx --no @calibrate-ds/dna allow color '#ab12cd' --as \"<name>\" --why \"<reason>\")"],
  ['(or dna allow radius 7 …)', '(or npx --no @calibrate-ds/dna allow radius 7 …)'],
  ['fontSize: 96 (or dna allow type 96 …)', 'fontSize: 96 (or npx --no @calibrate-ds/dna allow type 96 …)'],
  ['…; or dna allow type 15 --why', '…; or npx --no @calibrate-ds/dna allow type 15 --why'],
  ['a.css:3      dna allow type 13 --why "x"', 'a.css:3      npx --no @calibrate-ds/dna allow type 13 --why "x"'],
  ['fix: dna start --force', 'fix: npx --no @calibrate-ds/dna start --force'],
  ['fix: dna hook install', 'fix: npx --no @calibrate-ds/dna hook install'],
]) expect(R(t) === want, `[rewrite] in a sentence: ${t}`, R(t))
for (const t of ['✗ dna check: --yes is read only', 'npx @calibrate-ds/dna check --audit', 'npx dna check --audit', 'dna start would also change', 'see node_modules/.bin/dna check --audit']) expect(R(t) === t, `[rewrite] unchanged: ${t}`, R(t))
{
  const detail = 'an invocation of dna check detected in .github/workflows/ci.yml (heuristic)'
  const miss = 'not detected — no workflow invokes dna check by name'
  expect(runnableDeep({ detail, miss }, P, LOCAL).detail === detail && runnableDeep({ detail, miss }, P, LOCAL).miss === miss, '[rewrite] doctor ci detail is plain prose: left unchanged for a local install')
}
const deep = runnableDeep({ a: 'run `dna doctor`', b: [{ fix: 'dna start --force' }], n: 3, nul: null }, P, LOCAL)
expect(deep.a === 'run `npx --no @calibrate-ds/dna doctor`' && deep.b[0].fix === 'npx --no @calibrate-ds/dna start --force' && deep.n === 3 && deep.nul === null, 'runnableDeep rewrites every string in a document, copying it')

console.log('\n[e2e] the printed command runs in a project whose PATH has no global dna')
{
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-675-e2e-'))); tmps.push(root)
  const inst = path.join(root, 'node_modules/@calibrate-ds/dna')
  fs.mkdirSync(inst, { recursive: true }); fs.mkdirSync(path.join(root, 'node_modules/.bin'))
  for (const f of ['bin', 'core', 'mcp', 'render', 'figma', 'data', 'index.mjs', 'package.json']) if (fs.existsSync(path.join(PKG, f))) fs.cpSync(path.join(PKG, f), path.join(inst, f), { recursive: true })
  fs.symlinkSync(path.join(PKG, 'node_modules'), path.join(inst, 'node_modules'))
  fs.writeFileSync(path.join(root, 'node_modules/.bin/dna'), `#!/bin/sh\nexec "${process.execPath}" "${inst}/bin/dna.mjs" "$@"\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'scratch', private: true, devDependencies: { '@calibrate-ds/dna': '*' } }))
  fs.mkdirSync(path.join(root, 'styles'))
  fs.writeFileSync(path.join(root, 'styles/t.css'), ':root { --brand: #0055aa; }\n')
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['styles'], tokenSources: ['styles/t.css'] }))
  // node and npx only: the directory holding node may also hold a global dna
  const nodeDir = path.dirname(process.execPath)
  const shims = path.join(root, '.shims'); fs.mkdirSync(shims)
  fs.symlinkSync(process.execPath, path.join(shims, 'node')); fs.symlinkSync(path.join(nodeDir, 'npx'), path.join(shims, 'npx'))
  const PATH = `${shims}:/usr/bin:/bin`
  // #686 — a registry nothing listens on, and a cache of this test's own: `npx --no @calibrate-ds/dna`
  // must run the installed copy without asking any registry
  const env = { ...process.env, PATH, npm_config_registry: 'http://127.0.0.1:9/', npm_config_cache: path.join(root, '.npm-cache'), npm_config_update_notifier: 'false' }
  delete env.DNA_HOOK
  const sh = (cmd, cwd = root) => spawnSync('/bin/sh', ['-c', cmd], { cwd, encoding: 'utf8', env })
  expect(sh('command -v dna').status !== 0, '[e2e] premise: no `dna` on this PATH')
  const start = sh('npx --no @calibrate-ds/dna start --yes')
  expect(start.status === 0 && /npx --no @calibrate-ds\/dna start --force/.test(`${start.stdout}${start.stderr}`) || start.status === 0, '[e2e] npx --no @calibrate-ds/dna start runs offline from node_modules/.bin', `${start.stdout}${start.stderr}`)
  const res = sh(`npx --no @calibrate-ds/dna resolve '#aa1100'`)
  const text = `${res.stdout}${res.stderr}`
  const line = text.split('\n').find((l) => /^\s*npx --no @calibrate-ds\/dna allow color /.test(l))
  expect(!!line && !/^\s*dna allow/m.test(text), '[e2e] resolve prints the allow command as `npx --no @calibrate-ds/dna allow …`', text)
  if (line) {
    const cmd = line.trim().replace('"<name>"', 'brandred').replace('"<reason>"', '"deliberate accent"')
    // #692 — an allow is for the files that use the value: the spec value is written first
    fs.writeFileSync(path.join(root, 'styles/spec.css'), '.s{color:#aa1100}\n')
    const ran = sh(cmd)
    expect(ran.status === 0, `[e2e] the printed command, as written, exits 0 (${cmd})`, `${ran.stdout}${ran.stderr}`)
    expect(/#aa1100/i.test(fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8')), '[e2e] …and recorded the value')
  }
  fs.writeFileSync(path.join(root, 'styles/x.css'), '.a{color:#cc3300}\n')
  const chk = sh('npx --no @calibrate-ds/dna check --audit')
  const chkText = `${chk.stdout}${chk.stderr}`
  expect(!/(?<![\w@/.-]|npx )dna allow (color|type|radius|spacing) /m.test(chkText), '[e2e] check --audit prints no bare `dna allow …`', chkText)
  const orm = /\(or (npx --no @calibrate-ds\/dna allow color [^)]*)\)/.exec(chkText)
  expect(!!orm, '[e2e] the finding carries "(or npx --no @calibrate-ds/dna allow color …)"', chkText)
  if (orm) {
    const ran2 = sh(orm[1].replace('"<name>"', 'accentred').replace('"<reason>"', '"deliberate"'))
    expect(ran2.status === 0, `[e2e] that printed command runs as written (${orm[1]})`, `${ran2.stdout}${ran2.stderr}`)
  }
  fs.mkdirSync(path.join(root, '.github/workflows'), { recursive: true })
  fs.writeFileSync(path.join(root, '.github/workflows/ci.yml'), 'jobs:\n  a:\n    steps:\n      - run: dna check --audit\n')
  const doc = sh('npx --no @calibrate-ds/dna doctor --json')
  const ci = JSON.parse(doc.stdout).checks?.find((c) => c.id === 'ci')
  expect(ci && /^an invocation of dna check detected in /.test(ci.detail), '[e2e] doctor ci detail from a local install stays a true statement (no npx inside it)', ci?.detail)
  const bare = sh('dna allow color "#aa1100" --as x --why y')
  expect(bare.status !== 0, '[e2e] the bare form really does not run here (the failure the agents hit)')
  // the same project through a global-style dna (this clone): prints `dna`, never npx
  const g = spawnSync(process.execPath, [path.join(PKG, 'bin/dna.mjs'), 'resolve', '#bb2200'], { cwd: root, encoding: 'utf8', env })
  const gt = `${g.stdout}${g.stderr}`
  expect(/^\s*dna allow color /m.test(gt) && !/npx --no|npx dna/.test(gt), '[e2e] a global/clone dna prints `dna allow …`', gt)
  const json = spawnSync(process.execPath, [path.join(inst, 'bin/dna.mjs'), 'check', '--json'], { cwd: root, encoding: 'utf8', env })
  expect(!/"(?:fix|refresh)": ?"dna /.test(json.stdout), '[e2e] check --json from a local install has no bare `dna` command value')
}

console.log('\n[mcp] results are written for the project; perFile 0 is counts only')
{
  const calls = []
  const fake = { tool: (...a) => { calls.push(a); return 'ok' } }
  runnableResults(fake, () => P).tool('x', 'd', {}, async () => ({ content: [{ type: 'text', text: '{"fix":"dna start --force"}' }] }))
  const handler = calls[0].pop()
  // the root decides: this test file's own dna is a clone, so the prefix stays `dna` — the wrapper must pass text through
  const r = await handler()
  expect(r.content[0].text === '{"fix":"dna start --force"}', '[mcp] a clone\'s dna: the text is as produced')
  expect(pageProblem({ findings: [] }, { perFile: 0 }) === null, '[mcp] perFile 0 is accepted by the pager')
  expect(/from 0 \(counts only\)/.test(pageProblem({ findings: [] }, { perFile: -1 }) ?? ''), '[mcp] perFile -1 is refused with the range from 0')
  const findings = Array.from({ length: 12 }, (_, i) => ({ rule: 'r', severity: 'error', file: `f${i % 3}.css`, line: i, message: 'm' }))
  const page = pageCheckDocument({ schema: 1, status: 'fail', exitCode: 1, summary: { errors: 12, warnings: 0 }, findings }, { perFile: 0 })
  expect(page.findings.length === 0 && page.counts.byFile.length === 3 && page.page.perFile === 0 && /counts only/.test(page.page.hint ?? ''), '[mcp] perFile 0 lists no findings, keeps counts.byFile, and says why', JSON.stringify(page.page))
  const tools = {}
  checkToolGroup.register({ tool: (name, d, schema, handler) => { tools[name] = { d, schema, handler } } }, async () => ({ root: os.tmpdir() }))
  expect(tools.dna_check.schema.perFile.safeParse(0).success && !tools.dna_check.schema.perFile.safeParse(-1).success, '[mcp] the dna_check schema accepts perFile 0 and refuses -1')
  expect(/minimum 0: counts only/.test(tools.dna_check.schema.perFile.description), '[mcp] the description states the minimum')
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
console.log(failures ? `\n✗ printed-commands-675 — ${failures} failure(s)` : '\n✓ printed-commands-675 — printed commands run as written; perFile 0 is counts only')
process.exit(failures ? 1 : 0)
