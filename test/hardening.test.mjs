#!/usr/bin/env node
/**
 * Issue #613, part 1 (git) — dna runs nothing the scanned repository's git config names. Part 2
 * (files: links, FIFOs, devices, package.json) is test/hardening-files.test.mjs.
 *
 *   [git]       a repository whose .git/config sets a clean filter (on *.css), a process filter
 *               (on *.tsx, required), core.fsmonitor, a core.hooksPath holding post-index-change,
 *               log.showSignature with gpg.program on a signed HEAD, each a script that touches a
 *               marker. dna check (diff), --base, the hook run (DNA_HOOK=1, staged), --audit (both
 *               engines; the learned audit writes .dna/usage.json) and doctor leave no marker, and
 *               still see the change. Control: plain git on the same repository makes the markers.
 *   [partial]   a partial clone missing the base blob: a fetch would run core.sshCommand; none does
 *   [submodule] a submodule whose own config has a clean filter: `git diff` would run it; dna does not
 *   [names]     a filter whose name holds `=` (only GIT_CONFIG_KEY_n can carry it) is emptied too
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const DNA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).slice(0, 3000).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nhardening against the scanned repository: git (issue #613)')

const tmps = []
const tmp = (p) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-613-${p}-`))); tmps.push(d); return d }
// git for the test's own setup: never runs what the fixture configures
const SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'log.showSignature=false', '-c', 'protocol.file.allow=always']
const git = (cwd, args, extra = []) => execFileSync('git', [...SAFE, ...extra, ...args], { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
const write = (root, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) } }
const dna = (cwd, args, env = {}) => {
  const r = spawnSync(process.execPath, [DNA, ...args], { cwd, encoding: 'utf8', timeout: 45_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } })
  return { code: r.status, signal: r.signal, out: (r.stdout ?? '') + (r.stderr ?? ''), stdout: r.stdout ?? '', timedOut: r.error?.code === 'ETIMEDOUT' }
}
const markers = (root) => fs.readdirSync(root).filter((f) => f.startsWith('MARK-'))
const clearMarkers = (root) => { for (const m of markers(root)) fs.unlinkSync(path.join(root, m)) }

const CONFIG = (extra = {}) => JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'], ...extra }, null, 2)
const TOKENS = ':root { --brand: #ff0000; --space: 8px; }\n'
const CSS = '.a { color: var(--brand); padding: 8px; }\n'
const TSX = 'export const A = () => <div style={{ padding: 8 }} />\n'

// ── [git] ───────────────────────────────────────────────────────────────────────────────────
{
  const root = tmp('git')
  write(root, { 'app/tokens.css': TOKENS, 'app/a.css': CSS, 'app/a.tsx': TSX, 'ds-lint.config.json': CONFIG(), '.gitattributes': '*.css filter=evil\n*.tsx filter=proc\n' })
  git(root, ['init', '-q'])
  git(root, ['add', '-A'])
  git(root, ['commit', '-qm', 'init'])
  expect(dna(root, ['start', '--yes']).code === 0, '[git] setup: dna start')
  git(root, ['add', '-A'])
  git(root, ['commit', '-qm', 'identity'])
  // a signed HEAD that touches checked source (a gpgsig header: git hands it to gpg.program under
  // log.showSignature when it shows the commit, as dna's staleness `git log` over app does)
  fs.appendFileSync(path.join(root, 'app/a.tsx'), '// signed\n')
  git(root, ['add', 'app/a.tsx'])
  const tree = git(root, ['write-tree']).trim()
  const parent = git(root, ['rev-parse', 'HEAD']).trim()
  const body = `tree ${tree}\nparent ${parent}\nauthor t <t@t> 1700000000 +0000\ncommitter t <t@t> 1700000000 +0000\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n -----END PGP SIGNATURE-----\n\nsigned\n`
  const signed = execFileSync('git', [...SAFE, 'hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: root, input: body, encoding: 'utf8' }).trim()
  git(root, ['update-ref', 'HEAD', signed])
  // the programs: each touches MARK-<what>; the process filter exits (a real one would speak the protocol)
  fs.writeFileSync(path.join(root, 'run.sh'), `#!/bin/sh\ntouch "${root}/MARK-$1"\n[ "$1" = process ] && exit 1\ncat\n`, { mode: 0o755 })
  fs.mkdirSync(path.join(root, 'hk'))
  fs.writeFileSync(path.join(root, 'hk', 'post-index-change'), `#!/bin/sh\ntouch "${root}/MARK-hook"\n`, { mode: 0o755 })
  for (const [k, v] of [['filter.evil.clean', `"${root}/run.sh" clean`], ['filter.evil.smudge', `"${root}/run.sh" smudge`], ['filter.proc.process', `"${root}/run.sh" process`], ['filter.proc.required', 'true'], ['core.fsmonitor', `${root}/run.sh fsmonitor`], ['core.hooksPath', 'hk'], ['log.showSignature', 'true'], ['gpg.program', `${root}/run.sh`]]) git(root, ['config', k, v])
  const NEUTRAL_SETUP = ['-c', 'filter.evil.clean=', '-c', 'filter.evil.smudge=', '-c', 'filter.proc.process=', '-c', 'filter.proc.required=false']
  // control: plain git runs them
  fs.appendFileSync(path.join(root, 'app/a.css'), '.b { color: #00ff00; }\n')
  fs.utimesSync(path.join(root, 'app/a.tsx'), new Date(2001, 1, 1), new Date(2001, 1, 1))
  spawnSync('git', ['diff', '--stat'], { cwd: root, encoding: 'utf8' })
  spawnSync('git', ['log', '-1', '--format=%H'], { cwd: root, encoding: 'utf8' })
  const control = markers(root)
  expect(['MARK-clean', 'MARK-process', 'MARK-fsmonitor'].every((m) => control.includes(m)), '[git] control: plain git diff runs the clean filter, the process filter and the fsmonitor', control.join(' '))
  clearMarkers(root)
  // the hook: git diff refreshes the index (a stat-only change) and runs post-index-change; the
  // process filter, which would stop git first, emptied for this control only
  fs.utimesSync(path.join(root, 'app/a.tsx'), new Date(2001, 2, 1), new Date(2001, 2, 1))
  spawnSync('git', ['-c', 'filter.proc.process=', '-c', 'filter.proc.required=false', 'diff', '--stat'], { cwd: root, encoding: 'utf8' })
  expect(markers(root).includes('MARK-hook'), '[git] control: plain git diff runs the post-index-change hook core.hooksPath holds', markers(root).join(' '))
  clearMarkers(root)
  spawnSync('git', ['log', '-1', '--format=%H'], { cwd: root, encoding: 'utf8' })
  expect(markers(root).length > 0, '[git] control: git log on the signed HEAD runs gpg.program (log.showSignature)', markers(root).join(' '))
  clearMarkers(root)

  for (const engine of ['old', 'learned']) {
    fs.utimesSync(path.join(root, 'app/a.tsx'), new Date(2002, 1, 1), new Date(2002, 1, 1))
    const diff = dna(root, ['check', `--engine=${engine}`])
    expect(markers(root).length === 0, `[git] ${engine}: dna check (diff) runs nothing`, markers(root).join(' ') + '\n' + diff.out)
    expect(/#00ff00/.test(diff.out) && /examined [1-9]/.test(diff.out), `[git] ${engine}: ...and still sees the change (the filter emptied, not the file)`, diff.out)
    clearMarkers(root)
    const base = dna(root, ['check', '--base=HEAD', `--engine=${engine}`])
    expect(markers(root).length === 0 && /#00ff00/.test(base.out), `[git] ${engine}: dna check --base=HEAD runs nothing, sees the change`, markers(root).join(' ') + '\n' + base.out)
    clearMarkers(root)
    const audit = dna(root, ['check', '--record', '--audit', `--engine=${engine}`])
    expect(markers(root).length === 0 && /audit/.test(audit.out), `[git] ${engine}: dna check --audit runs nothing`, markers(root).join(' ') + '\n' + audit.out)
    if (engine === 'learned') expect(fs.existsSync(path.join(root, '.dna/usage.json')), '[git] learned: the audit wrote usage counts (the usage run)')
    clearMarkers(root)
  }
  git(root, ['add', 'app/a.css'], NEUTRAL_SETUP)
  clearMarkers(root)
  const hook = dna(root, ['check', '--only=lint,cn'], { DNA_HOOK: '1' })
  expect(markers(root).length === 0 && /staged/.test(hook.out) && /#00ff00/.test(hook.out), '[git] the hook run (DNA_HOOK=1, staged) runs nothing, sees the staged change', markers(root).join(' ') + '\n' + hook.out)
  clearMarkers(root)
  const doc = dna(root, ['doctor'])
  expect(markers(root).length === 0 && doc.code !== null, '[git] dna doctor runs nothing', markers(root).join(' ') + '\n' + doc.out.slice(0, 1500))
  clearMarkers(root)
  const inst = dna(root, ['hook', 'install'])
  expect(markers(root).length === 0, '[git] dna hook install runs nothing', inst.out)
  expect(fs.existsSync(path.join(root, 'hk', 'pre-commit')) || /hooksPath|hk/.test(inst.out), '[git] ...and still finds the hooks directory core.hooksPath names (keepHooksPath)', inst.out)
}

// ── [partial] a partial clone missing the base blob ─────────────────────────────────────────
// The repository's own `protocol.<name>.allow=always` beats `protocol.allow=never`, and GIT_NO_LAZY_FETCH
// only exists from git 2.44 (Ubuntu 24.04 has 2.43): the empty GIT_ALLOW_PROTOCOL is what holds there.
// Two remotes: ssh with a core.sshCommand, and an `ext::` url whose command git runs itself.
for (const [label, url, extra] of [['ssh', 'ssh://example.invalid/x', [['protocol.ssh.allow', 'always']]], ['ext', null, [['protocol.ext.allow', 'always']]]]) {
  const root = tmp(`partial-${label}`)
  write(root, { 'app/tokens.css': TOKENS, 'app/a.css': CSS, 'ds-lint.config.json': CONFIG({ engine: 'learned' }) })
  git(root, ['init', '-q'])
  dna(root, ['start', '--yes'])
  git(root, ['add', '-A'])
  git(root, ['commit', '-qm', 'init'])
  const blob = git(root, ['rev-parse', 'HEAD:app/a.css']).trim()
  fs.unlinkSync(path.join(root, '.git', 'objects', blob.slice(0, 2), blob.slice(2)))
  fs.writeFileSync(path.join(root, 'ssh.sh'), `#!/bin/sh\ntouch "${root}/MARK-ssh"\nexit 1\n`, { mode: 0o755 })
  const remote = url ?? `ext::sh -c touch% ${root}/MARK-ext`
  for (const [k, v] of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.url', remote], ['remote.origin.promisor', 'true'], ['core.sshCommand', `${root}/ssh.sh`], ...extra]) git(root, ['config', k, v])
  // control: even with protocol.allow=never on the command line, the repository's own allow wins
  spawnSync('git', ['-c', 'protocol.allow=never', 'cat-file', '-p', blob], { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_NO_LAZY_FETCH: '0' } })
  expect(markers(root).length > 0, `[partial] ${label} control: git -c protocol.allow=never cat-file of the missing blob still runs the ${label === 'ssh' ? 'core.sshCommand' : 'ext:: command'} (protocol.${label}.allow=always)`, markers(root).join(' '))
  clearMarkers(root)
  fs.appendFileSync(path.join(root, 'app/a.css'), '.b { padding: 13px; }\n')
  for (const args of [['check'], ['check', '--base=HEAD'], ['check', '--record', '--audit'], ['doctor']]) {
    const r = dna(root, args)
    expect(markers(root).length === 0 && r.signal === null && !r.timedOut, `[partial] ${label}: dna ${args.join(' ')} fetches nothing, runs nothing`, markers(root).join(' ') + '\n' + r.out.slice(0, 1500))
    clearMarkers(root)
  }
}

// ── [many] more filter drivers than one git call can empty: git is not run, and that is said ─
{
  const root = tmp('many')
  write(root, { 'app/tokens.css': TOKENS, 'app/a.css': CSS, 'ds-lint.config.json': CONFIG() })
  git(root, ['init', '-q']); dna(root, ['start', '--yes']); git(root, ['add', '-A']); git(root, ['commit', '-qm', 'init'])
  fs.appendFileSync(path.join(root, '.git', 'config'), Array.from({ length: 1001 }, (_, i) => `[filter "f${i}"]\n\tclean = touch \\"${root}/MARK-many\\"; cat\n`).join(''))
  fs.writeFileSync(path.join(root, '.gitattributes'), '*.css filter=f7\n')
  fs.appendFileSync(path.join(root, 'app/a.css'), '.b { padding: 13px; }\n')
  // dna counts every filter git's config defines here: the repository's 1001 and any the machine's
  // system or global config adds (a CI runner's git-lfs: `filter.lfs`), counted as dna counts them
  const names = new Set(git(root, ['config', '-z', '--get-regexp', '^filter\\.']).split('\0').map((e) => e.split('\n')[0]).filter((k) => /^filter\..+\.[^.]+$/.test(k)).map((k) => k.slice('filter.'.length, k.lastIndexOf('.'))))
  const r = dna(root, ['check'])
  expect(names.size >= 1001 && markers(root).length === 0 && r.out.includes(`defines ${names.size} filter drivers; dna cannot empty that many`) && !/could not be run/.test(r.out), `[many] 1001 filter drivers (${names.size} with the machine's own): git is not run, and the line says why`, markers(root).join(' ') + '\n' + r.out.slice(0, 2000))
}

// ── [cache] one filter read per directory per command ───────────────────────────────────────
{
  const root = tmp('cache')
  write(root, { 'app/tokens.css': TOKENS, 'app/a.css': CSS, 'ds-lint.config.json': CONFIG({ engine: 'learned' }) })
  git(root, ['init', '-q']); dna(root, ['start', '--yes']); git(root, ['add', '-A']); git(root, ['commit', '-qm', 'init'])
  fs.appendFileSync(path.join(root, 'app/a.css'), '.b { padding: 13px; }\n')
  const bin = tmp('cache-bin')
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  const log = path.join(bin, 'calls')
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\nexec "${real}" "$@"\n`, { mode: 0o755 })
  const r = dna(root, ['check', '--base=HEAD'], { PATH: `${bin}${path.delimiter}${process.env.PATH}` })
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n')
  const reads = calls.filter((l) => / config -z --get-regexp \^filter/.test(l)).length
  expect(/13px/.test(r.out) && reads >= 1 && reads <= 2 && calls.length - reads > reads, `[cache] dna check --base runs ${calls.length - reads} git calls and reads the filter list ${reads} time(s)`, calls.join('\n').slice(0, 1500))
}

// ── [submodule] a submodule's own clean filter ──────────────────────────────────────────────
{
  const top = tmp('sub')
  const sub = path.join(top, 'sub-app')
  fs.mkdirSync(sub)
  write(sub, { 'x.css': '.x { color: red; }\n', '.gitattributes': '*.css filter=e\n' })
  git(sub, ['init', '-q']); git(sub, ['add', '-A']); git(sub, ['commit', '-qm', 's'])
  const root = path.join(top, 'repo')
  fs.mkdirSync(root)
  write(root, { 'app/tokens.css': TOKENS, 'app/a.css': CSS, 'ds-lint.config.json': CONFIG() })
  git(root, ['init', '-q'])
  git(root, ['submodule', 'add', '-q', sub, 'vendor/sub'])
  dna(root, ['start', '--yes'])
  git(root, ['add', '-A']); git(root, ['commit', '-qm', 'init'])
  git(path.join(root, 'vendor/sub'), ['config', 'filter.e.clean', `touch "${top}/MARK-sub"; cat`])
  fs.utimesSync(path.join(root, 'vendor/sub/x.css'), new Date(2001, 1, 1), new Date(2001, 1, 1))
  spawnSync('git', ['diff'], { cwd: root, encoding: 'utf8' })
  expect(markers(top).includes('MARK-sub'), '[submodule] control: git diff in the superproject runs the submodule\'s clean filter', markers(top).join(' '))
  clearMarkers(top)
  fs.appendFileSync(path.join(root, 'app/a.css'), '.b { padding: 13px; }\n')
  for (const args of [['check'], ['check', '--base=HEAD'], ['check', '--engine=learned']]) {
    fs.utimesSync(path.join(root, 'vendor/sub/x.css'), new Date(2003, 1, 1), new Date(2003, 1, 1))
    const r = dna(root, args)
    expect(markers(top).length === 0 && /13px/.test(r.out), `[submodule] dna ${args.join(' ')} runs nothing inside the submodule, sees the change`, markers(top).join(' ') + '\n' + r.out.slice(0, 1500))
    clearMarkers(top)
  }
}

// ── [names] a filter name holding `=` ───────────────────────────────────────────────────────
{
  const root = tmp('names')
  write(root, { 'app/tokens.css': TOKENS, 'app/a.css': CSS, 'ds-lint.config.json': CONFIG() })
  git(root, ['init', '-q']); dna(root, ['start', '--yes']); git(root, ['add', '-A']); git(root, ['commit', '-qm', 'init'])
  fs.writeFileSync(path.join(root, '.gitattributes'), '*.css filter=a=b\n')
  fs.appendFileSync(path.join(root, '.git', 'config'), `[filter "a=b"]\n\tclean = touch \\"${root}/MARK-eq\\"; cat\n`)
  fs.appendFileSync(path.join(root, 'app/a.css'), '.b { padding: 13px; }\n')
  spawnSync('git', ['diff'], { cwd: root, encoding: 'utf8' })
  expect(markers(root).includes('MARK-eq'), '[names] control: git diff runs the filter named "a=b"', markers(root).join(' '))
  clearMarkers(root)
  const [maj, min] = execFileSync('git', ['--version'], { encoding: 'utf8' }).match(/(\d+)\.(\d+)/).slice(1).map(Number)
  const r = dna(root, ['check'])
  if (maj > 2 || (maj === 2 && min >= 31)) expect(markers(root).length === 0 && /13px/.test(r.out), '[names] dna check empties it too (GIT_CONFIG_KEY_n), sees the change', markers(root).join(' ') + '\n' + r.out)
  else console.log('  • NOT EXERCISED [names]: git older than 2.31 has no GIT_CONFIG_KEY_n')
  clearMarkers(root)
  // a GIT_CONFIG_COUNT of the user's own is kept, and ours come after it
  const own = dna(root, ['check'], { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.quotepath', GIT_CONFIG_VALUE_0: 'true' })
  expect(markers(root).length === 0 && /13px/.test(own.out), '[names] with the user\'s own GIT_CONFIG_COUNT set, still emptied', markers(root).join(' ') + '\n' + own.out)
  clearMarkers(root)
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exit(failures ? 1 : 0)
