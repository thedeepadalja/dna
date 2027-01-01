#!/usr/bin/env node
/**
 * Issue #1: the old ledger (`core/old-ledger.mjs`) is opened once and judged on that open descriptor.
 *
 *   [regular]   an ordinary old ledger is read and copied, BOM, CRLF and malformed line included.
 *   [hardlink]  a hard link to .git/hooks/pre-commit, and one to a file outside, is refused and named
 *               by doctor and `dna ledger copy`; no byte of it is read or copied.
 *   [cap]       a file one byte over the cap is refused before a byte is read; one at the cap is read.
 *   [race]      a file swapped after the check by path (for a hard link, a link, a FIFO, a bigger
 *               file, a linked directory) is refused; the path is opened once, never again.
 *   [fd]        every descriptor opened is closed, on each refusal, on a read error and on success.
 *   [workflow]  publish.yml has no trigger but workflow_dispatch, and checks the confirmed version.
 *   [yarn]      the yarn case of repo-local-packages names a skip when yarn is not on PATH.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runDoctor, loadConfig } from '../core/index.mjs'
import { oldLedgerOf, runLedgerCopy, MAX_OLD_LEDGER_BYTES } from '../core/old-ledger.mjs'

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const POSIX = process.platform !== 'win32'
const J = JSON.stringify
let failures = 0
const expect = (cond, msg, got) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${got ? `\n      got: ${got()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nold-ledger-hardening (#1): one open, checked and read on its own descriptor')

const scratch = []
const mk = (tag) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-old-ledger-${tag}-`))); scratch.push(d); return d }
process.on('exit', () => { for (const d of scratch) fs.rmSync(d, { recursive: true, force: true }) })
const GOOD = `${J({ type: 'severity', rule: 'prefer-token', scope: 'warn', reason: 'first' })}\n`
const SECRET = `${J({ type: 'note', rule: 'x', scope: 'SECRET', reason: 'SECRET' })}\n`
function project(tag, text = GOOD) {
  const root = mk(tag)
  for (const d of ['.git/hooks', '.ds-lint', 'ui']) fs.mkdirSync(path.join(root, d), { recursive: true })
  fs.writeFileSync(path.join(root, '.git/HEAD'), 'ref: refs/heads/main\n')
  fs.writeFileSync(path.join(root, 'ui/a.css'), '.a{color:red}\n')
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), J({ includePaths: ['ui'], ledgerDir: '.ds-lint' }) + '\n')
  const old = path.join(root, '.ds-lint/decisions.jsonl')
  if (text != null) fs.writeFileSync(old, text)
  return { root, old, active: path.join(root, '.dna/decisions.jsonl') }
}

/** Run `fn` with `fs` watched: the opens of `old`, the bytes read from it, the descriptors left open.
 *  `afterCheck` runs once, right before the first open of `old` (the gap a race would use);
 *  `afterOpen` right after it. */
function watched(old, fn, { afterCheck, afterOpen, failRead } = {}) {
  const real = { openSync: fs.openSync, closeSync: fs.closeSync, readSync: fs.readSync, readFileSync: fs.readFileSync }
  const seen = { opens: 0, bytes: 0, left: new Set(), byPath: 0 }
  const mine = new Set()
  let pending = afterCheck
  fs.openSync = (p, ...a) => {
    if (p !== old) return real.openSync(p, ...a)
    seen.opens++; seen.flags = a[0]
    if (pending) { const f = pending; pending = null; f() }
    const fd = real.openSync(p, ...a)
    mine.add(fd); seen.left.add(fd)
    afterOpen?.()
    return fd
  }
  fs.closeSync = (fd) => { seen.left.delete(fd); mine.delete(fd); return real.closeSync(fd) }
  fs.readSync = (fd, ...a) => {
    if (mine.has(fd) && failRead) throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' })
    const n = real.readSync(fd, ...a)
    if (mine.has(fd)) seen.bytes += n
    return n
  }
  fs.readFileSync = (p, ...a) => { if (p === old) seen.byPath++; return real.readFileSync(p, ...a) }
  try { seen.result = fn() } finally { Object.assign(fs, real) }
  return seen
}
const look = (p, opts) => watched(p.old, () => oldLedgerOf(p.root, loadConfig(p.root)), opts)
const ledgerLine = async (root) => (await runDoctor({ root })).checks.find((c) => c.id === 'ledger-paths')
const clean = (s) => s.left.size === 0 && s.opens <= 1 && s.byPath === 0

// ── [regular] ──
{
  const text = `\ufeff${GOOD.trimEnd()}\r\nnot json\n\n${SECRET}`
  const p = project('regular', text)
  const s = look(p)
  expect(!s.result.problem && s.result.entries.length === 2 && J(s.result.lines) === '[1,4]' && J(s.result.malformed.map((m) => m.line)) === '[2]', '[regular] BOM, CRLF, a blank line and a malformed line are read as every ledger is', () => J(s.result))
  expect(s.opens === 1 && clean(s), '[regular] opened once, never by path again, closed', () => J(s))
  const c = runLedgerCopy({ root: p.root })
  expect(c.code === 0 && c.copied === 2 && fs.readFileSync(p.active, 'utf8') === GOOD + SECRET && fs.readFileSync(p.old, 'utf8') === text, '[regular] copied; the old file is left as it was', () => J(c))
}

if (POSIX) {
  const { O_NOFOLLOW, O_NONBLOCK } = fs.constants
  const s = look(project('flags'))
  expect((s.flags & O_NOFOLLOW) && (s.flags & O_NONBLOCK), '[regular] opened with O_NOFOLLOW and O_NONBLOCK', () => String(s.flags))
}

// ── [hardlink] ──
if (!POSIX) console.log('  - [hardlink] skipped: link counts are not checked on Windows')
else {
  for (const where of ['.git/hooks/pre-commit', 'outside']) {
    const p = project('hardlink', null)
    const target = where === 'outside' ? path.join(mk('outside'), 'private') : path.join(p.root, where)
    fs.writeFileSync(target, SECRET)
    fs.linkSync(target, p.old)
    const s = look(p)
    expect(/^is a hard link \(2 names for one file\)/.test(s.result.problem ?? '') && !s.result.entries && s.bytes === 0 && clean(s), `[hardlink] to ${where}: refused, not a byte read`, () => J(s))
    const c = runLedgerCopy({ root: p.root })
    expect(c.code === 1 && /\.ds-lint\/decisions\.jsonl is a hard link/.test(c.message) && /Nothing copied/.test(c.message) && !fs.existsSync(p.active), `[hardlink] to ${where}: dna ledger copy names it, copies nothing`, () => J(c))
    const lp = await ledgerLine(p.root)
    expect(lp?.status === 'warn' && /is a hard link/.test(lp.detail) && !J(lp).includes('SECRET'), `[hardlink] to ${where}: dna doctor names it`, () => J(lp))
  }
}

// ── [cap] ──
{
  const pad = (size) => GOOD + '\n'.repeat(size - GOOD.length)
  const over = project('over', pad(MAX_OLD_LEDGER_BYTES + 1))
  const s = look(over)
  expect(new RegExp(`^is ${MAX_OLD_LEDGER_BYTES + 1} bytes, over the 10 MiB`).test(s.result.problem ?? '') && s.bytes === 0 && clean(s), '[cap] one byte over: refused, not a byte read', () => J({ ...s, result: s.result.problem }))
  const c = runLedgerCopy({ root: over.root })
  expect(c.code === 1 && /over the 10 MiB/.test(c.message) && !fs.existsSync(over.active), '[cap] dna ledger copy names it, copies nothing', () => J(c))
  const at = look(project('at', pad(MAX_OLD_LEDGER_BYTES)))
  expect(!at.result.problem && at.result.entries.length === 1 && clean(at), '[cap] a file at the cap is read', () => J({ ...at, result: at.result.problem }))
}

// ── [race] the file changes between the check by path and the open ──
{
  const swaps = [
    ['a bigger file', /over the 10 MiB/, (p, secret, big) => fs.renameSync(big, p.old)],
    ...(POSIX ? [
      ['a hard link', /is a hard link/, (p, secret) => { fs.rmSync(p.old); fs.linkSync(secret, p.old) }],
      ['a link', /is a link/, (p, secret) => { fs.rmSync(p.old); fs.symlinkSync(secret, p.old) }],
      ['a FIFO', /is not a regular file/, (p) => { fs.rmSync(p.old); spawnSync('mkfifo', [p.old]) }],
      ['a directory that is a link', /reached through a link/, (p, secret) => { fs.rmSync(path.dirname(p.old), { recursive: true }); fs.symlinkSync(path.dirname(secret), path.dirname(p.old)) }],
    ] : []),
  ]
  for (const [what, re, swap] of swaps) {
    const p = project('race')
    const secret = path.join(mk('secret'), 'decisions.jsonl')
    fs.writeFileSync(secret, SECRET)
    const big = path.join(path.dirname(secret), 'big')
    fs.writeFileSync(big, '')
    fs.truncateSync(big, MAX_OLD_LEDGER_BYTES + 1)
    const s = look(p, { afterCheck: () => swap(p, secret, big) })
    expect(s.opens === 1 && re.test(s.result.problem ?? '') && !s.result.entries && s.bytes === 0 && clean(s), `[race] swapped for ${what}: refused, not a byte read`, () => J(s))
  }
}

if (POSIX) {
  // the directory is a link only while the file is opened: every check by path sees the real one
  const p = project('swapback')
  const outside = mk('outside-dir')
  fs.writeFileSync(path.join(outside, 'decisions.jsonl'), SECRET)
  const dir = path.dirname(p.old), aside = `${dir}-aside`
  const s = look(p, {
    afterCheck: () => { fs.renameSync(dir, aside); fs.symlinkSync(outside, dir) },
    afterOpen: () => { fs.rmSync(dir); fs.renameSync(aside, dir) },
  })
  expect(/^changed while dna opened it/.test(s.result.problem ?? '') && s.bytes === 0 && clean(s), '[race] a directory swapped for a link and back: refused, not a byte read', () => J(s))
}

// ── [fd] ──
{
  const s = look(project('eio'), { failRead: true })
  expect(s.opens === 1 && /^could not be read/.test(s.result.problem ?? '') && clean(s), '[fd] a read that fails is named, and the descriptor closed', () => J(s))
}

// ── [workflow] ──
{
  const yml = fs.readFileSync(path.join(PKG, '.github/workflows/publish.yml'), 'utf8')
  const on = /^on:\n((?:[ \t]+.*\n|\n)*)/m.exec(yml)?.[1] ?? ''
  const triggers = on.split('\n').filter((l) => /^ {2}\S/.test(l)).map((l) => l.trim())
  expect(J(triggers) === '["workflow_dispatch:"]', '[workflow] publish.yml is started by workflow_dispatch only', () => J(triggers))
  expect(/confirm_version:[\s\S]*required: true/.test(on) && /"\$PKG_VER" != "\$CONFIRM_VERSION"/.test(yml) && !/GITHUB_REF_NAME/.test(yml), '[workflow] the confirmed version is required and compared')
}

// ── [yarn] the yarn statements of repo-local-packages, run with an empty PATH ──
{
  const src = fs.readFileSync(path.join(PKG, 'test/repo-local-packages.test.mjs'), 'utf8')
  const block = /^const yarn = spawnSync\([\s\S]*?(?=^else \{)/m.exec(src)?.[0]
  expect(!!block, '[yarn] setup: the yarn probe is found in test/repo-local-packages.test.mjs')
  const empty = mk('path')
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { spawnSync } from 'node:child_process'\nconst tmp = ${J(empty)}, env = { ...process.env, PATH: tmp, Path: tmp }\n${block ?? ''}`], { encoding: 'utf8' })
  expect(r.status === 0 && /^ {2}- \[B yarn 1\] skipped: .*\n$/.test(r.stdout), '[yarn] not on PATH: a named skip, exit 0', () => J([r.status, r.stdout, r.stderr]))
}

if (failures) { console.log(`\n✗ old-ledger-hardening: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ old-ledger-hardening: all checks passed')
