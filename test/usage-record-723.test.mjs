#!/usr/bin/env node
/**
 * Issue #723 (3) — `dna check --audit --record` wrote `.dna/usage.json` (committed) from every file
 * on disk, an untracked scratch file included. It now writes the counts only when every file they
 * hold a value from is committed; otherwise it writes nothing there and names the files. Outside
 * git it writes them and says they are of every file on disk.
 *
 *   [untracked]  an untracked scratch file: usage.json unchanged, the file named (untracked), --json
 *                carries `learnedUsage.written: false` and `uncommitted`; the check itself still runs.
 *   [modified]   a tracked file with an uncommitted edit (unstaged, then staged): named, not written.
 *   [clean]      committed: written, holding exactly the committed files' values.
 *   [unstyled]   an untracked file with no style value does not hold the write.
 *   [no-git]     no repository: written, with the line saying it is every file on disk.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runLint } from '../core/index.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, got) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${got ? `\n      got: ${typeof got === 'function' ? got() : JSON.stringify(got)}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nusage-record (#723) — check --audit --record counts only committed code into .dna/usage.json')

const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const scratch = []
const mk = (tag) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-723-usage-${tag}-`))); scratch.push(d); return d }
const write = (root, files) => { for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t) } }
const read = (root, f) => { try { return fs.readFileSync(path.join(root, f), 'utf8') } catch { return null } }
const git = (root, ...a) => spawnSync('git', a, { cwd: root, env, encoding: 'utf8' })
const cli = (root, ...args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd: root, env, encoding: 'utf8', timeout: 180_000 }); return { code: r.status, out: r.stdout, err: r.stderr } }
const usageFilesOf = (root) => { const u = JSON.parse(read(root, '.dna/usage.json') ?? '{"entries":[]}'); return [...new Set((u.entries ?? []).flatMap((e) => e.files ?? []))].sort() }
// the CLI's text (the ⚠ / ℹ lines), and the lint result's `learnedUsage` (the library form, which records like --record)
const record = (root) => cli(root, 'check', '--audit', '--record')
async function lintUsage(root) { const log = console.log; console.log = () => {}; try { return (await runLint({ root, audit: true })).learnedUsage } finally { console.log = log } }
const text = (r) => r.out + r.err

const FILES = {
  'ui/tokens.css': ':root{--ink:#111111;--paper:#fafafa}\n',
  'ui/a.css': '.a{color:var(--ink);padding:8px}\n.b{color:var(--paper);padding:8px}\n',
  'ui/B.tsx': 'export const B = () => <div style={{ padding: 8, color: "var(--ink)" }} />\n',
  'ds-lint.config.json': JSON.stringify({ includePaths: ['ui'], tokenSources: ['ui/tokens.css'] }, null, 2) + '\n',
}
function committedProject(tag) {
  const root = mk(tag)
  git(root, 'init', '-q'); git(root, 'config', 'maintenance.auto', 'false'); git(root, 'config', 'gc.auto', '0')
  write(root, FILES)
  cli(root, 'start', '--yes')
  git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'init')
  return root
}

// ── [untracked] ──────────────────────────────────────────────────────────────────────────
{
  const root = committedProject('untracked')
  const before = read(root, '.dna/usage.json')
  expect(before != null && !usageFilesOf(root).includes('ui/scratch.css'), '[untracked] fixture: dna start wrote usage.json from the committed files')
  write(root, { 'ui/scratch.css': '.s{padding:13px;margin:13px;gap:13px}\n' })
  const r = record(root)
  expect(read(root, '.dna/usage.json') === before, '[untracked] usage.json is not rewritten from an untracked scratch file', () => read(root, '.dna/usage.json'))
  expect(/⚠ usage counts not written — 1 file whose values the counts hold is not committed: ui\/scratch\.css \(untracked\) — `--record` writes \.dna\/usage\.json only from committed code/.test(text(r)) && /git stash -u/.test(text(r)), '[untracked] the ⚠ line names the file, why, and what clears it', () => text(r))
  const lu = await lintUsage(root)
  expect(lu?.written === false && JSON.stringify(lu.uncommitted) === '["ui/scratch.css"]' && /not committed/.test(lu.problem) && read(root, '.dna/usage.json') === before, '[untracked] the result: learnedUsage.written false, uncommitted, problem', () => JSON.stringify(lu))
  expect(/ds-lint|lint/.test(text(r)) && r.code !== null, '[untracked] the check itself still ran and reported', () => text(r).slice(0, 400))
}

// ── [many] review round 1 — over 8 files: the line says where all of them are, and `dna check --json` has them ──
{
  const root = committedProject('many')
  const names = Array.from({ length: 10 }, (_, i) => `ui/s${i}.css`)
  write(root, Object.fromEntries(names.map((f, i) => [f, `.s${i}{padding:${13 + i}px}\n`])))
  const r = cli(root, 'check', '--audit', '--record', '--json')
  let doc = null
  try { doc = JSON.parse(r.out) } catch { /* named below */ }
  expect(/… and 2 more \(`dna check --json` lists them all in usageNotRecorded\.uncommitted\)/.test(r.err), '[many] the ⚠ line says where the rest are', () => r.err.split('\n').find((l) => /usage counts not written/.test(l)))
  expect(JSON.stringify(doc?.usageNotRecorded?.uncommitted) === JSON.stringify(names) && doc.usageNotRecorded.file === '.dna/usage.json' && /not committed/.test(doc.usageNotRecorded.problem), '[many] dna check --json carries usageNotRecorded with all 10 files', () => JSON.stringify(doc?.usageNotRecorded))
}

// ── [modified] / [clean] ─────────────────────────────────────────────────────────────────
{
  const root = committedProject('modified')
  const before = read(root, '.dna/usage.json')
  write(root, { 'ui/a.css': '.a{color:var(--ink);padding:8px}\n.b{color:var(--paper);padding:21px}\n' })
  const r = record(root)
  expect(read(root, '.dna/usage.json') === before && /1 file whose values the counts hold is not committed: ui\/a\.css — /.test(text(r)), '[modified] an unstaged edit to a tracked file: named (not as untracked), not written', () => text(r))
  git(root, 'add', 'ui/a.css')
  const s = record(root)
  expect(read(root, '.dna/usage.json') === before && /not committed: ui\/a\.css — /.test(text(s)), '[modified] staged but not committed: still named, not written', () => text(s))
  git(root, 'commit', '-q', '-m', 'edit')
  const c = record(root)
  expect(/ℹ usage counts → \.dna\/usage\.json/.test(text(c)) && read(root, '.dna/usage.json') !== before && /21/.test(read(root, '.dna/usage.json')), '[clean] once committed, the counts are written with the committed value', () => text(c))
  expect(usageFilesOf(root).length > 0 && usageFilesOf(root).every((f) => ['ui/B.tsx', 'ui/a.css', 'ui/tokens.css'].includes(f)), '[clean] the counts hold only committed files', () => usageFilesOf(root))
}

// ── [unstyled] ───────────────────────────────────────────────────────────────────────────
{
  const root = committedProject('unstyled')
  write(root, { 'ui/notes.ts': 'export const n = 1\n' })
  const r = record(root)
  expect(/ℹ usage counts → \.dna\/usage\.json/.test(text(r)) && !/usage counts not written/.test(text(r)), '[unstyled] an untracked file holding no style value does not hold the write', () => text(r))
}

// ── [no-git] ─────────────────────────────────────────────────────────────────────────────
{
  const root = mk('nogit')
  write(root, FILES)
  cli(root, 'start', '--yes')
  write(root, { 'ui/scratch.css': '.s{padding:13px}\n' })
  const r = record(root)
  const lu = await lintUsage(root)
  expect(/ℹ usage counts → \.dna\/usage\.json.* — not a git repository: the usage counts in \.dna\/usage\.json are of every file on disk/.test(text(r)) && lu?.written === true && /every file on disk/.test(lu.note) && usageFilesOf(root).includes('ui/scratch.css'), '[no-git] written, and the line says it is every file on disk — never a silent green', () => text(r) + JSON.stringify(lu))
}

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall usage-record checks passed')
