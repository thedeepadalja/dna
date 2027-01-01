#!/usr/bin/env node
/**
 * #665 — a check run writes no tracked file. `dna check` (CLI, text and --json), the pre-commit
 * hook's run (DNA_HOOK=1) and the MCP `dna_check` tool left `.dna/decisions.jsonl` modified in
 * a repository that tracked it (the next chat inherited a dirty tree). The ledger is now written
 * by `dna allow`, `dna start` and `dna check --record`; a check that has decisions to record
 * counts them, names the file, and says how.
 *
 * A fresh git repository: `dna start --yes` (writes identity, ledger and .gitignore lines), one
 * commit, then each way of running a check, and `git status --porcelain` must stay empty.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { runStart } from '../core/index.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { oldEngine } from './fixtures/old-engine.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
const status = (cwd) => git(cwd, 'status', '--porcelain').stdout.trim()
const dna = (cwd, args, env = {}) => spawnSync(process.execPath, [BIN, ...oldEngine(args)], { cwd, encoding: 'utf8', env: { ...process.env, ...env } })

console.log('\n#665 — dna check, the hook run and dna_check leave a clean tree')

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-notrack-'))
git(repo, 'init', '-q')
fs.mkdirSync(path.join(repo, 'styles'), { recursive: true })
fs.writeFileSync(path.join(repo, 'styles/app.css'), `:root { --ink: #14141a; --paper: #fbfbf9; }
.page { color: var(--ink); background: var(--paper); padding: 16px; }
.odd {
  /* ds-lint-ignore-next-line off-grid-spacing — the logo is 13px by contract */
  padding: 13px;
  margin: 15px;
}
`)
await runStart({ yes: true, root: repo })
git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'dna start')
expect(status(repo) === '', `the repository is clean after dna start and a commit (got ${JSON.stringify(status(repo))})`)
// a repository that tracks its ledger (the ones the field report found dirty): recorded once, committed
dna(repo, ['check', '--audit', '--record'])
git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'ledger')
expect(status(repo) === '', 'clean after the explicit --record run and a commit')
const ledger = path.join(repo, '.dna/decisions.jsonl')
expect(git(repo, 'ls-files', '.dna/decisions.jsonl').stdout.trim() === '.dna/decisions.jsonl', 'the ledger is tracked')
const ledgerBefore = fs.readFileSync(ledger, 'utf8')

// ── the CLI, in each mode ──
for (const args of [['check', '--audit'], ['check'], ['check', '--audit', '--json'], ['check', '--audit', '--only=lint']]) {
  const r = dna(repo, args)
  expect(r.status === 1 || r.status === 0, `dna ${args.join(' ')} ran (exit ${r.status})`)
  expect(status(repo) === '', `dna ${args.join(' ')} leaves git status clean (got ${JSON.stringify(status(repo))})`)
}
const hook = dna(repo, ['check', '--audit'], { DNA_HOOK: '1' })
expect(status(repo) === '', `the hook's run (DNA_HOOK=1) leaves git status clean (exit ${hook.status}; ${JSON.stringify(status(repo))})`)

// ── the MCP tool ──
{
  const tools = {}
  checkToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root: repo }))
  for (const args of [{ audit: true }, { audit: false }]) {
    const res = JSON.parse((await tools.dna_check({ cwd: repo, ...args })).content[0].text)
    expect(['fail', 'pass', 'no-op'].includes(res.status), `dna_check ${JSON.stringify(args)} answered (${res.status})`)
    expect(status(repo) === '', `dna_check ${JSON.stringify(args)} leaves git status clean (got ${JSON.stringify(status(repo))})`)
  }
}
expect(fs.readFileSync(ledger, 'utf8') === ledgerBefore, 'the ledger is byte for byte what it was')

// ── `dna check --record` is the explicit way, and it does write ──
{
  fs.appendFileSync(path.join(repo, 'styles/app.css'), `.more {
  /* ds-lint-ignore-next-line off-grid-spacing — a second contract value */
  padding: 11px;
}
`)
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'more')
  const plain = dna(repo, ['check', '--audit'])
  expect(/1 new trust-decision\(s\) not recorded in \.dna\/decisions\.jsonl/.test(plain.stdout + plain.stderr) && /dna check --audit --record/.test(plain.stdout + plain.stderr), 'a check with a decision it did not record counts it and says how to record it')
  expect(fs.readFileSync(ledger, 'utf8') === ledgerBefore, 'and wrote nothing')
  const tools = {}
  checkToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root: repo }))
  const viaMcp = JSON.parse((await tools.dna_check({ cwd: repo, audit: true })).content[0].text)
  expect(viaMcp.decisionsNotRecorded?.count === 1 && viaMcp.decisionsNotRecorded.fix === 'dna check --audit --record', `dna_check carries decisionsNotRecorded (got ${JSON.stringify(viaMcp.decisionsNotRecorded)})`)
  const r = dna(repo, ['check', '--audit', '--record'])
  const after = fs.readFileSync(ledger, 'utf8')
  expect(after !== ledgerBefore && /second contract value/.test(after), `--record appends the new decision (exit ${r.status})`)
  expect(/ledger/.test(status(repo)) || /decisions\.jsonl/.test(status(repo)), 'and only then is the tracked ledger modified')
  const again = dna(repo, ['check', '--audit', '--record'])
  expect(again.status === r.status && fs.readFileSync(ledger, 'utf8') === after, 'a second --record run appends nothing new')
}

// ── local state: a plain check after --audit still quotes the last audit; the rules notice shows once ──
{
  const r2 = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-notrack-state-'))
  git(r2, 'init', '-q')
  fs.mkdirSync(path.join(r2, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(r2, 'styles/app.css'), ':root { --ink: #14141a; --paper: #fbfbf9; }\n.page { color: var(--ink); background: var(--paper); padding: 16px; }\n')
  await runStart({ yes: true, root: r2 })
  git(r2, 'add', '-A'); git(r2, 'commit', '-qm', 'start')
  const fresh = dna(r2, ['check', '--audit'])
  expect(!/not recorded/.test(fresh.stdout + fresh.stderr), 'a fresh project is not told "N not recorded" for its default severities')
  expect(status(r2) === '', 'and its tree is clean')
  const diff = dna(r2, ['check'])
  expect(/last full audit/.test(diff.stdout) && !/no full audit recorded yet/.test(diff.stdout), `a plain check after --audit quotes the last full audit (got ${JSON.stringify(diff.stdout.split('\n').filter((l) => /audit/.test(l)).join(' | ').slice(0, 160))})`)
  expect(status(r2) === '', 'with the tree still clean (state.json is ignored)')
  // the rules notice: a ledger that exists, a config naming one rule only
  dna(r2, ['check', '--audit', '--record'])
  git(r2, 'add', '-A'); git(r2, 'commit', '-qm', 'ledger')
  fs.writeFileSync(path.join(r2, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['styles'], rules: { 'off-grid-spacing': { severity: 'error' } } }))
  fs.rmSync(path.join(r2, '.dna/state.json'), { force: true })
  const ledgerPath = path.join(r2, '.dna/decisions.jsonl')
  // a ledger from before the marker existed: the lines of the decisions, none saying which default rules had been seen
  fs.writeFileSync(ledgerPath, fs.readFileSync(ledgerPath, 'utf8').split('\n').filter((l) => l && !l.includes('"type":"rules-merge"')).join('\n') + '\n')
  const ledgerBefore2 = fs.readFileSync(ledgerPath, 'utf8')
  const NOTICE = /built-in default rule\(s\) are active that your config does not mention/
  const first2 = dna(r2, ['check', '--audit'])
  expect(NOTICE.test(first2.stdout) && /Shown once on this machine/.test(first2.stdout), 'the rules notice is shown by the first check')
  const second2 = dna(r2, ['check', '--audit'])
  expect(!NOTICE.test(second2.stdout), 'and not by the next one (state.json remembers it)')
  expect(fs.readFileSync(ledgerPath, 'utf8') === ledgerBefore2, 'the ledger is untouched by both')
  fs.rmSync(path.join(r2, '.dna/state.json'), { force: true })
  dna(r2, ['check', '--audit', '--record'])
  expect(/"type":"rules-merge"/.test(fs.readFileSync(ledgerPath, 'utf8')), '--record writes the rules-merge marker to the ledger')
  fs.rmSync(path.join(r2, '.dna/state.json'), { force: true })
  expect(!NOTICE.test(dna(r2, ['check', '--audit']).stdout), 'and a clone with no state.json is not shown the notice again')
  // the MCP tool keeps the same local state: a dna_check --audit, then a plain check that quotes it
  fs.rmSync(path.join(r2, '.dna/state.json'), { force: true })
  const mcpTools = {}
  checkToolGroup.register({ tool: (name, _d, _s, handler) => { mcpTools[name] = handler } }, async () => ({ root: r2 }))
  await mcpTools.dna_check({ cwd: r2, audit: true })
  expect(/last full audit/.test(dna(r2, ['check']).stdout), 'dna_check --audit keeps the last full audit in state.json too')
  // a clone (no state.json, so "first run" again) with a ledger: a changed severity is still a decision that is not recorded
  {
    const r3 = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-notrack-clone-'))
    git(r3, 'init', '-q')
    fs.mkdirSync(path.join(r3, 'styles'), { recursive: true })
    fs.writeFileSync(path.join(r3, 'styles/app.css'), ':root { --ink: #14141a; --paper: #fbfbf9; }\n.page { color: var(--ink); background: var(--paper); padding: 16px; }\n')
    await runStart({ yes: true, root: r3 })
    dna(r3, ['check', '--audit', '--record'])
    git(r3, 'add', '-A'); git(r3, 'commit', '-qm', 'recorded')
    const clone = path.join(os.tmpdir(), `dna-notrack-clone-copy-${process.pid}`)
    fs.rmSync(clone, { recursive: true, force: true })
    git(os.tmpdir(), 'clone', '-q', r3, clone)
    expect(!fs.existsSync(path.join(clone, '.dna/state.json')), 'the clone has no state.json')
    const quiet = dna(clone, ['check', '--audit'])
    expect(!/not recorded/.test(quiet.stdout + quiet.stderr), 'a clone with its ledger and no change is told nothing is unrecorded')
    fs.writeFileSync(path.join(clone, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['styles'], rules: { 'color-family-allowlist': { severity: 'off' } } }))
    fs.rmSync(path.join(clone, '.dna/state.json'), { force: true })
    const changed = dna(clone, ['check', '--audit'])
    expect(/1 new trust-decision\(s\) not recorded/.test(changed.stdout), `a severity changed in a clone is counted as not recorded (got ${JSON.stringify((changed.stdout.match(/.*not recorded.*/) ?? [''])[0].slice(0, 100))})`)
    const before3 = fs.readFileSync(path.join(clone, '.dna/decisions.jsonl'), 'utf8').split('\n').filter(Boolean).length
    dna(clone, ['check', '--audit', '--record'])
    expect(fs.readFileSync(path.join(clone, '.dna/decisions.jsonl'), 'utf8').split('\n').filter(Boolean).length === before3 + 1, '--record then writes exactly that decision')
    fs.rmSync(clone, { recursive: true, force: true }); fs.rmSync(r3, { recursive: true, force: true })
  }
  fs.rmSync(r2, { recursive: true, force: true })
}

fs.rmSync(repo, { recursive: true, force: true })
console.log(failures ? `\n✗ no tracked writes — ${failures} failure(s).` : '\n✓ no tracked writes — a check, the hook and dna_check leave git status clean; --record writes the ledger.')
process.exit(failures ? 1 : 0)
