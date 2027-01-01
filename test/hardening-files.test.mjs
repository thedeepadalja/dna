#!/usr/bin/env node
/**
 * Issue #613, part 2 (files) — dna never hangs, crashes or reads outside the repository because of a
 * file in it, and names what it skips. Part 1 (git config) is test/hardening.test.mjs.
 *
 *   [files]     a link to /dev/zero, a link to a file outside the repository, a FIFO, a file over
 *               64 MiB (sparse), a name with control characters, an include entry and a tokenSources
 *               directory that lead outside: dna check (both engines, audit and diff) and dna start
 *               finish, count them as skipped `unsafe`, name each on one ℹ line (escaped) and in
 *               --json `notReadUnsafe`; a link inside the repository is read as before
 *   [pkg]       package.json a link to /dev/zero, a FIFO, a link outside: dna check (the Tailwind
 *               setup check), the hook run (the pin check) and dna doctor finish quickly
 *   [guard]     core/safe-read.mjs on its own: readText / readProjectText / packageJsonText
 *   [control]   a normal repository: no ℹ line, no notReadUnsafe, no `unsafe` reason
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readText, readProjectText, packageJsonText, UnsafeFileError, MAX_SOURCE_BYTES } from '../core/safe-read.mjs'

const DNA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).slice(0, 3000).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nhardening against the scanned repository: files (issue #613)')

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
const json = (r) => { try { return JSON.parse(r.stdout) } catch { return null } }

const CONFIG = (extra = {}) => JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'], ...extra }, null, 2)
const TOKENS = ':root { --brand: #ff0000; --space: 8px; }\n'
const CSS = '.a { color: var(--brand); padding: 8px; }\n'
const TSX = 'export const A = () => <div style={{ padding: 8 }} />\n'

// ── [files] ─────────────────────────────────────────────────────────────────────────────────
const outsideDir = tmp('outside')
fs.writeFileSync(path.join(outsideDir, 'secret.css'), '.leak { color: #123456; }\n')
fs.mkdirSync(path.join(outsideDir, 'tree', 'deep'), { recursive: true })
fs.writeFileSync(path.join(outsideDir, 'tree', 'deep', 'w.css'), '.walked { color: #654321; }\n')
const BAD_NAME = 'bad\u001b[31m.css'
function unsafeRepo({ engine, diff = false }) {
  const root = tmp(`files-${engine}`)
  write(root, { 'app/tokens.css': TOKENS, 'app/a.css': CSS, 'ds-lint.config.json': CONFIG({ engine, includePaths: ['app', 'ext'], tokenSources: ['app/tokens.css', 'tok/**/*.css'] }) })
  git(root, ['init', '-q'])
  if (diff) { dna(root, ['start', '--yes']); git(root, ['add', '-A']); git(root, ['commit', '-qm', 'init']) }
  fs.symlinkSync('/dev/zero', path.join(root, 'app/zero.css'))
  fs.symlinkSync(path.join(outsideDir, 'secret.css'), path.join(root, 'app/out.css'))
  fs.symlinkSync('a.css', path.join(root, 'app/in.css')) // inside: read as before
  fs.symlinkSync(path.join(outsideDir, 'secret.css'), path.join(root, 'app', BAD_NAME))
  execFileSync('mkfifo', [path.join(root, 'app/pipe.css')])
  const fd = fs.openSync(path.join(root, 'app/big.css'), 'w'); fs.ftruncateSync(fd, MAX_SOURCE_BYTES + 1); fs.closeSync(fd)
  fs.symlinkSync(path.join(outsideDir, 'tree'), path.join(root, 'ext'))
  fs.symlinkSync(path.join(outsideDir, 'tree'), path.join(root, 'tok'))
  if (diff) git(root, ['add', 'app/zero.css', 'app/out.css', 'app/in.css', 'ext', 'tok'])
  return root
}
for (const engine of ['old', 'learned']) {
  const root = unsafeRepo({ engine })
  const start = dna(root, ['start', '--yes'])
  expect(start.code === 0 && !start.timedOut && start.signal === null, `[files] ${engine}: dna start finishes (exit 0)`, start.out.slice(0, 2000))
  expect(/zero\.css — a link leading outside the repository/.test(start.out) && /pipe\.css — a FIFO/.test(start.out), `[files] ${engine}: dna start names the link and the FIFO as not read`, start.out.slice(0, 3000))
  expect(start.out.includes('bad\\u001b[31m.css') && !start.out.includes('\u001b'), `[files] ${engine}: ...the control character escaped`, JSON.stringify(start.out.slice(0, 3000)))
  const text = dna(root, ['check', '--audit'])
  expect(!text.timedOut && text.signal === null && (text.code === 0 || text.code === 1), `[files] ${engine}: dna check --audit finishes (no crash, no hang)`, `${text.code} ${text.signal}\n${text.out.slice(0, 2000)}`)
  const line = text.out.split('\n').find((l) => l.includes('folder(s) not read')) ?? ''
  expect(/ℹ 7 file\(s\) or folder\(s\) not read/.test(line), `[files] ${engine}: one ℹ line names all seven (zero, out, bad name, FIFO, big, the two directories)`, line || text.out.slice(0, 3000))
  expect(['app/zero.css', 'app/out.css', 'app/pipe.css', 'app/big.css', 'ext', 'tok'].every((f) => line.includes(f)) && line.includes('bad\\u001b[31m.css') && !line.includes('\u001b'), `[files] ${engine}: ...each by name, escaped`, JSON.stringify(line))
  expect(!/#123456|#654321/i.test(text.out) && !text.out.includes(outsideDir), `[files] ${engine}: nothing outside the repository was read or named`, text.out.slice(0, 3000))
  expect(/skipped 5 \(5 unsafe\)/.test(text.out), `[files] ${engine}: the headline counts the five files as skipped (unsafe)`, text.out.split('\n').find((l) => /examined/.test(l)))
  const j = json(dna(root, ['check', '--audit', '--json']))
  const listed = (j?.notReadUnsafe ?? []).map((x) => x.file)
  expect(j && ['app/zero.css', 'app/out.css', 'app/pipe.css', 'app/big.css', 'ext', 'tok', `app/${BAD_NAME}`].every((f) => listed.includes(f)), `[files] ${engine}: --json notReadUnsafe lists them`, JSON.stringify(j?.notReadUnsafe))
  expect(j?.skipped?.byReason?.unsafe === 5 && j.skipped.files.filter((f) => f.reason === 'unsafe').every((f) => / — not read$/.test(f.detail)), `[files] ${engine}: --json skipped.byReason.unsafe = 5, each with its reason`, JSON.stringify(j?.skipped))
  expect((j?.findings ?? []).some((f) => f.file === 'app/in.css') || /app\/in\.css/.test(text.out) || !(j?.skipped?.files ?? []).some((f) => f.file === 'app/in.css'), `[files] ${engine}: the link inside the repository (app/in.css) is read`, JSON.stringify(j?.skipped?.files))
  const doc = dna(root, ['doctor'])
  expect(!doc.timedOut && doc.signal === null, `[files] ${engine}: dna doctor finishes`, doc.out.slice(0, 1500))
}
{
  const root = unsafeRepo({ engine: 'learned', diff: true })
  for (const args of [['check'], ['check', '--base=HEAD']]) {
    const r = dna(root, args)
    expect(!r.timedOut && r.signal === null && /app\/zero\.css/.test(r.out) && /not read/.test(r.out), `[files] diff: dna ${args.join(' ')} with the links added in the change finishes and names them`, r.out.slice(0, 3000))
  }
  const hook = dna(root, ['check', '--only=lint,cn'], { DNA_HOOK: '1' })
  expect(!hook.timedOut && hook.signal === null && /app\/zero\.css/.test(hook.out), '[files] diff: the hook run finishes and names them', hook.out.slice(0, 3000))
}

// ── [pkg] package.json that is not a regular file inside the repository ──────────────────────
for (const [label, make] of [['a link to /dev/zero', (p) => fs.symlinkSync('/dev/zero', p)], ['a FIFO', (p) => execFileSync('mkfifo', [p])], ['a link outside', (p) => fs.symlinkSync(path.join(outsideDir, 'secret.css'), p)]]) {
  const root = tmp('pkg')
  write(root, { 'app/tokens.css': TOKENS, 'app/a.css': CSS, 'ds-lint.config.json': CONFIG({ rules: { 'unknown-utility': 'error' } }) })
  git(root, ['init', '-q']); dna(root, ['start', '--yes']); git(root, ['add', '-A']); git(root, ['commit', '-qm', 'init'])
  make(path.join(root, 'package.json'))
  fs.appendFileSync(path.join(root, 'app/a.css'), '.b { padding: 13px; }\n')
  const t0 = Date.now()
  for (const [args, env] of [[['check', '--audit'], {}], [['check', '--only=lint,cn'], { DNA_HOOK: '1' }], [['doctor'], {}]]) {
    const r = dna(root, args, env)
    expect(!r.timedOut && r.signal === null, `[pkg] ${label}: dna ${args.join(' ')}${env.DNA_HOOK ? ' (hook)' : ''} finishes`, r.out.slice(0, 1500))
  }
  expect(Date.now() - t0 < 60_000, `[pkg] ${label}: all three in under 60 s`, `${Date.now() - t0} ms`)
}

// ── [state] dna's own files and the config: a FIFO, a device or a huge file is named, never read ──
// (a FIFO .dna/state.json, decisions.jsonl or usage.json hung check --audit or doctor; a FIFO config hung
// start --dry-run and check called it "a directory"; a 3 GiB config crashed; a FIFO identity was a stack)
const big = (p) => { const fd = fs.openSync(p, 'w'); fs.ftruncateSync(fd, 3 * 1024 ** 3); fs.closeSync(fd) }
const zeroLink = (p) => fs.symlinkSync('/dev/zero', p)
const fifo = (p) => execFileSync('mkfifo', [p])
for (const [file, makers] of [
  ['.dna/state.json', { fifo, big }], ['.dna/decisions.jsonl', { fifo }], ['.dna/log.jsonl', { fifo }], ['.dna/usage.json', { fifo, big }],
  ['.dna/identity.yaml', { fifo, big }], ['ds-lint.config.json', { fifo, big, zero: zeroLink }],
]) {
  for (const [kind, make] of Object.entries(makers)) {
    const root = tmp('state')
    write(root, { 'app/tokens.css': TOKENS, 'app/a.css': CSS, 'ds-lint.config.json': CONFIG({ engine: 'learned' }) })
    git(root, ['init', '-q']); dna(root, ['start', '--yes']); dna(root, ['check', '--audit'])
    fs.rmSync(path.join(root, file), { force: true })
    make(path.join(root, file))
    const t0 = Date.now()
    const runs = [['check', '--audit'], ['doctor'], ['start', '--dry-run']].map((args) => [args, dna(root, args)])
    const hung = runs.filter(([, r]) => r.timedOut || r.signal !== null).map(([a]) => a.join(' '))
    const stack = runs.filter(([, r]) => /\n\s+at .*\.mjs:\d+/.test(r.out)).map(([a]) => a.join(' '))
    const named = runs[0][1].out.includes(file) && new RegExp(`${kind === 'big' ? 'over the 64 MiB' : kind === 'zero' ? 'character device|outside' : 'a FIFO'}`).test(runs[0][1].out) && !/is a directory/.test(runs[0][1].out)
    expect(!hung.length && !stack.length && named && Date.now() - t0 < 60_000, `[state] ${file} ${kind}: check --audit, doctor and start --dry-run finish, no stack, check names it as what it is`, `hung: ${hung} stack: ${stack}\n${runs[0][1].out.slice(0, 800)}`)
  }
}
{
  // #653 — the user's ledger directory (DNA_LEDGER_DIR) skips the containment check, never the kind or link
  // check: a decisions ledger there linked to /dev/zero is refused, named, and the check finishes
  const root = tmp('state-outside')
  const away = tmp('state-outside-ledger')
  write(root, { 'app/tokens.css': TOKENS, 'app/a.css': CSS, 'ds-lint.config.json': CONFIG() })
  git(root, ['init', '-q']); dna(root, ['start', '--yes'])
  zeroLink(path.join(away, 'decisions.jsonl'))
  const r = dna(root, ['check', '--audit'], { DNA_LEDGER_DIR: away })
  expect(!r.timedOut && r.signal === null && r.code === 1 && /decisions\.jsonl there is a link/.test(r.out), '[state] DNA_LEDGER_DIR: a decisions.jsonl there linked to /dev/zero is refused, named', r.out.slice(0, 800))
}
{
  // a plain `../` token source: named as written, "outside the repository" (not "through a link"), with a fix line
  const root = tmp('outside-entry')
  write(path.dirname(root), { [`${path.basename(root)}-shared/tokens.css`]: ':root{--line:#333333}\n' })
  tmps.push(`${root}-shared`)
  const OUT = `../${path.basename(root)}-shared/tokens.css`
  write(root, { 'app/tokens.css': TOKENS, 'app/a.css': CSS, 'ds-lint.config.json': CONFIG({ tokenSources: ['app/tokens.css', OUT] }) })
  git(root, ['init', '-q']); dna(root, ['start', '--yes'])
  const r = dna(root, ['check', '--audit'])
  expect(r.out.includes(`tokenSources ${JSON.stringify(OUT)} (outside the repository)`) && !/through a link/.test(r.out) && /fix: copy or vendor the file into the repository/.test(r.out), '[outside] a ../ token source is named as written, outside the repository, with the copy-it-in fix', r.out.slice(0, 2000))
}

// ── [guard] core/safe-read.mjs ──────────────────────────────────────────────────────────────
{
  const root = tmp('guard')
  fs.mkdirSync(path.join(root, '.git'))
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"x"}')
  fs.writeFileSync(path.join(root, 'ok.css'), '.a{}')
  fs.symlinkSync('ok.css', path.join(root, 'in.css'))
  fs.symlinkSync('/dev/zero', path.join(root, 'zero.css'))
  fs.symlinkSync(path.join(outsideDir, 'secret.css'), path.join(root, 'out.css'))
  execFileSync('mkfifo', [path.join(root, 'pipe.css')])
  fs.mkdirSync(path.join(root, 'sub'))
  fs.symlinkSync('/dev/zero', path.join(root, 'sub', 'package.json'))
  expect(readText(path.join(root, 'ok.css'), 100, root) === '.a{}' && readText(path.join(root, 'in.css'), 100, root) === '.a{}', '[guard] readText: a file and a link inside are read')
  expect(['zero.css', 'out.css', 'pipe.css'].every((f) => readText(path.join(root, f), 100, root) === null), '[guard] readText: /dev/zero link, outside link, FIFO are null')
  expect(readText(path.join(root, 'ok.css'), 2, root) === null, '[guard] readText: over the cap is null')
  expect(packageJsonText(root) === '{"name":"x"}' && packageJsonText(path.join(root, 'sub'), root) === '', '[guard] packageJsonText: read, or \'\' for a link to /dev/zero')
  let e = null
  try { readProjectText(path.join(root, 'pipe.css')) } catch (x) { e = x }
  expect(e instanceof UnsafeFileError && e.code === 'EDNAUNSAFE' && /FIFO/.test(e.why), '[guard] readProjectText throws UnsafeFileError for a FIFO (no guard root: kind still checked)', e && e.message)
  let missing = null
  try { readProjectText(path.join(root, 'nope.css')) } catch (x) { missing = x }
  expect(missing?.code === 'ENOENT', '[guard] a missing file is ENOENT, as the plain read', missing?.code)
  let dir = null
  try { readProjectText(path.join(root, 'sub')) } catch (x) { dir = x }
  expect(dir?.code === 'EISDIR', '[guard] a directory is EISDIR, as the plain read', dir?.code)
}

// ── [control] a normal repository ───────────────────────────────────────────────────────────
for (const engine of ['old', 'learned']) {
  const root = tmp('control')
  write(root, { 'app/tokens.css': TOKENS, 'app/a.css': CSS + '.b { padding: 13px; color: #00ff00; }\n', 'app/a.tsx': TSX, 'ds-lint.config.json': CONFIG({ engine }), 'package.json': '{"name":"c"}' })
  git(root, ['init', '-q']); dna(root, ['start', '--yes'])
  const r = dna(root, ['check', '--audit'])
  const j = json(dna(root, ['check', '--audit', '--json']))
  expect(!/not read/.test(r.out) && j && !('notReadUnsafe' in j) && !JSON.stringify(j.skipped ?? {}).includes('unsafe'), `[control] ${engine}: a normal repository has no ℹ line, no notReadUnsafe, no unsafe reason`, r.out.slice(0, 1500))
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exit(failures ? 1 : 0)
