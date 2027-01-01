#!/usr/bin/env node
/**
 * Issue #354 (item 1) — every ledger path dna prints or proposes is the one it uses.
 *
 * `dna check` writes `log.jsonl` / `state.json` / `decisions.jsonl` under `ledgerDir`
 * (`logFile` / `stateFile` / `decisionsFile` override each). Two places hard-coded `.dna/`:
 * the `.gitignore` proposal of `dna start` (and its "already up to date" check), and the
 * rules-merge upgrade notice's "a `rules-merge` line in .dna/decisions.jsonl". With
 * `"ledgerDir": ".ds-lint"` the first ignored files that were never written and left the
 * real ones unignored; the second named a file that does not exist.
 *
 *   [gitignore]  the proposal, --yes, the up-to-date check and the header name the real files
 *   [override]   logFile / stateFile are honoured
 *   [outside]    a ledger outside the project (#314) is named, not proposed
 *   [default]    no ledger setting: byte-identical to before
 *   [notice]     the rules-merge notice names the real decisions file
 *
 * #685 — a repository config's `ledgerDir`, `logFile`, `decisionsFile` and `stateFile` are ignored (a
 * committed `"logFile": ".git/hooks/pre-commit"` ran code); the ledger moves only with the user's
 * --ledger-dir / DNA_LEDGER_DIR. So the ledgerDir cases set DNA_LEDGER_DIR to that directory inside the
 * project (`userProject`), and the logFile / stateFile / decisionsFile cases check they are ignored.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { runStart, runLint, runDoctor, formatRulesUpgradeNotice, DEFAULT_CONFIG } from '../core/index.mjs'
import { GITIGNORE_ENTRIES, withGitignoreEntries, ledgerGitignoreEntries } from '../core/gitignore.mjs'

let failures = 0
const expect = (cond, msg, detail) => {
  if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(String(typeof detail === 'function' ? detail() : detail).split('\n').map((l) => `      ${l}`).join('\n')) }
  else console.log(`  ✓ ${msg}`)
}
console.log('\nledger-dir-paths (issue #354) — the .gitignore proposal and the rules-merge notice use the configured ledger')

async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}
function project(config = null) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-354-'))
  fs.mkdirSync(path.join(tmp, 'src'))
  fs.writeFileSync(path.join(tmp, 'src/a.css'), ':root { --ink: #14141a; }\n.a { color: var(--ink); padding: 16px; }\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  if (config) fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['src'], tokenSources: ['src/**/*.css'], ...config })) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  return tmp
}
/** #685 — a project whose ledger is the user's directory `<root>/<dir>` (DNA_LEDGER_DIR, set until the
 *  next `userProject` / `noUser`): what `"ledgerDir": "<dir>"` in its config did before #685. */
function userProject(dir, config = {}) {
  const root = project(config)
  process.env.DNA_LEDGER_DIR = path.join(root, dir)
  return root
}
const noUser = () => { delete process.env.DNA_LEDGER_DIR }
const quiet = async (fn) => { const w = process.stderr.write; process.stderr.write = () => true; try { return await fn() } finally { process.stderr.write = w } }
const gitignoreOf = (root) => (fs.existsSync(path.join(root, '.gitignore')) ? fs.readFileSync(path.join(root, '.gitignore'), 'utf8') : null)
const lines = (text) => (text ?? '').split('\n')

// ── [gitignore] ledgerDir ────────────────────────────────────────────────────────────
{
  const root = userProject('.ds-lint', {})
  const preview = await capture(() => runStart({ root }))
  expect(preview.out.includes('+ .ds-lint/log.jsonl') && preview.out.includes('+ .ds-lint/state.json'), '[gitignore] the proposal names .ds-lint/log.jsonl and .ds-lint/state.json', preview.out)
  expect(!preview.out.includes('.dna/log.jsonl') && !preview.out.includes('.dna/state.json'), '[gitignore] ...and no longer proposes the .dna/ ones, which are never written here')
  expect(gitignoreOf(root) === null, '[gitignore] a run without --yes writes no .gitignore')
  const yes = await capture(() => runStart({ root, force: true, yes: true }))
  const written = gitignoreOf(root)
  expect(lines(written).filter((l) => l && !l.startsWith('#')).join(',') === '.ds-lint/log.jsonl,.ds-lint/state.json', '[gitignore] --yes writes exactly those two lines', written)
  expect(/^# .*\.ds-lint\/log\.jsonl and \.ds-lint\/state\.json are not\)$/m.test(written) && !/\.dna\//.test(written.replace(/identity\.yaml/g, '')), '[gitignore] the header comment names the files actually ignored', written)
  expect(yes.out.includes('.gitignore updated — .gitignore (.ds-lint/log.jsonl, .ds-lint/state.json ignored;'), '[gitignore] the "updated" line names the real files', yes.out)
  const again = await capture(() => runStart({ root, force: true, yes: true }))
  expect(again.out.includes('.gitignore already up to date — .gitignore (.ds-lint/log.jsonl and .ds-lint/state.json already ignored; not written)') && gitignoreOf(root) === written, '[gitignore] a .gitignore that already has them is "already up to date" and is not written again', again.out)
  // the check really reads the configured lines: a .gitignore holding only the OLD default
  // lines is not "up to date" for this project, and those lines are left in place
  const old = userProject('.ds-lint', {})
  fs.writeFileSync(path.join(old, '.gitignore'), 'node_modules/\n.dna/log.jsonl\n.dna/state.json\n')
  const upgraded = await capture(() => runStart({ root: old, yes: true }))
  expect(gitignoreOf(old) === 'node_modules/\n.dna/log.jsonl\n.dna/state.json\n\n.ds-lint/log.jsonl\n.ds-lint/state.json\n' && !upgraded.out.includes('already up to date'), '[gitignore] lines an older run added are never removed; the real ones are appended', gitignoreOf(old))
  const half = userProject('.ds-lint', {})
  fs.writeFileSync(path.join(half, '.gitignore'), '.ds-lint/state.json\n')
  const halfOut = await capture(() => runStart({ root: half, yes: true }))
  expect(gitignoreOf(half) === '.ds-lint/state.json\n\n.ds-lint/log.jsonl\n' && halfOut.out.includes('.gitignore updated'), '[gitignore] one line already present: only the missing one is appended')
  for (const r of [root, old, half]) fs.rmSync(r, { recursive: true, force: true })
  noUser()
}

// ── [override] logFile / stateFile ───────────────────────────────────────────────────
// #685 — a config's logFile / stateFile are ignored: the .gitignore lines and the files written are .dna/'s
{
  const root = project({ logFile: 'var/dna/run.jsonl', stateFile: '.cache/dna-state.json' })
  await quiet(() => capture(() => runStart({ root, yes: true })))
  const written = gitignoreOf(root)
  expect(lines(written).filter((l) => l && !l.startsWith('#')).join(',') === '.dna/log.jsonl,.dna/state.json', '[override] a config\'s logFile and stateFile are ignored: the .dna/ lines are proposed (#685)', written)
  fs.writeFileSync(path.join(root, 'src/b.css'), '.b { padding: 13px; }\n') // a finding, so a log line is written // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  await quiet(() => capture(() => runLint({ root, audit: true })))
  expect(fs.existsSync(path.join(root, '.dna/log.jsonl')) && fs.existsSync(path.join(root, '.dna/state.json')) && !fs.existsSync(path.join(root, 'var')) && !fs.existsSync(path.join(root, '.cache')), '[override] control: `dna check` writes exactly the files the .gitignore names, under .dna/')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [outside] absolute / outside-the-project ledgers are named, not proposed ─────────
{
  const away = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-354-away-'))
  // #653 — a ledger outside the project is the user's own choice only (DNA_LEDGER_DIR / --ledger-dir)
  const root = project({ includePaths: ['src'] })
  process.env.DNA_LEDGER_DIR = away
  let none
  try { none = await capture(() => runStart({ root, yes: true })) } finally { delete process.env.DNA_LEDGER_DIR }
  expect(gitignoreOf(root) === null, '[outside] a ledger entirely outside the project: no .gitignore is created')
  expect(none.out.includes(`.gitignore not changed — .gitignore (the ledger files ${path.join(away, 'log.jsonl')} and ${path.join(away, 'state.json')} are outside the project, so nothing is proposed for it)`), '[outside] ...and the output names the real paths and says why', none.out)
  fs.rmSync(root, { recursive: true, force: true })

  // #653 — one ledger file outside and one inside can only come from a config now, which cannot send a write
  // outside (its `ledger.allowOutside` is ignored): refused, nothing written there; the pure function still
  // splits such a pair
  const mixed = project({ ledgerDir: '.ds-lint', stateFile: path.join(away, 'state.json'), ledger: { allowOutside: true } })
  let m
  try { m = await capture(() => runStart({ root: mixed, yes: true })) } catch (e) { m = { out: String(e?.message ?? e) } }
  expect(!fs.existsSync(path.join(away, 'state.json')), '[outside] a config with one ledger file outside: nothing written there (#653)', m.out)
  const split = ledgerGitignoreEntries(mixed, { ledgerDir: '.ds-lint', stateFile: path.join(away, 'state.json') }, path)
  expect(split.entries.join(',') === '.ds-lint/log.jsonl' && split.outside.length === 1, '[outside] one inside, one outside: only the inside one is a .gitignore line', JSON.stringify(split))
  const dotdot = ledgerGitignoreEntries(mixed, { ledgerDir: '../shared-ledger' }, path)
  expect(dotdot.entries.length === 0 && dotdot.outside.length === 2 && dotdot.outside[0] === path.join(path.dirname(mixed), 'shared-ledger', 'log.jsonl'), '[outside] a `..` ledger is outside too (named by its real path)', JSON.stringify(dotdot))
  const inside = ledgerGitignoreEntries(mixed, { ledgerDir: path.join(mixed, 'ledger') }, path)
  expect(inside.entries.join() === 'ledger/log.jsonl,ledger/state.json', '[outside] an absolute path that lands inside the project is a root-relative line', JSON.stringify(inside))
  fs.rmSync(mixed, { recursive: true, force: true }); fs.rmSync(away, { recursive: true, force: true })
}

// ── [anchored] each line matches that one file, proved with `git check-ignore` ───────
{
  const gitIn = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' })
  /** a project whose config is `config`, `dna start --yes` run in it; returns { root, ignored(rel) } */
  const withIgnore = async (config) => {
    const root = config?.ledgerDir !== undefined ? userProject(config.ledgerDir) : (noUser(), project(config)) // #685
    gitIn(root, 'init', '-q'); gitIn(root, 'config', 'maintenance.auto', 'false'); gitIn(root, 'config', 'gc.auto', '0')
    await capture(() => runStart({ root, yes: true }))
    return { root, lines: lines(gitignoreOf(root)).filter((l) => l && !l.startsWith('# ')), ignored: (rel) => gitIn(root, 'check-ignore', '-q', '--', rel).status === 0 }
  }
  {
    const a = await withIgnore({ ledgerDir: '.' })
    expect(a.lines.join(',') === '/log.jsonl,/state.json', '[anchored] ledgerDir "." writes /log.jsonl and /state.json (root-anchored)', a.lines.join(','))
    expect(a.ignored('state.json') && a.ignored('log.jsonl'), '[anchored] ...which ignore the root-level ledger files')
    expect(!a.ignored('src/store/state.json') && !a.ignored('docs/log.jsonl'), '[anchored] ...and nothing named the same deeper down (src/store/state.json stays tracked)') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
    fs.rmSync(a.root, { recursive: true, force: true })
    const again = await withIgnore({ ledgerDir: '.' })
    const second = await capture(() => runStart({ root: again.root, force: true, yes: true }))
    expect(second.out.includes('.gitignore already up to date') && !second.out.includes('.gitignore updated'), '[anchored] the up-to-date check compares against the same spelling (a second run writes nothing)', second.out)
    fs.rmSync(again.root, { recursive: true, force: true })
  }
  {
    // #685: a config's stateFile is ignored; the anchoring of a root-level file is the pure function's
    const b = ledgerGitignoreEntries('/p', { stateFile: 'dna-state.json' }, path)
    expect(b.entries.join(',') === '.dna/log.jsonl,/dna-state.json', '[anchored] a root-level stateFile is /dna-state.json, the .dna/ line is unchanged', b.entries.join(','))
  }
  for (const [name, dir, outsideCheck] of [['#', '#ledger', '#ledger2/log.jsonl'], ['!', '!ledger', 'x!ledger/log.jsonl'], ['glob', 'we?rd[x]', 'weXrdx/log.jsonl']]) {
    const c = await withIgnore({ ledgerDir: dir })
    expect(c.ignored(`${dir}/log.jsonl`) && c.ignored(`${dir}/state.json`), `[anchored] ledgerDir "${dir}" (${name}): both real ledger files are ignored`, c.lines.join(','))
    expect(!c.ignored(outsideCheck), `[anchored] ...and ${outsideCheck} is not`)
    expect(c.lines.every((l) => !l.startsWith('#') && !l.startsWith('!')), `[anchored] ...no line reads as a comment or a negation (${c.lines.join(',')})`)
    fs.rmSync(c.root, { recursive: true, force: true })
  }
  {
    const d = await withIgnore({ ledgerDir: 'led ' })
    expect(d.ignored('led /log.jsonl') && !d.ignored('led/log.jsonl'), '[anchored] a trailing space in a name is escaped, so it ignores that file and not its trimmed twin', d.lines.join(','))
    fs.rmSync(d.root, { recursive: true, force: true })
  }
  noUser()
}

// ── [dotdot-name] a directory whose name merely starts with `..` is inside the project ──
{
  const root = userProject('..ledger')
  const e = ledgerGitignoreEntries(root, { ledgerDir: '..ledger' }, path)
  expect(e.outside.length === 0 && e.entries.join() === '..ledger/log.jsonl,..ledger/state.json', '[dotdot-name] "..ledger" is proposed, not called outside the project', JSON.stringify(e))
  const r = await capture(() => runStart({ root, yes: true }))
  expect(!r.out.includes('outside the project') && gitignoreOf(root).includes('..ledger/log.jsonl'), '[dotdot-name] `dna start` writes its lines and says nothing about "outside"', r.out)
  expect(ledgerGitignoreEntries(root, { ledgerDir: '..' }, path).outside.length === 2 && ledgerGitignoreEntries(root, { ledgerDir: '../x' }, path).outside.length === 2, '[dotdot-name] control: `..` and `../x` are still outside')
  fs.rmSync(root, { recursive: true, force: true })
  noUser()
}

// ── [doctor] the identity-tracked fix names the ledger lines the config really has ───
{
  const gitIn = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' })
  const fixFor = async (config) => {
    const root = config?.ledgerDir !== undefined ? userProject(config.ledgerDir) : project(config) // #685
    gitIn(root, 'init', '-q'); gitIn(root, 'config', 'maintenance.auto', 'false'); gitIn(root, 'config', 'gc.auto', '0')
    await capture(() => runStart({ root }))
    fs.writeFileSync(path.join(root, '.gitignore'), '.dna/\n')
    const result = await runDoctor({ root })
    if (config?.ledgerDir !== undefined) noUser()
    fs.rmSync(root, { recursive: true, force: true })
    return result.checks.find((c) => c.id === 'identity-tracked')
  }
  const plain = await fixFor(null)
  expect(plain.status === 'missing' && plain.fix === 'remove the ".dna/" catch-all (.gitignore, line 1), keep only the two lines dna itself manages (.dna/log.jsonl, .dna/state.json), then git add .dna/identity.yaml', '[doctor] without a ledger setting the fix names the catch-all git names (#416 review) and the two ledger lines', plain.fix)
  const moved = await fixFor({ ledgerDir: '.ds-lint' })
  expect(moved.fix.includes('(.ds-lint/log.jsonl, .ds-lint/state.json)') && !moved.fix.includes('(.dna/log.jsonl') && moved.fix.endsWith('then git add .dna/identity.yaml'), '[doctor] with ledgerDir the fix names .ds-lint/log.jsonl and .ds-lint/state.json (the identity stays in .dna/)', moved.fix)
  const rootLevel = await fixFor({ ledgerDir: '.' })
  expect(rootLevel.fix.includes('(/log.jsonl, /state.json)'), '[doctor] the lines it names are the anchored ones `dna start` writes', rootLevel.fix)
  const away = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-354-doc-away-'))
  // #653 — the ledger outside the project is the user's (DNA_LEDGER_DIR): named, not given a line
  process.env.DNA_LEDGER_DIR = away
  let mixed
  try { mixed = await fixFor({ includePaths: ['src'] }) } finally { delete process.env.DNA_LEDGER_DIR }
  expect(mixed.fix.includes(`${path.join(away, 'state.json')}`) && mixed.fix.includes('outside the project, so no line of this .gitignore covers'), '[doctor] a ledger outside the project is named, not given a line', mixed.fix)
  fs.rmSync(away, { recursive: true, force: true })
}

// ── [default] no ledger setting: nothing changes ─────────────────────────────────────
{
  expect(ledgerGitignoreEntries('/p', {}, path).entries.join() === GITIGNORE_ENTRIES.join() && ledgerGitignoreEntries('/p', undefined, path).outside.length === 0, '[default] no ledger setting: the entries are GITIGNORE_ENTRIES')
  expect(ledgerGitignoreEntries('/p', { ledgerDir: './.dna/' }, path).entries.join() === GITIGNORE_ENTRIES.join(), '[default] `./.dna/` spelled differently is the same two lines')
  expect(withGitignoreEntries(null) === [
    '# @calibrate-ds/dna — local-only derived state (see .dna/README or the package',
    "# README's \"What to commit\" section: identity.yaml and decisions.jsonl ARE",
    '# meant to be committed; only these two are not)',
    '.dna/log.jsonl', '.dna/state.json', '',
  ].join('\n'), '[default] a new .gitignore is byte-identical to before (header and lines)')
  expect(withGitignoreEntries('node_modules/') === 'node_modules/\n\n.dna/log.jsonl\n.dna/state.json\n' && withGitignoreEntries('.dna/log.jsonl\n.dna/state.json\n') === '.dna/log.jsonl\n.dna/state.json\n', '[default] appending to / leaving an existing .gitignore is byte-identical to before')
  const root = project()
  const r = await capture(() => runStart({ root, yes: true }))
  expect(r.out.includes('.gitignore updated — .gitignore (.dna/log.jsonl, .dna/state.json ignored; identity.yaml and decisions.jsonl are meant to be committed)') && !r.out.includes('outside the project'), '[default] `dna start` output is the same line as before', r.out)
  const r2 = await capture(() => runStart({ root, force: true, yes: true }))
  expect(r2.out.includes('.gitignore already up to date — .gitignore (.dna/log.jsonl and .dna/state.json already ignored; not written)'), '[default] ...and the up-to-date line', r2.out)
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [notice] the rules-merge notice names the decisions file dna writes ──────────────
{
  const D = DEFAULT_CONFIG.rules
  const dflt = formatRulesUpgradeNotice(D, ['prefer-token-class'])
  expect(dflt.includes('a "rules-merge" line in .dna/decisions.jsonl,\n'), '[notice] with no ledger setting the line is the one it always was')
  const custom = formatRulesUpgradeNotice(D, ['prefer-token-class'], '.ds-lint/decisions.jsonl')
  expect(custom.includes('a "rules-merge" line in .ds-lint/decisions.jsonl,\n') && !custom.includes('.dna/decisions.jsonl'), '[notice] a given decisions file is the one named')
  expect(custom.replace('.ds-lint/decisions.jsonl', '.dna/decisions.jsonl') === dflt, '[notice] ...and nothing else in the notice changed')

  const run = async (config, stateRel) => {
    const { ledgerDir, ...rest } = config
    const rules = { rules: { 'color-family-allowlist': { severity: 'error', allowedFamilies: ['green'] } }, ...rest }
    const root = ledgerDir !== undefined ? userProject(ledgerDir, rules) : project(rules) // #685
    fs.mkdirSync(path.dirname(path.join(root, stateRel)), { recursive: true })
    // a project that already ran under the old replace semantics (a first run announces nothing)
    fs.writeFileSync(path.join(root, stateRel), JSON.stringify({ severities: { 'color-family-allowlist': 'error' } }))
    const r = await quiet(() => capture(() => runLint({ root, audit: true })))
    noUser()
    fs.rmSync(root, { recursive: true, force: true })
    return r
  }
  const viaDir = await run({ ledgerDir: '.ds-lint' }, '.ds-lint/state.json')
  expect(viaDir.out.includes('a "rules-merge" line in .ds-lint/decisions.jsonl,') && !viaDir.out.includes('.dna/decisions.jsonl'), '[notice] ledgerDir: the printed notice names .ds-lint/decisions.jsonl', viaDir.out)
  const viaFile = await run({ decisionsFile: 'ledgers/trust.jsonl' }, '.dna/state.json')
  expect(viaFile.out.includes('a "rules-merge" line in .dna/decisions.jsonl,') && !viaFile.out.includes('ledgers/trust.jsonl'), '[notice] a config\'s decisionsFile is ignored (#685): the notice names .dna/decisions.jsonl, which dna writes', viaFile.out)
  const plain = await run({}, '.dna/state.json')
  expect(plain.out.includes('a "rules-merge" line in .dna/decisions.jsonl,'), '[notice] without a ledger setting the printed notice is unchanged', plain.out)
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall ledger-dir-paths checks passed\n')
process.exit(failures ? 1 : 0)
