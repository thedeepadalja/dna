#!/usr/bin/env node
/**
 * Issue #653 — a repository file can never send dna's WRITES outside the repository.
 *
 *   [hostile]   a ds-lint.config.json with "ledger": { "allowOutside": true } and a ledger path at an
 *               rc file outside the repository (a file named `app/$(touch PWNED).css` in it): dna
 *               check / similar / doctor / start write nothing there, exit 1, and the ignored key is
 *               named on one stderr line; with the ledger inside, the key is named and the run goes on
 *   [user]      --ledger-dir=<abs dir> / DNA_LEDGER_DIR: the ledger is written there (the flag outranks
 *               the env); a relative path, a link, a ledger file there that is a link or a FIFO: named,
 *               exit 1, nothing written
 *   [links]     .dna/log.jsonl, state.json, usage.json, identity.yaml inside the repository that are
 *               links leading outside: refused, named, the outside file unchanged
 *   [prims]     core/safe-write.mjs and the writers on their own: writeFileAtomic / appendLinesChunked /
 *               writeFileSafe refuse a link leading outside (EDNAUNSAFEWRITE), follow one that stays
 *               inside, never block on a FIFO
 *   [setup]     a ds-lint.config.json link to a JSON file outside (dna allow family --yes), a .gitignore
 *               link outside (dna start --yes), a manifest file link outside (gen-manifest), a seed
 *               outside (dna allow): refused, named, unchanged
 *   [hook]      a repository's core.hooksPath pointing outside: dna hook install (--force too) writes
 *               nothing there
 *   [fix]       dna check --fix --yes with a source that is a link to an outside file: unchanged
 *   [escape]    a ledger path with ESC/BEL: check's ✗ line and doctor's rules line print it escaped
 *   [control]   a normal repository: no ignored line, no ℹ ledger line, the ledger under .dna/
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { writeFileAtomic } from '../core/atomic-write.mjs'
import { appendLinesChunked } from '../core/lint.mjs'
import { writeFileSafe, writeTarget, openForWrite } from '../core/safe-write.mjs'

const DNA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).slice(0, 3000).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ndna writes stay inside the repository (issue #653)')

const tmps = []
const tmp = (p) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-653-${p}-`))); tmps.push(d); return d }
const SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']
const git = (cwd, args) => execFileSync('git', [...SAFE, ...args], { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
const write = (root, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) } }
const ENV = { ...process.env }
delete ENV.DNA_LEDGER_DIR
const dna = (cwd, args, env = {}) => {
  const r = spawnSync(process.execPath, [DNA, ...args], { cwd, encoding: 'utf8', timeout: 60_000, env: { ...ENV, ...env } })
  return { code: r.status, signal: r.signal, out: (r.stdout ?? '') + (r.stderr ?? ''), stdout: r.stdout ?? '', stderr: r.stderr ?? '', timedOut: r.error?.code === 'ETIMEDOUT' }
}
const read = (p) => { try { return fs.readFileSync(p, 'utf8') } catch { return null } }
const RC = 'export PATH="$PATH"\n'
const IGNORED = /^dna: ledger\.allowOutside in ds-lint\.config\.json is ignored — a repository file cannot send dna's writes outside the repository; to keep the ledger outside the project, pass --ledger-dir=<absolute directory> or set DNA_LEDGER_DIR$/m
const CONFIG = (extra = {}) => JSON.stringify({ engine: 'old', includePaths: ['app'], tokenSources: ['app/tokens.css'], ...extra }, null, 2)
const TOKENS = ':root { --ink: #14141a; }\n'
const CSS = '.a { color: var(--ink); padding: 13px; }\n'
const PWNED = 'app/$(touch PWNED).css'

/** a repository with an identity, a finding in a file with a hostile name, and `extra` in its config */
function repo(name, extra = {}) {
  const root = tmp(name)
  write(root, { 'app/tokens.css': TOKENS, 'app/a.css': CSS, [PWNED]: '.p { color: #ff0000; }\n', 'ds-lint.config.json': CONFIG() })
  git(root, ['init', '-q'])
  dna(root, ['start', '--yes'])
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), CONFIG(extra))
  return root
}
const noPwned = (...dirs) => dirs.every((d) => !fs.existsSync(path.join(d, 'PWNED')))

// ── [hostile] ───────────────────────────────────────────────────────────────────────────────
{
  const home = tmp('home')
  const rc = path.join(home, '.zshrc')
  for (const key of ['logFile', 'decisionsFile', 'stateFile', 'ledgerDir']) {
    fs.writeFileSync(rc, RC)
    const value = key === 'ledgerDir' ? home : rc
    const root = repo(`hostile-${key}`, { ledger: { allowOutside: true }, [key]: value })
    const r = dna(root, ['check', '--record', '--audit'])
    expect(r.code === 1 && read(rc) === RC && fs.readdirSync(home).join() === '.zshrc', `[hostile] ${key} at an rc file outside + allowOutside: check --audit writes nothing there, exit 1`, r.out)
    expect(IGNORED.test(r.stderr) && r.stderr.split('\n').filter((l) => IGNORED.test(l)).length === 1, `[hostile] ${key}: the ignored key is named on one stderr line`, r.stderr)
    expect(r.out.includes(`"${key}"`) && /outside the project/.test(r.out) && /--ledger-dir=<absolute directory>/.test(r.out), `[hostile] ${key}: the refusal names the key, and the user-side opt-in`, r.out)
    for (const args of [['similar', '--audit'], ['doctor'], ['check'], ['start', '--force', '--yes']]) {
      const o = dna(root, args)
      expect(read(rc) === RC && fs.readdirSync(home).join() === '.zshrc' && !o.timedOut, `[hostile] ${key}: dna ${args.join(' ')} writes nothing outside either`, o.out)
    }
    expect(noPwned(root, home, process.cwd()), `[hostile] ${key}: the hostile file name ran nothing`)
  }
  // the key with the ledger inside: named, ignored, the run goes on and writes under .dna/
  const root = repo('hostile-inside', { ledger: { allowOutside: true } })
  const r = dna(root, ['check', '--record', '--audit'])
  expect(r.code === 1 && IGNORED.test(r.stderr) && fs.existsSync(path.join(root, '.dna/log.jsonl')) && /off-grid|padding/.test(r.stdout), '[hostile] allowOutside with the ledger inside: named, ignored, the check runs and writes .dna/log.jsonl', r.out)
}

// ── [user] ──────────────────────────────────────────────────────────────────────────────────
{
  const root = repo('user')
  const viaFlag = path.join(tmp('user-flag'), 'ledger')
  const r = dna(root, ['check', '--record', '--audit', `--ledger-dir=${viaFlag}`])
  expect(['log.jsonl', 'decisions.jsonl', 'state.json'].every((f) => fs.existsSync(path.join(viaFlag, f))) && !fs.existsSync(path.join(root, '.dna/log.jsonl')), '[user] --ledger-dir: log, decisions and state are written there, not under .dna/', r.out)
  expect(r.stdout.includes(`ℹ ledger directory from --ledger-dir — dna writes outside the project: log → ${path.join(viaFlag, 'log.jsonl')}`), '[user] ...and the output says where', r.stdout)
  const viaEnv = tmp('user-env')
  const e = dna(root, ['check', '--record', '--audit'], { DNA_LEDGER_DIR: viaEnv })
  expect(fs.existsSync(path.join(viaEnv, 'log.jsonl')) && e.stdout.includes('ℹ ledger directory from DNA_LEDGER_DIR'), '[user] DNA_LEDGER_DIR: the same', e.out)
  const both = tmp('user-both')
  const envLog = read(path.join(viaEnv, 'log.jsonl'))
  const b = dna(root, ['check', '--record', '--audit', `--ledger-dir=${both}`], { DNA_LEDGER_DIR: viaEnv })
  expect(fs.existsSync(path.join(both, 'log.jsonl')) && read(path.join(viaEnv, 'log.jsonl')) === envLog && b.stdout.includes('from --ledger-dir'), '[user] the flag outranks the env variable', b.out)
  // no config file at all (dna's defaults): the user's directory too
  const noCfg = repo('user-nocfg')
  fs.rmSync(path.join(noCfg, 'ds-lint.config.json'))
  const nc = tmp('user-nocfg-ledger')
  dna(noCfg, ['check', '--record', '--audit', `--ledger-dir=${nc}`])
  expect(fs.existsSync(path.join(nc, 'state.json')) && !fs.existsSync(path.join(noCfg, '.dna/state.json')), '[user] with no config file, the ledger goes to the user\'s directory too')
  // the config's ledger keys give way to the user's directory
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), CONFIG({ logFile: 'var/run.jsonl' }))
  const k = tmp('user-keys')
  const kr = dna(root, ['check', '--record', '--audit', `--ledger-dir=${k}`])
  expect(fs.existsSync(path.join(k, 'log.jsonl')) && !fs.existsSync(path.join(root, 'var/run.jsonl')), '[user] the config\'s logFile gives way to the user\'s directory')
  expect(kr.stdout.includes('; the config\'s "logFile" is not used'), '[user] ...and the ℹ line says so', kr.stdout)
  const kin = path.join(root, 'own-ledger')
  const ki = dna(root, ['check', '--record', '--audit', `--ledger-dir=${kin}`])
  expect(fs.existsSync(path.join(kin, 'log.jsonl')) && ki.stdout.includes(`ℹ ledger directory from --ledger-dir — dna writes the ledger in ${kin}; the config's "logFile" is not used`), '[user] a --ledger-dir inside the project that replaces the config\'s logFile: said too', ki.stdout)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), CONFIG())
  // refusals
  const rel = dna(root, ['check', '--record', '--audit', '--ledger-dir=rel/dir'])
  expect(rel.code === 1 && /--ledger-dir rel\/dir is not an absolute path/.test(rel.out) && !fs.existsSync(path.join(root, 'rel')), '[user] a relative --ledger-dir: named, exit 1, nothing written', rel.out)
  const realDir = tmp('user-real')
  const linkDir = path.join(tmp('user-linkdir'), 'l')
  fs.symlinkSync(realDir, linkDir)
  const ld = dna(root, ['check', '--record', '--audit', `--ledger-dir=${linkDir}`])
  expect(ld.code === 1 && /is a link — name the directory itself/.test(ld.out) && fs.readdirSync(realDir).length === 0, '[user] a --ledger-dir that is a link: named, exit 1, nothing written through it', ld.out)
  const lf = tmp('user-linkfile')
  const target = path.join(tmp('user-target'), 'rc')
  fs.writeFileSync(target, RC)
  fs.symlinkSync(target, path.join(lf, 'log.jsonl'))
  const lr = dna(root, ['check', '--record', '--audit'], { DNA_LEDGER_DIR: lf })
  expect(lr.code === 1 && /log\.jsonl there is a link/.test(lr.out) && read(target) === RC, '[user] a ledger file in the user\'s directory that is a link: named, exit 1, its target unchanged', lr.out)
  const ff = tmp('user-fifo')
  execFileSync('mkfifo', [path.join(ff, 'state.json')])
  const t0 = Date.now()
  const fr = dna(root, ['check', '--record', '--audit'], { DNA_LEDGER_DIR: ff })
  expect(!fr.timedOut && fr.code === 1 && /state\.json there is a FIFO/.test(fr.out) && Date.now() - t0 < 30_000, '[user] a FIFO in the user\'s directory: named, exit 1, no hang', fr.out)
  const nd = path.join(tmp('user-notdir'), 'file')
  fs.writeFileSync(nd, 'x')
  const nr = dna(root, ['check', '--record', '--audit', `--ledger-dir=${nd}`])
  expect(nr.code === 1 && /--ledger-dir \S+ is a file, not a directory/.test(nr.out) && read(nd) === 'x', '[user] a --ledger-dir that is a file: named, exit 1, unchanged', nr.out)
}

// ── [links] ─────────────────────────────────────────────────────────────────────────────────
{
  for (const file of ['log.jsonl', 'decisions.jsonl', 'state.json']) {
    const root = repo(`link-${file}`)
    const away = path.join(tmp(`link-${file}-away`), 'rc')
    fs.writeFileSync(away, RC)
    fs.rmSync(path.join(root, '.dna', file), { force: true })
    fs.symlinkSync(away, path.join(root, '.dna', file))
    const r = dna(root, ['check', '--record', '--audit'])
    expect(r.code === 1 && read(away) === RC && r.out.includes(`.dna/${file} is a link to ${away}, outside the project`), `[links] .dna/${file} a link to an outside file: check refuses, names it, the file unchanged`, r.out)
  }
  {
    const root = repo('link-usage', { engine: 'learned' })
    const away = path.join(tmp('link-usage-away'), 'rc')
    fs.writeFileSync(away, RC)
    fs.rmSync(path.join(root, '.dna/usage.json'), { force: true })
    fs.symlinkSync(away, path.join(root, '.dna/usage.json'))
    const r = dna(root, ['check', '--record', '--audit'])
    const s = dna(root, ['start', '--force', '--yes'])
    expect(read(away) === RC && /\.dna\/usage\.json is a link to/.test(r.out + s.out), '[links] .dna/usage.json a link outside (learned engine): check and start refuse it, the file unchanged', r.out + s.out)
  }
  {
    const root = repo('link-identity')
    const away = path.join(tmp('link-identity-away'), 'identity.yaml')
    fs.copyFileSync(path.join(root, '.dna/identity.yaml'), away)
    const before = read(away)
    fs.rmSync(path.join(root, '.dna/identity.yaml'))
    fs.symlinkSync(away, path.join(root, '.dna/identity.yaml'))
    const s = dna(root, ['start', '--force', '--yes'])
    const a = dna(root, ['allow', 'spacing', '13', '--why', 'test'])
    expect(read(away) === before && /identity\.yaml is a link to/.test(s.out) && a.code === 1, '[links] .dna/identity.yaml a link outside: start --force and allow write nothing through it', s.out + a.out)
  }
}

// ── [prims] ─────────────────────────────────────────────────────────────────────────────────
{
  const root = tmp('prims')
  fs.mkdirSync(path.join(root, '.git'))
  const away = path.join(tmp('prims-away'), 'rc')
  fs.writeFileSync(away, RC)
  fs.symlinkSync(away, path.join(root, 'out'))
  fs.writeFileSync(path.join(root, 'inside.txt'), 'in\n')
  fs.symlinkSync('inside.txt', path.join(root, 'in'))
  const refused = (fn) => { try { fn(); return null } catch (e) { return e } }
  const e1 = refused(() => writeFileAtomic(path.join(root, 'out'), 'x', { root }))
  const e2 = refused(() => appendLinesChunked(path.join(root, 'out'), ['x'], undefined, { root }))
  const e3 = refused(() => writeFileSafe(root, 'out', 'x'))
  expect([e1, e2, e3].every((e) => e?.code === 'EDNAUNSAFEWRITE' && /leads through a link to .*outside the repository/.test(e.message)) && read(away) === RC, '[prims] writeFileAtomic / appendLinesChunked / writeFileSafe refuse a link leading outside the repository, the target unchanged', [e1, e2, e3].map((e) => e?.message).join('\n'))
  const e4 = refused(() => writeFileSafe(root, path.join(away), 'x'))
  expect(e4?.code === 'EDNAUNSAFEWRITE' && /is outside the repository/.test(e4.message) && read(away) === RC, '[prims] a path outside the repository as written is refused', e4?.message)
  const e5 = refused(() => writeFileSafe(root, away, 'x', { userPath: true }))
  expect(e5 === null && read(away) === 'x', '[prims] ...unless the user typed it (userPath: --config)', e5?.message)
  fs.writeFileSync(away, RC)
  // #685: a link that stays inside the repository is refused too (it once led the log into .git/hooks)
  const e14 = refused(() => writeFileAtomic(path.join(root, 'in'), 'one\n', { root }))
  const e15 = refused(() => appendLinesChunked(path.join(root, 'in'), ['two'], undefined, { root }))
  expect([e14, e15].every((e) => e?.code === 'EDNAUNSAFEWRITE' && /is a link \(to inside\.txt\)/.test(e.message)) && read(path.join(root, 'inside.txt')) === 'in\n' && fs.lstatSync(path.join(root, 'in')).isSymbolicLink(), '[prims] a link that stays inside the repository is refused (#685), its target unchanged, the link kept', [e14, e15].map((e) => e?.message).join('\n'))
  execFileSync('mkfifo', [path.join(root, 'pipe')])
  const t0 = Date.now()
  const e6 = refused(() => appendLinesChunked(path.join(root, 'pipe'), ['x'], undefined, { root }))
  const e7 = refused(() => writeFileSafe(root, 'pipe', 'x'))
  expect(e6?.code === 'EDNAUNSAFEWRITE' && e7?.code === 'EDNAUNSAFEWRITE' && /is a FIFO/.test(e6.message) && Date.now() - t0 < 5_000, '[prims] a FIFO is refused, never waited on', `${e6?.message} | ${e7?.message}`)
  // the open itself: never through a link at the final name, never a FIFO (checked on the descriptor)
  const e11 = refused(() => fs.closeSync(openForWrite(path.join(root, 'out'), { append: true })))
  const e12 = refused(() => fs.closeSync(openForWrite(path.join(root, 'pipe'))))
  const e13 = refused(() => fs.closeSync(openForWrite('/dev/null', { append: true })))
  expect(e13?.code === 'EDNAUNSAFEWRITE' && /character device/.test(e13.message), '[prims] openForWrite refuses a device on the open descriptor (fstat)', e13?.message)
  expect(e11 && read(away) === RC && e12 && Date.now() - t0 < 5_000, '[prims] openForWrite refuses a link at the final name (O_NOFOLLOW) and a FIFO (O_NONBLOCK, fstat)', `${e11?.code} | ${e12?.code}`)
  const ctl = path.join(root, 'bad\u001b]0;x\u0007')
  fs.symlinkSync(away, ctl)
  const e8 = refused(() => writeFileSafe(root, ctl, 'x'))
  expect(e8 && !/[\u0000-\u001f\u007f]/.test(e8.message) && e8.message.includes('\\u001b') && e8.message.includes('\\u0007'), '[prims] a refused name with ESC/BEL is escaped', JSON.stringify(e8?.message))
  // the user's ledger directory: exactly the files named, never through a link
  const udir = tmp('prims-user')
  process.env.DNA_LEDGER_DIR = udir
  try {
    expect(writeTarget(root, path.join(udir, 'log.jsonl')) === path.join(udir, 'log.jsonl'), '[prims] a ledger file in DNA_LEDGER_DIR is a place dna may write')
    const e9 = refused(() => writeTarget(root, path.join(udir, 'other.txt')))
    expect(e9?.code === 'EDNAUNSAFEWRITE', '[prims] ...any other file there is not', e9?.message)
    fs.symlinkSync(away, path.join(udir, 'state.json'))
    const e10 = refused(() => writeFileAtomic(path.join(udir, 'state.json'), '{}', { root }))
    expect(e10?.code === 'EDNAUNSAFEWRITE' && /is a link/.test(e10.message) && read(away) === RC, '[prims] ...nor a ledger file there that is a link', e10?.message)
  } finally { delete process.env.DNA_LEDGER_DIR }
}

// ── [setup] ─────────────────────────────────────────────────────────────────────────────────
{
  // a ds-lint.config.json that is a link to a JSON file outside: dna allow family --yes
  const root = repo('cfg-link')
  const away = path.join(tmp('cfg-link-away'), 'settings.json')
  fs.writeFileSync(away, CONFIG())
  const before = read(away)
  fs.rmSync(path.join(root, 'ds-lint.config.json'))
  fs.symlinkSync(away, path.join(root, 'ds-lint.config.json'))
  const r = dna(root, ['allow', 'family', 'teal', '--why', 'brand', '--yes'])
  expect(read(away) === before && r.code === 1 && /ds-lint\.config\.json leads through a link to .*outside the repository/.test(r.out), '[setup] a config that is a link outside: dna allow family --yes does not write it, names it', r.out)
  // the same file named by the user with --config is theirs
  const user = dna(root, ['allow', 'family', 'teal', '--why', 'brand', '--yes', `--config=${away}`])
  expect(user.code === 0 && /"teal"/.test(read(away)), '[setup] ...named by the user with --config (outside the repository as written): written, as before', user.out)
}
{
  const root = tmp('gitignore-link')
  write(root, { 'app/tokens.css': TOKENS, 'app/a.css': CSS })
  git(root, ['init', '-q'])
  const away = path.join(tmp('gitignore-away'), 'rc')
  fs.writeFileSync(away, RC)
  fs.symlinkSync(away, path.join(root, '.gitignore'))
  const r = dna(root, ['start', '--yes'])
  expect(read(away) === RC && r.code === 1 && /✗ not written — \.gitignore is a link leading outside the repository/.test(r.out) && !/\n\s+at .*\.mjs:\d+/.test(r.out), '[setup] a .gitignore link outside: start --yes does not write it, names it, no stack', r.out)
}
{
  const root = tmp('manifest-link')
  fs.mkdirSync(path.join(root, '.git'))
  write(root, { '.dna/figma/home.figma.json': JSON.stringify([{ name: 'Sec-Hero', y: 0 }]), 'manifest.config.json': JSON.stringify({ screens: { home: { figma: 'x', page: 'p.tsx' } } }) })
  fs.mkdirSync(path.join(root, 'manifests'))
  const away = path.join(tmp('manifest-away'), 'rc')
  fs.writeFileSync(away, RC)
  fs.symlinkSync(away, path.join(root, 'manifests/home.json'))
  const r = dna(root, ['gen-manifest'])
  expect(read(away) === RC && r.code === 1 && /manifests\/home\.json leads through a link to .*outside the repository/.test(r.out), '[setup] a manifest file that is a link outside: gen-manifest does not write it, names it', r.out)
}
{
  const parent = tmp('seed')
  const root = path.join(parent, 'proj')
  write(root, { 'app/tokens.css': TOKENS, 'app/a.css': CSS, 'ds-lint.config.json': CONFIG() })
  git(root, ['init', '-q'])
  dna(root, ['start', '--yes'])
  const seed = path.join(parent, 'seed.jsonl')
  fs.writeFileSync(seed, '{"rule":"palette.ink","from":"design","at":"2026-01-01"}\n')
  const before = read(seed)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), CONFIG({ provenanceSeed: '../seed.jsonl' }))
  const r = dna(root, ['allow', 'spacing', '13', '--why', 'test'])
  expect(read(seed) === before && r.code === 1 && /dna will not append to it/.test(r.out), '[setup] an existing provenanceSeed outside the project: dna allow does not append to it, names it', r.out)
}

// ── [hook] ──────────────────────────────────────────────────────────────────────────────────
{
  const root = repo('hook')
  const away = tmp('hook-away')
  fs.writeFileSync(path.join(away, 'pre-commit'), '#!/bin/sh\necho theirs\n')
  git(root, ['config', 'core.hooksPath', away])
  for (const args of [['hook', 'install'], ['hook', 'install', '--force']]) {
    const r = dna(root, args)
    expect(r.code === 1 && read(path.join(away, 'pre-commit')) === '#!/bin/sh\necho theirs\n' && fs.readdirSync(away).join() === 'pre-commit', `[hook] core.hooksPath outside the repository: dna ${args.join(' ')} writes nothing there`, r.out)
  }
  const empty = tmp('hook-away-empty')
  git(root, ['config', 'core.hooksPath', path.relative(root, empty)])
  const r = dna(root, ['hook', 'install', '--force'])
  expect(r.code === 1 && fs.readdirSync(empty).length === 0, '[hook] ...a relative core.hooksPath leading out of it too: no hook created there', r.out)
}

// ── [hook-gitfile] a `.git` FILE naming another repository's git directory (#653 review) ───────────
{
  const G = (cwd, args) => execFileSync('git', [...SAFE, '-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
  const base = tmp('gitfile')
  const theirs = '#!/bin/sh\necho theirs\n'
  G(base, ['init', '-q', 'other'])
  const otherHook = path.join(base, 'other/.git/hooks/pre-commit')
  for (const [label, gitdir] of [['absolute', path.join(base, 'other/.git')], ['relative', '../other/.git']]) {
    const r = path.join(base, `forged-${label}`)
    fs.mkdirSync(r)
    fs.writeFileSync(path.join(r, '.git'), `gitdir: ${gitdir}\n`)
    fs.rmSync(otherHook, { force: true })
    const plain = dna(r, ['hook', 'install'])
    expect(plain.code === 1 && !fs.existsSync(otherHook) && /dna does not install a hook in another repository/.test(plain.out), `[hook-gitfile] a forged .git file (${label}) to a sibling repository: hook install refused, named, nothing created there`, plain.out)
    fs.writeFileSync(otherHook, theirs)
    const forced = dna(r, ['hook', 'install', '--force'])
    const hooks = fs.readdirSync(path.dirname(otherHook)).filter((f) => !f.endsWith('.sample'))
    expect(forced.code === 1 && read(otherHook) === theirs && hooks.join() === 'pre-commit', `[hook-gitfile] ...--force (${label}): refused, the other repository's hook untouched, no backup made`, forced.out)
    const doc = JSON.parse(dna(r, ['doctor', '--json']).stdout || '{}').checks?.find((c) => c.id === 'hook')
    expect(doc?.status === 'unknown' && /another repository/.test(doc.detail), `[hook-gitfile] ...doctor's hook line says why (${label})`, JSON.stringify(doc))
  }
  // review round 2 — every other route to another repository's hooks: judged where the hooks land
  const victim = (name) => {
    const v = path.join(base, name)
    G(base, ['init', '-q', name])
    fs.writeFileSync(path.join(v, '.git/hooks/pre-commit'), theirs)
    return v
  }
  const fakeGitDir = (dir, common) => { fs.mkdirSync(path.join(dir, 'refs'), { recursive: true }); fs.mkdirSync(path.join(dir, 'objects'), { recursive: true }); fs.writeFileSync(path.join(dir, 'HEAD'), 'ref: refs/heads/main\n'); fs.writeFileSync(path.join(dir, 'commondir'), `${common}\n`) }
  const routes = {
    'T2 .git is a link to another repository\'s .git': (r, v) => fs.symlinkSync(path.join(v, '.git'), path.join(r, '.git')),
    'T3 a .git directory whose commondir leads to another repository': (r, v) => fakeGitDir(path.join(r, '.git'), path.relative(path.join(r, '.git'), path.join(v, '.git'))),
    'T4 a .git file naming a git directory inside, whose commondir leads out': (r, v) => { fakeGitDir(path.join(r, '.gd'), path.join(v, '.git')); fs.writeFileSync(path.join(r, '.git'), 'gitdir: .gd\n') },
    'T5 a git directory shipped beside it with a forged back-pointer': (r, v) => { const sDir = `${r}-s`; fakeGitDir(sDir, path.join(v, '.git')); fs.writeFileSync(path.join(sDir, 'gitdir'), path.join(r, '.git') + '\n'); fs.writeFileSync(path.join(r, '.git'), `gitdir: ${sDir}\n`) },
    'T5b the same, the back-pointer spelled link/..': (r, v) => { const sDir = `${r}-s`; fakeGitDir(sDir, path.join(v, '.git')); fs.symlinkSync(r, `${r}-link`); fs.writeFileSync(path.join(sDir, 'gitdir'), `${r}-link/../${path.basename(r)}/.git\n`); fs.writeFileSync(path.join(r, '.git'), `gitdir: ${sDir}\n`) },
    'T5c a git directory shipped beside it whose own core.worktree names this checkout, commondir out': (r, v) => { const sDir = `${r}-s`; fakeGitDir(sDir, path.join(v, '.git')); fs.writeFileSync(path.join(sDir, 'config'), `[core]\n\tworktree = ${r}\n`); fs.writeFileSync(path.join(r, '.git'), `gitdir: ${sDir}\n`) },
  }
  let n = 0
  for (const [label, make] of Object.entries(routes)) {
    for (const force of [false, true]) {
      const v = victim(`victim${++n}`)
      const r = path.join(base, `route${n}`)
      fs.mkdirSync(r)
      make(r, v)
      const run = dna(r, ['hook', 'install', ...(force ? ['--force'] : [])])
      const hooks = fs.readdirSync(path.join(v, '.git/hooks')).filter((f) => !f.endsWith('.sample'))
      expect(run.code === 1 && read(path.join(v, '.git/hooks/pre-commit')) === theirs && hooks.join() === 'pre-commit' && /dna does not install a hook in another repository/.test(run.out), `[hook-gitfile] ${label}${force ? ' (--force)' : ''}: refused, named, the other repository's hook byte-identical, no backup`, run.out)
    }
  }
  // control: a plain repository
  G(base, ['init', '-q', 'plain'])
  const pl = dna(path.join(base, 'plain'), ['hook', 'install'])
  expect(pl.code === 0 && /installed by `dna hook install`/.test(read(path.join(base, 'plain/.git/hooks/pre-commit')) ?? ''), '[hook-gitfile] control: a plain repository installs as before', pl.out)
  // a real linked worktree: its hooks are the main checkout's, written
  G(base, ['init', '-q', 'main'])
  G(path.join(base, 'main'), ['commit', '-q', '--allow-empty', '-m', 'i'])
  G(path.join(base, 'main'), ['worktree', 'add', '-q', '../wt'])
  const wt = dna(path.join(base, 'wt'), ['hook', 'install'])
  const wtHook = path.join(base, 'main/.git/hooks/pre-commit')
  expect(wt.code === 0 && /installed by `dna hook install`/.test(read(wtHook) ?? '') && (fs.statSync(wtHook).mode & 0o111) !== 0, '[hook-gitfile] a real linked worktree: the hook is installed in the shared hooks directory, executable', wt.out)
  // a real submodule: its git directory under the superproject's .git/modules
  G(base, ['init', '-q', 'subsrc'])
  G(path.join(base, 'subsrc'), ['commit', '-q', '--allow-empty', '-m', 'i'])
  G(base, ['init', '-q', 'super'])
  G(path.join(base, 'super'), ['commit', '-q', '--allow-empty', '-m', 'i'])
  G(path.join(base, 'super'), ['submodule', 'add', '-q', '../subsrc', 'sub'])
  const sm = dna(path.join(base, 'super/sub'), ['hook', 'install'])
  expect(sm.code === 0 && /installed by `dna hook install`/.test(read(path.join(base, 'super/.git/modules/sub/hooks/pre-commit')) ?? ''), '[hook-gitfile] a real submodule: the hook is installed in its git directory', sm.out)
  // a forged .git file to a REAL worktree's git directory of another checkout: its gitdir leads elsewhere
  const r2 = path.join(base, 'forged-wt')
  fs.mkdirSync(r2)
  fs.writeFileSync(path.join(r2, '.git'), `gitdir: ${path.join(base, 'main/.git/worktrees/wt')}\n`)
  const before = read(wtHook)
  const fw = dna(r2, ['hook', 'install', '--force'])
  expect(fw.code === 1 && read(wtHook) === before, '[hook-gitfile] a .git file naming another checkout\'s worktree git directory: refused, untouched', fw.out)
  // ...and one naming another checkout's submodule git directory: its core.worktree is that checkout
  const r3 = path.join(base, 'forged-sub')
  fs.mkdirSync(r3)
  fs.writeFileSync(path.join(r3, '.git'), `gitdir: ${path.join(base, 'super/.git/modules/sub')}\n`)
  const subHook = path.join(base, 'super/.git/modules/sub/hooks/pre-commit')
  const subBefore = read(subHook)
  const fs3 = dna(r3, ['hook', 'install', '--force'])
  expect(fs3.code === 1 && read(subHook) === subBefore && /another repository/.test(fs3.out), '[hook-gitfile] a .git file naming another checkout\'s submodule git directory: refused, untouched', fs3.out)
}

// ── [fix] ───────────────────────────────────────────────────────────────────────────────────
{
  const root = repo('fix')
  const away = path.join(tmp('fix-away'), 'b.css')
  const text = '.b { color: #14141a; }\n'
  fs.writeFileSync(away, text)
  fs.symlinkSync(away, path.join(root, 'app/b.css'))
  const r = dna(root, ['check', '--record', '--audit', '--fix', '--yes'])
  expect(read(away) === text && !r.timedOut, '[fix] --fix --yes with a source that is a link to an outside file: the file is unchanged', r.out)
}

// ── [escape] ────────────────────────────────────────────────────────────────────────────────
{
  const bad = path.join(tmp('escape-away'), 'l\u001b]0;pwn\u0007.jsonl')
  const root = repo('escape', { logFile: bad })
  const r = dna(root, ['check', '--record', '--audit'])
  const d = dna(root, ['doctor', '--json'])
  let rules = null
  try { rules = JSON.parse(d.stdout).checks.find((c) => c.id === 'rules') } catch { /* named below */ }
  const ctl = /[\u0000-\u0008\u000b-\u001f\u007f]/
  expect(r.code === 1 && !ctl.test(r.out) && r.out.includes('\\u001b') && r.out.includes('\\u0007'), '[escape] a logFile with ESC/BEL: check\'s ✗ line prints it escaped', JSON.stringify(r.out))
  // #685: the config's logFile is ignored; its line on stderr and doctor's ledger-paths row print it escaped
  const lp = (() => { try { return JSON.parse(d.stdout).checks.find((c) => c.id === 'ledger-paths') } catch { return null } })()
  expect(rules && lp && !ctl.test(lp.detail + lp.fix + r.stderr) && lp.detail.includes('\\u001b') && r.stderr.includes('\\u001b'), '[escape] ...and doctor\'s ledger-paths line (#685: the key is ignored)', JSON.stringify(lp))
  // a ledger file that is a dangling link with ESC/BEL in its target: the link refusal (linkProblem) escapes it
  const linkRoot = repo('escape-link')
  fs.rmSync(path.join(linkRoot, '.dna/log.jsonl'), { force: true })
  fs.symlinkSync('l\u001bnk/gone\u0007dir', path.join(linkRoot, '.dna/log.jsonl')) // dangling, inside: the link refusal itself
  const lk = dna(linkRoot, ['check', '--record', '--audit'])
  expect(lk.code === 1 && !ctl.test(lk.out) && lk.out.includes('.dna/log.jsonl is a dangling link') && lk.out.includes('l\\u001bnk') && lk.out.includes('gone\\u0007dir'), '[escape] a ledger file that is a dangling link with ESC/BEL in its target: named escaped', JSON.stringify(lk.out))
  const u = dna(root, ['check', '--record', '--audit', '--ledger-dir=rel\u001bx'])
  expect(u.code === 1 && !ctl.test(u.out) && u.out.includes('rel\\u001bx'), '[escape] a --ledger-dir with ESC: named escaped', JSON.stringify(u.out))
}

// ── [control] ───────────────────────────────────────────────────────────────────────────────
{
  const root = repo('control')
  const r = dna(root, ['check', '--record', '--audit'])
  expect(!/allowOutside|ledger directory from/.test(r.out) && fs.existsSync(path.join(root, '.dna/log.jsonl')) && fs.existsSync(path.join(root, '.dna/state.json')), '[control] a normal repository: no ignored line, no ℹ ledger line, the ledger under .dna/', r.out)
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exit(failures ? 1 : 0)
