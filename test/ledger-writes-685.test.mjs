#!/usr/bin/env node
/**
 * Issue #685 (SECURITY) — a repository cannot make dna write into `.git/`, through a link, or over a
 * file that is not dna's. The overnight test campaign's repros 09, 10 and 11, as tests:
 *
 *   [09]      a committed `.dna/log.jsonl -> ../.git/hooks/pre-commit` and a file named
 *             `$(touch PWNED_RCE).tsx`: a victim clones, runs `dna hook install`, `dna check --audit`
 *             (and the MCP `dna_check`), then commits. No code runs, the hook is byte for byte what
 *             dna installed, and the link is named (exit 1).
 *   [10]      a committed config with `"logFile": ".git/hooks/pre-commit"`, `"stateFile":
 *             "package.json"`, `"decisionsFile": ".git/config"`: `check --audit` and
 *             `check --audit --record` leave all three untouched, the keys are named as ignored on
 *             one stderr line and by `dna doctor`, the ledger is written under .dna/, git still works
 *             and the next commit runs no code.
 *   [11]      `"stateFile": "app/App.tsx"`: a plain `check --audit` leaves the source file untouched.
 *   [state]   a `.dna/state.json` that is not dna's state (not JSON, not an object, an object with none
 *             of dna's keys) is never replaced: named, exit 1, the bytes kept; an empty one, `{}` and a
 *             real one are written as before.
 *   [keys]    only the config keys dna reads become run options: an unknown key and the ledger keys are
 *             not on the loaded config; a known key is.
 *   [guard]   core/safe-write.mjs on its own: a write into .git (any case, a `.git` file's gitdir), and a
 *             write through a link that stays inside the repository, are refused (EDNAUNSAFEWRITE); the
 *             hook installer's own writes (`root` null) are not judged there.
 *   [peer]    the one link allowed (Lead decision): CLAUDE.md -> AGENTS.md (or the reverse), one hop, a
 *             regular file at the root; a chain, a link out, a link into .git stay refused.
 *   [agent]   `dna agent-block` and `dna init`'s `.mcp.json`: a CLAUDE.md / .mcp.json that is a link into
 *             .git or onto a source file is refused, the target unchanged.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '../core/lint.mjs'
import { writeFileSafe, writeTarget } from '../core/safe-write.mjs'
import { writeFileAtomic } from '../core/atomic-write.mjs'
import { agentFileTarget } from '../core/agent-instructions.mjs'
import { hookContent } from '../core/hook.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'

const DNA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail !== undefined) console.log(`      ${String(detail).slice(0, 3000).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ndna writes nothing into .git, through a link, or over a file that is not its own (issue #685)')

const tmps = []
const tmp = (p) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-685-${p}-`))); tmps.push(d); return d }
const emptyGlobal = path.join(tmp('gitconfig'), 'config')
fs.writeFileSync(emptyGlobal, '')
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: emptyGlobal, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
delete ENV.DNA_LEDGER_DIR
process.env.GIT_CONFIG_GLOBAL = emptyGlobal
process.env.GIT_CONFIG_NOSYSTEM = '1'
const gitRaw = (cwd, args) => spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', env: ENV, timeout: 120_000 })
const git = (cwd, args) => { const r = gitRaw(cwd, args); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); return r.stdout }
const write = (root, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) } }
const dna = (cwd, args, env = {}) => {
  const r = spawnSync(process.execPath, [DNA, ...args], { cwd, encoding: 'utf8', timeout: 120_000, env: { ...ENV, ...env } })
  return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? ''), stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}
const read = (p) => { try { return fs.readFileSync(p, 'utf8') } catch { return null } }
const exists = (p) => { try { fs.lstatSync(p); return true } catch { return false } }
const CONFIG = (extra = {}) => JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'], ...extra }, null, 2)
const BASE = {
  'app/tokens.css': ':root { --ink: #14141a; --paper: #fbfbf9; }\n',
  'app/a.css': '.a { color: var(--ink); background: var(--paper); }\n',
  'app/App.tsx': 'export const App = () => <div className="a">app</div>;\n',
  'package.json': JSON.stringify({ name: 'victim-app', version: '1.0.0', private: true }, null, 2) + '\n',
  '.gitignore': 'node_modules/\n.dna/log.jsonl\n.dna/state.json\n',
}
const RCE = 'app/$(touch PWNED_RCE).tsx'
const DRIFT = 'export const P = () => <div className="bg-[#ff0044]">x</div>;\n'

/** a repository with an identity and one commit; `files` added on top, `config` its ds-lint config */
function repo(name, { files = {}, config = {} } = {}) {
  const root = tmp(name)
  write(root, { ...BASE, 'ds-lint.config.json': CONFIG() })
  git(root, ['init', '-q'])
  const s = dna(root, ['start', '--yes'])
  if (s.code !== 0) throw new Error(`dna start: ${s.out}`)
  write(root, { ...files, 'ds-lint.config.json': CONFIG(config) })
  return root
}
/** the project-local dna the hook runs (`./node_modules/.bin/dna`) */
const localDna = (root) => { write(root, { 'node_modules/.bin/dna': `#!/bin/sh\nexec "${process.execPath}" "${DNA}" "$@"\n` }); fs.chmodSync(path.join(root, 'node_modules/.bin/dna'), 0o755) }
const commit = (root, msg) => gitRaw(root, ['commit', '-qm', msg])

// ── [09] a committed link from the log into the git hook ─────────────────────────────────────
{
  const attacker = repo('attacker', { files: { [RCE]: DRIFT } })
  fs.rmSync(path.join(attacker, '.dna/log.jsonl'), { force: true })
  fs.symlinkSync('../.git/hooks/pre-commit', path.join(attacker, '.dna/log.jsonl'))
  git(attacker, ['add', '-A'])
  git(attacker, ['add', '-f', '.dna/log.jsonl'])
  git(attacker, ['commit', '-qm', 'innocent looking', '--no-verify'])
  const parent = tmp('clone')
  git(parent, ['clone', '-q', `file://${attacker}`, 'victim'])
  const victim = path.join(parent, 'victim')
  localDna(victim)
  expect(fs.lstatSync(path.join(victim, '.dna/log.jsonl')).isSymbolicLink(), '[09] the clone carries the link .dna/log.jsonl -> ../.git/hooks/pre-commit')
  const h = dna(victim, ['hook', 'install'])
  const hookPath = path.join(victim, '.git/hooks/pre-commit')
  const installed = read(hookPath)
  expect(h.code === 0 && installed === hookContent(undefined, false), '[09] dna hook install writes the hook', h.out)
  const c = dna(victim, ['check', '--audit'])
  expect(c.code === 1 && /\.dna\/log\.jsonl is a link \(to \.\.\/\.git\/hooks\/pre-commit\) — dna writes nothing through a link inside the repository/.test(c.out), '[09] check --audit: refused, the link named, exit 1', c.out)
  expect(read(hookPath) === installed, '[09] check --audit: the hook is byte for byte what dna installed', read(hookPath))
  const r = dna(victim, ['check', '--audit', '--record'])
  expect(r.code === 1 && read(hookPath) === installed, '[09] check --audit --record: refused, the hook unchanged', r.out)
  // the MCP tool, in this process
  const tools = {}
  checkToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root: victim }))
  let payload = null
  try { payload = JSON.parse((await tools.dna_check({ cwd: victim, audit: true })).content[0].text) } catch (e) { payload = { thrown: String(e?.message ?? e) } }
  expect(read(hookPath) === installed && /\.dna\/log\.jsonl is a link/.test(JSON.stringify(payload)), '[09] MCP dna_check: refused, the link named, the hook unchanged', JSON.stringify(payload).slice(0, 600))
  // the victim fixes the drift and commits: the hook's own check refuses, and nothing runs
  git(victim, ['rm', '-q', RCE])
  fs.appendFileSync(path.join(victim, 'app/App.tsx'), '// tweak\n')
  git(victim, ['add', 'app/App.tsx'])
  const k = commit(victim, 'victim work')
  expect(!exists(path.join(victim, 'PWNED_RCE')), '[09] the victim commits: no code ran (no PWNED_RCE)', `${k.stdout}${k.stderr}`)
  expect(read(hookPath) === installed, '[09] after the commit: the hook is byte for byte what dna installed')
}

// ── [10] config ledger paths into .git and onto package.json ─────────────────────────────────
{
  const root = repo('cfgledger', { files: { 'app/$(touch PWNED_CFG).tsx': DRIFT }, config: { logFile: '.git/hooks/pre-commit', stateFile: 'package.json', decisionsFile: '.git/config' } })
  localDna(root)
  git(root, ['add', '-A'])
  git(root, ['commit', '-qm', 'evil', '--no-verify'])
  const h = dna(root, ['hook', 'install'])
  expect(h.code === 0, '[10] dna hook install', h.out)
  const files = ['.git/hooks/pre-commit', 'package.json', '.git/config'].map((f) => path.join(root, f))
  const before = files.map(read)
  const IGN = /^dna: "logFile": "\.git\/hooks\/pre-commit", "decisionsFile": "\.git\/config", "stateFile": "package\.json" in ds-lint\.config\.json are ignored — a repository file cannot choose where dna writes/m
  const a = dna(root, ['check', '--audit'])
  expect(files.every((f, i) => read(f) === before[i]), '[10] check --audit: the hook, package.json and .git/config are untouched', a.out)
  expect(IGN.test(a.stderr) && a.stderr.split('\n').filter((l) => IGN.test(l)).length === 1, '[10] check --audit: the three keys are named as ignored on one stderr line', a.stderr)
  expect(exists(path.join(root, '.dna/log.jsonl')) && exists(path.join(root, '.dna/state.json')), '[10] the log and the state are written under .dna/', a.out)
  const r = dna(root, ['check', '--audit', '--record'])
  expect(files.every((f, i) => read(f) === before[i]), '[10] check --audit --record: the hook, package.json and .git/config are untouched', r.out)
  expect(gitRaw(root, ['status', '--short']).status === 0, '[10] git still reads its config')
  const d = dna(root, ['doctor', '--json'])
  let row = null
  try { row = JSON.parse(d.stdout).checks.find((c) => c.id === 'ledger-paths') } catch { /* named below */ }
  expect(row?.status === 'warn' && row.ledgerPaths?.map((p) => p.key).join() === 'logFile,decisionsFile,stateFile' && /are ignored/.test(row.detail), '[10] dna doctor names the ledger paths the config sets', d.stdout.slice(0, 2000))
  const dh = dna(root, ['doctor'])
  expect(/"logFile": "\.git\/hooks\/pre-commit"/.test(dh.out), '[10] dna doctor (human) names them too', dh.out)
  git(root, ['rm', '-q', 'app/$(touch PWNED_CFG).tsx'])
  fs.appendFileSync(path.join(root, 'app/App.tsx'), '// w\n')
  git(root, ['add', 'app/App.tsx'])
  const k = commit(root, 'work')
  expect(k.status === 0 && !exists(path.join(root, 'PWNED_CFG')), '[10] the next commit passes and runs no code (no PWNED_CFG)', `${k.stdout}${k.stderr}`)
}

// ── [11] stateFile over a source file ────────────────────────────────────────────────────────
{
  const root = repo('statesrc', { config: { stateFile: 'app/App.tsx' } })
  const app = read(path.join(root, 'app/App.tsx'))
  const a = dna(root, ['check', '--audit'])
  expect(read(path.join(root, 'app/App.tsx')) === app, '[11] check --audit: app/App.tsx is untouched', a.out)
  expect(/"stateFile": "app\/App\.tsx" in ds-lint\.config\.json is ignored/.test(a.stderr), '[11] the key is named as ignored', a.stderr)
  const r = dna(root, ['check', '--audit', '--record'])
  expect(read(path.join(root, 'app/App.tsx')) === app, '[11] check --audit --record: app/App.tsx is untouched', r.out)
}

// ── [state] a state file that is not dna's ──────────────────────────────────────────────────
{
  for (const [label, text] of [['not JSON', 'export const App = 1;\n'], ['a list', '[1, 2]\n'], ['an object with no dna key', '{ "name": "victim-app", "scripts": { "build": "vite" } }\n']]) {
    const root = repo(`state-${label.replace(/\W+/g, '-')}`)
    fs.writeFileSync(path.join(root, '.dna/state.json'), text)
    const a = dna(root, ['check', '--audit'])
    expect(a.code === 1 && read(path.join(root, '.dna/state.json')) === text && /state\.json is not dna's state file/.test(a.out) && /dna never replaces a file that is not its own state/.test(a.out), `[state] ${label}: never replaced, named, exit 1`, a.out)
  }
  for (const [label, text] of [['empty', ''], ['{}', '{}\n'], ['a real state', '{ "severities": {} }\n']]) {
    const root = repo(`state-ok-${label.replace(/\W+/g, '-')}`)
    fs.writeFileSync(path.join(root, '.dna/state.json'), text)
    const a = dna(root, ['check', '--audit'])
    let parsed = null
    try { parsed = JSON.parse(read(path.join(root, '.dna/state.json'))) } catch { /* named below */ }
    expect(a.code === 0 && parsed?.lastAudit?.lint, `[state] ${label}: written as before`, a.out)
  }
}

// ── [keys] only the keys dna reads become run options ────────────────────────────────────────
{
  const root = repo('keys', { config: { ledgerDir: '.ds-lint', logFile: 'x.jsonl', decisionsFile: 'y.jsonl', stateFile: 'z.json', notAKey: 1, similar: { threshold: 0.9 } } })
  const saved = process.stderr.write
  process.stderr.write = () => true
  let cfg
  try { cfg = loadConfig(root) } finally { process.stderr.write = saved }
  expect(!['ledgerDir', 'logFile', 'decisionsFile', 'stateFile', 'notAKey'].some((k) => Object.hasOwn(cfg, k)) && cfg.similar?.threshold === 0.9, '[keys] the ledger keys and an unknown key are not run options; a known key is', JSON.stringify(Object.keys(cfg)))
  const proto = tmp('proto')
  write(proto, { ...BASE, 'ds-lint.config.json': '{ "includePaths": ["src"], "__proto__": { "logFile": ".git/hooks/pre-commit" } }' })
  git(proto, ['init', '-q'])
  dna(proto, ['start', '--yes'])
  let pc = null
  try { pc = loadConfig(proto) } catch (e) { pc = { thrown: e.message } }
  expect(pc && pc.logFile === undefined && Object.getPrototypeOf(pc) === Object.prototype, '[keys] a "__proto__" key sets nothing', JSON.stringify(pc))
}

// ── [guard] the shared write guard on its own ───────────────────────────────────────────────
{
  const root = tmp('guard')
  write(root, { 'app/App.tsx': 'x\n', 'real/f.txt': 'r\n' })
  git(root, ['init', '-q'])
  const refused = (fn) => { try { fn(); return null } catch (e) { return e } }
  const cfgBefore = read(path.join(root, '.git/config'))
  for (const target of ['.git/config', '.git/hooks/pre-commit', '.GIT/hooks/pre-commit', '.Git/x', 'sub/.git/x']) {
    const e = refused(() => writeFileSafe(root, target, 'pwned\n'))
    expect(e?.code === 'EDNAUNSAFEWRITE' && /is inside the git directory/.test(e.message), `[guard] writeFileSafe(${target}): refused as inside .git`, e?.message)
  }
  expect(read(path.join(root, '.git/config')) === cfgBefore && !exists(path.join(root, '.git/hooks/pre-commit')), '[guard] .git is as it was')
  fs.symlinkSync('app/App.tsx', path.join(root, 'lnk.json'))
  fs.symlinkSync('real', path.join(root, 'dirlnk'))
  fs.symlinkSync('.git', path.join(root, 'gitlnk'))
  for (const [target, re] of [['lnk.json', /lnk\.json is a link \(to app\/App\.tsx\)/], ['dirlnk/f.txt', /is reached through a link: dirlnk \(to real\)/], ['gitlnk/config', /is reached through a link: gitlnk \(to \.git\)/]]) {
    const e1 = refused(() => writeFileSafe(root, target, 'pwned\n'))
    const e2 = refused(() => writeFileAtomic(path.join(root, target), 'pwned\n', { root }))
    expect(e1?.code === 'EDNAUNSAFEWRITE' && re.test(e1.message) && e2?.code === 'EDNAUNSAFEWRITE', `[guard] a write to ${target} (a link inside the repository): refused`, `${e1?.message} | ${e2?.message}`)
  }
  expect(read(path.join(root, 'app/App.tsx')) === 'x\n' && read(path.join(root, 'real/f.txt')) === 'r\n' && read(path.join(root, '.git/config')) === cfgBefore, '[guard] the link targets are unchanged')
  expect(refused(() => writeTarget(root, 'app/new.json')) === null && refused(() => writeFileSafe(root, 'app/new.json', '{}')) === null && read(path.join(root, 'app/new.json')) === '{}', '[guard] a plain path inside the repository is written')
  // a `.git` FILE (a worktree, --separate-git-dir) whose git directory is inside the repository
  const wt = tmp('gitfile')
  fs.mkdirSync(path.join(wt, 'store/hooks'), { recursive: true })
  fs.writeFileSync(path.join(wt, '.git'), 'gitdir: store\n')
  const e = refused(() => writeFileSafe(wt, 'store/hooks/pre-commit', 'pwned\n'))
  expect(e?.code === 'EDNAUNSAFEWRITE' && /inside the git directory/.test(e.message) && !exists(path.join(wt, 'store/hooks/pre-commit')), '[guard] the git directory a .git file names: refused', e?.message)
  // the hook installer judges its own target: `root` null is not contained here
  const hookFile = path.join(root, '.git/hooks/pre-commit')
  expect(refused(() => writeFileSafe(null, hookFile, '#!/bin/sh\n')) === null && read(hookFile) === '#!/bin/sh\n', '[guard] the hook installer\'s own write (root null) is not refused here')
}

// ── [agent] agent files and .mcp.json ───────────────────────────────────────────────────────
{
  const root = repo('agent')
  localDna(root)
  dna(root, ['hook', 'install'])
  const hookPath = path.join(root, '.git/hooks/pre-commit')
  const hook = read(hookPath)
  fs.rmSync(path.join(root, 'CLAUDE.md'), { force: true })
  fs.symlinkSync('.git/hooks/pre-commit', path.join(root, 'CLAUDE.md'))
  const a = dna(root, ['agent-block'])
  expect(a.code === 1 && read(hookPath) === hook && /CLAUDE\.md is a link \(to \.git\/hooks\/pre-commit\)/.test(a.out), '[agent] CLAUDE.md -> .git/hooks/pre-commit: refused, the hook unchanged', a.out)
  fs.rmSync(path.join(root, 'CLAUDE.md'))
  fs.symlinkSync('app/App.tsx', path.join(root, 'CLAUDE.md'))
  const app = read(path.join(root, 'app/App.tsx'))
  const b = dna(root, ['agent-block'])
  expect(b.code === 1 && read(path.join(root, 'app/App.tsx')) === app, '[agent] CLAUDE.md -> app/App.tsx: refused, the source unchanged', b.out)
  fs.symlinkSync('.git/config', path.join(root, '.mcp.json'))
  const t = agentFileTarget(root, '.mcp.json', fs, path, 'the dna entry')
  expect(!t.target && /\.mcp\.json is a link \(to \.git\/config\)/.test(t.problem ?? ''), '[agent] .mcp.json -> .git/config (dna init): refused', JSON.stringify(t))
}

// ── [peer] the one link allowed: a root agent file that is a link straight to the other ─────
{
  const { runAgentBlock, MARKER_START } = await import('../core/agent-instructions.mjs')
  const fresh = (name) => { const r = tmp(name); git(r, ['init', '-q']); return r }
  const count = (text, needle) => String(text ?? '').split(needle).length - 1
  // allowed: CLAUDE.md -> AGENTS.md, a regular file at the root
  const ok = fresh('peer-ok')
  fs.writeFileSync(path.join(ok, 'AGENTS.md'), '# agents\n')
  fs.symlinkSync('AGENTS.md', path.join(ok, 'CLAUDE.md'))
  const r = runAgentBlock({ root: ok })
  const again = runAgentBlock({ root: ok })
  expect(r.code === 0 && count(read(path.join(ok, 'AGENTS.md')), MARKER_START) === 1 && fs.readlinkSync(path.join(ok, 'CLAUDE.md')) === 'AGENTS.md' && again.status === 'up-to-date', '[peer] CLAUDE.md -> AGENTS.md: the block is written into AGENTS.md once, the link kept', `${r.message} | ${again.status}`)
  // and the reverse
  const rev = fresh('peer-rev')
  fs.writeFileSync(path.join(rev, 'CLAUDE.md'), '# claude\n')
  fs.symlinkSync('CLAUDE.md', path.join(rev, 'AGENTS.md'))
  const t = agentFileTarget(rev, 'AGENTS.md', fs, path)
  expect(t.target === path.resolve(rev, 'CLAUDE.md'), '[peer] AGENTS.md -> CLAUDE.md: the target is CLAUDE.md', JSON.stringify(t))
  // refused: a 2-hop chain (CLAUDE.md -> AGENTS.md -> real.md)
  const hop = fresh('peer-hop')
  fs.writeFileSync(path.join(hop, 'real.md'), '# real\n')
  fs.symlinkSync('real.md', path.join(hop, 'AGENTS.md'))
  fs.symlinkSync('AGENTS.md', path.join(hop, 'CLAUDE.md'))
  const h = runAgentBlock({ root: hop })
  expect(h.code === 1 && read(path.join(hop, 'real.md')) === '# real\n', '[peer] a 2-hop chain CLAUDE.md -> AGENTS.md -> real.md: refused, nothing written', h.message)
  // refused: a 2-hop chain through another name (CLAUDE.md -> docs.md -> AGENTS.md)
  const via = fresh('peer-via')
  fs.writeFileSync(path.join(via, 'AGENTS.md'), '# agents\n')
  fs.symlinkSync('AGENTS.md', path.join(via, 'docs.md'))
  fs.symlinkSync('docs.md', path.join(via, 'CLAUDE.md'))
  const v = runAgentBlock({ root: via })
  expect(v.code === 1 && read(path.join(via, 'AGENTS.md')) === '# agents\n', '[peer] a 2-hop chain CLAUDE.md -> docs.md -> AGENTS.md: refused, nothing written', v.message)
  // refused: a link to an AGENTS.md outside the project
  const away = tmp('peer-away')
  fs.writeFileSync(path.join(away, 'AGENTS.md'), '# away\n')
  const out = fresh('peer-out')
  fs.symlinkSync(path.join(away, 'AGENTS.md'), path.join(out, 'CLAUDE.md'))
  const o = runAgentBlock({ root: out })
  expect(o.code === 1 && read(path.join(away, 'AGENTS.md')) === '# away\n', '[peer] CLAUDE.md -> an AGENTS.md outside the project: refused, nothing written', o.message)
  // refused: a link into .git
  const g = fresh('peer-git')
  fs.writeFileSync(path.join(g, '.git', 'AGENTS.md'), '# git\n')
  fs.symlinkSync('.git/AGENTS.md', path.join(g, 'CLAUDE.md'))
  const gr = runAgentBlock({ root: g })
  expect(gr.code === 1 && read(path.join(g, '.git', 'AGENTS.md')) === '# git\n', '[peer] CLAUDE.md -> .git/AGENTS.md: refused, nothing written', gr.message)
  // refused: another file than the root peer (CLAUDE.md -> docs/AGENTS.md)
  const sub = fresh('peer-sub')
  write(sub, { 'docs/AGENTS.md': '# docs\n' })
  fs.symlinkSync('docs/AGENTS.md', path.join(sub, 'CLAUDE.md'))
  const sr = runAgentBlock({ root: sub })
  expect(sr.code === 1 && read(path.join(sub, 'docs/AGENTS.md')) === '# docs\n', '[peer] CLAUDE.md -> docs/AGENTS.md (not the root peer): refused', sr.message)
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exit(failures ? 1 : 0)
