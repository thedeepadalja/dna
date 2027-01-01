#!/usr/bin/env node
/**
 * Issue #352 — a flag that takes a value takes it written `--flag value` as well as
 * `--flag=value`, and a value flag with no value is named, never dropped.
 *
 * Before: `arg(name)` read only `--name=value`, and the unknown-flag scan skipped the space
 * form's value without reading it, so `dna check --base HEAD~1 --only=lint` diffed against
 * HEAD ("nothing to check") and exited 0 where `--base=HEAD~1` exits 1 — a CI job written
 * that way always passed. Every case runs the REAL binary.
 *
 *   [space]       --base / --only / --config / --fresh / --cwd / --as / --why: the space form
 *                 is the same run as the `=` form (same output, same exit code)
 *   [positional]  a flag's value is never a command's positional (`resolve --config x 8px`,
 *                 `allow color --config x '#123456' --why y`), and a single-dash token still is
 *   [missing]     last / empty / followed by another --flag: named on stderr, exit 1, nothing
 *                 written, nothing run
 *   [help]        --help still wins wherever it appears
 *   [headline]    `dna start --force` over an existing identity says "re-extracted"
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { oldEngine } from './fixtures/old-engine.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')

let failures = 0
const expect = (cond, msg, detail) => {
  if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(String(typeof detail === 'function' ? detail() : detail).split('\n').map((l) => `      ${l}`).join('\n')) }
  else console.log(`  ✓ ${msg}`)
}
console.log('\ncli-flag-values (issue #352) — `--flag value` = `--flag=value`; a missing value is named')

const dna = (cwd, args, { input } = {}) => {
  const r = spawnSync(process.execPath, [BIN, ...oldEngine(args)], { cwd, encoding: 'utf8', input })
  return { code: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}\n--stderr--\n${r.stderr}` }
}
const git = (cwd, ...args) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' })
const same = (a, b) => a.code === b.code && a.out === b.out && a.err === b.err

/** A git repo with one clean commit and a second one that adds an off-grid padding. */
function repo() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-352-'))
  git(tmp, 'init', '-q'); git(tmp, 'config', 'maintenance.auto', 'false'); git(tmp, 'config', 'gc.auto', '0')
  fs.mkdirSync(path.join(tmp, 'src'))
  fs.writeFileSync(path.join(tmp, 'src/a.css'), '.a{padding:8px}\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  fs.mkdirSync(path.join(tmp, 'src/components')) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  fs.writeFileSync(path.join(tmp, 'src/components/Card.tsx'), 'export const Card = () => <div className="p-4">x</div>\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  dna(tmp, ['start', '--yes'])
  git(tmp, 'add', '-A'); git(tmp, 'commit', '-qm', 'base')
  fs.writeFileSync(path.join(tmp, 'src/b.css'), '.b{padding:13px}\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  git(tmp, 'add', '-A'); git(tmp, 'commit', '-qm', 'bad')
  return tmp
}
const snapshot = (dir) => {
  const out = []
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) { if (e.name === '.git') continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(`${path.relative(dir, p)}:${fs.readFileSync(p, 'utf8')}`) } }
  walk(dir)
  return out.join('\n')
}

const R = repo()
dna(R, ['check', '--base=HEAD~1', '--only=lint']) // a first run writes the ledgers and prints first-run lines; compare warm runs

// ── [space] check --base / --only ────────────────────────────────────────────────────
{
  const eq = dna(R, ['check', '--base=HEAD~1', '--only=lint'])
  expect(eq.code === 1 && /off-grid-spacing/.test(eq.out), '[space] control: `--base=HEAD~1 --only=lint` finds the off-grid padding and exits 1', eq.all)
  for (const args of [['--base', 'HEAD~1', '--only=lint'], ['--base=HEAD~1', '--only', 'lint'], ['--only', 'lint', '--base', 'HEAD~1']]) {
    const r = dna(R, ['check', ...args])
    expect(same(r, eq), `[space] \`dna check ${args.join(' ')}\` is the same run as the = form (exit ${r.code})`, r.all)
  }
  const noBase = dna(R, ['check', '--only=lint'])
  expect(noBase.code === 0 && /nothing to check/.test(noBase.out), '[space] control: with no --base the default (HEAD) has nothing to check')
  // --only decides which steps run: `cn` alone does not see the lint finding, so it exits 0
  // (the space form used to be dropped, so every step ran and the run exited 1)
  const cnEq = dna(R, ['check', '--base=HEAD~1', '--only=cn'])
  const cnSp = dna(R, ['check', '--base=HEAD~1', '--only', 'cn'])
  expect(cnEq.code === 2 && !/off-grid-spacing/.test(cnEq.out) && same(cnSp, cnEq), '[space] `--only cn` runs the cn step alone, as `--only=cn` does', cnSp.all)
}
// ── [space] check --config / similar --base / --config ───────────────────────────────
{
  const eq = dna(R, ['check', '--config=nope.json'])
  const sp = dna(R, ['check', '--config', 'nope.json'])
  expect(eq.code === 1 && /config file not found: nope\.json/.test(eq.err) && same(sp, eq), '[space] `check --config nope.json` fails loudly like `--config=nope.json` (named path, exit 1)', sp.all)
  fs.writeFileSync(path.join(R, 'other.config.json'), JSON.stringify({ engine: 'old', includePaths: ['src'], tokenSources: ['src/**/*.css'] })) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  const ok = dna(R, ['check', '--audit', '--config', 'other.config.json'])
  const okEq = dna(R, ['check', '--audit', '--config=other.config.json'])
  expect(same(ok, okEq) && !/config file not found/.test(ok.all), '[space] a real config path is read the same either way', ok.all)
  for (const args of [['--base', 'no-such-ref'], ['--base=no-such-ref']]) {
    const r = dna(R, ['similar', ...args])
    expect(r.code === 1 && /no-such-ref/.test(r.all), `[space] \`dna similar ${args.join(' ')}\` names the unresolvable ref and exits 1`, r.all)
  }
  const s1 = dna(R, ['similar', '--base', 'HEAD~1']), s2 = dna(R, ['similar', '--base=HEAD~1'])
  expect(same(s1, s2), '[space] `similar --base HEAD~1` is `--base=HEAD~1`', s1.all)
}
// ── [space] figma diff --fresh ───────────────────────────────────────────────────────
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-352-figma-'))
  fs.writeFileSync(path.join(tmp, 'manifest.config.json'), JSON.stringify({ cacheDir: '.dna/figma', screens: { home: { figma: 'x', page: 'pages/home.tsx' } } }))
  fs.mkdirSync(path.join(tmp, '.dna/figma'), { recursive: true }); fs.mkdirSync(path.join(tmp, 'fresh'))
  fs.writeFileSync(path.join(tmp, '.dna/figma/home.figma.json'), JSON.stringify([{ name: 'Sec-a', y: 0 }]))
  fs.writeFileSync(path.join(tmp, 'fresh/home.figma.json'), JSON.stringify([{ name: 'Sec-a', y: 0 }, { name: 'Sec-b', y: 10 }]))
  const eq = dna(tmp, ['figma', 'diff', '--fresh=fresh'])
  const sp = dna(tmp, ['figma', 'diff', '--fresh', 'fresh'])
  const spScreen = dna(tmp, ['figma', 'diff', '--fresh', 'fresh', 'home'])
  expect(/added\s+'b'/.test(eq.out) && same(sp, eq), '[space] `figma diff --fresh fresh` is `--fresh=fresh` (the added section is reported)', sp.all)
  expect(same(spScreen, dna(tmp, ['figma', 'diff', '--fresh=fresh', 'home'])), '[space] ...and a screen positional after the flag value is still the screen', spScreen.all)
  const missing = dna(tmp, ['figma', 'diff', '--fresh'])
  expect(missing.code === 1 && /dna figma: --fresh needs a value/.test(missing.err), '[missing] `figma diff --fresh` (last) is named', missing.all)
  fs.rmSync(tmp, { recursive: true, force: true })
}
// ── [space] mcp --cwd ────────────────────────────────────────────────────────────────
{
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-352-mcp-'))
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'c', version: '0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'dna_check', arguments: { audit: true, only: ['lint'] } } },
  ].map((m) => JSON.stringify(m)).join('\n') + '\n'
  const run = (args) => {
    const r = spawnSync(process.execPath, [BIN, 'mcp', '--engine=old', ...args], { cwd: elsewhere, input: requests, encoding: 'utf8', timeout: 30000 })
    const reply = r.stdout.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).find((m) => m?.id === 2)
    return { status: r.status, text: JSON.stringify(reply?.result?.content ?? null) }
  }
  const eq = run([`--cwd=${R}`]), sp = run(['--cwd', R]), none = run([])
  expect(eq.text.includes('off-grid-spacing') && sp.text === eq.text, '[space] `dna mcp --cwd <dir>` serves that project, as `--cwd=<dir>` does', sp.text.slice(0, 300))
  expect(none.text !== eq.text, '[space] control: without --cwd the server serves the process directory instead')
  const missing = dna(elsewhere, ['mcp', '--cwd'])
  expect(missing.code === 1 && /dna mcp: --cwd needs a value/.test(missing.err), '[missing] `dna mcp --cwd` (last) is named and does not start a server', missing.all)
  fs.rmSync(elsewhere, { recursive: true, force: true })
}
// ── [space] allow --as / --why ───────────────────────────────────────────────────────
{
  const a = repo(), b = repo()
  const r1 = dna(a, ['allow', '--everywhere', 'spacing', '13', '--as', 'gutter', '--why', 'card gutter'])
  const r2 = dna(b, ['allow', '--everywhere', 'spacing', '13', '--as=gutter', '--why=card gutter'])
  expect(r1.code === 0 && r2.code === 0 && r1.out === r2.out && /gutter/.test(fs.readFileSync(path.join(a, '.dna/identity.yaml'), 'utf8')), '[space] `allow --as x --why y` equals `--as=x --why=y`', r1.all)
  fs.rmSync(a, { recursive: true, force: true }); fs.rmSync(b, { recursive: true, force: true })
}

// ── [positional] a flag's value is never a command's positional ──────────────────────
{
  const tmp = repo()
  fs.copyFileSync(path.join(tmp, 'ds-lint.config.json'), path.join(tmp, 'cfg.json'))
  dna(tmp, ['allow', '--everywhere', 'color', '#2f6f4f', '--as', 'brand', '--why', 'the brand green'])
  const plain = dna(tmp, ['resolve', '#2f6f4f'])
  expect(plain.code === 0 && /brand/.test(plain.out), '[positional] control: `resolve #2f6f4f` finds the token', plain.all)
  for (const args of [['--config', 'cfg.json', '#2f6f4f'], ['#2f6f4f', '--config', 'cfg.json'], ['--config=cfg.json', '#2f6f4f']]) {
    const r = dna(tmp, ['resolve', ...args])
    expect(r.code === 0 && r.out === plain.out, `[positional] \`dna resolve ${args.join(' ')}\` resolves #2f6f4f, not cfg.json`, r.all)
  }
  const neg = dna(tmp, ['resolve', '-4px'])
  expect(/-4px/.test(neg.out) && neg.code === 0, '[positional] a single-dash value (`resolve -4px`) is still the value', neg.all)
  // allow: axis and value positionals around --config / --why / --as
  const before = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  const al = dna(tmp, ['allow', '--everywhere', 'color', '--config', 'cfg.json', '#123456', '--as', 'navy', '--why', 'x'])
  const after = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(al.code === 0 && after !== before && /123456/i.test(after), '[positional] `allow color --config cfg.json #123456 --why x` adopts #123456', al.all)
  const al2 = dna(tmp, ['allow', '--everywhere', '--why', 'second', 'color', '--as', 'accent', '#654321', '--config=cfg.json'])
  expect(al2.code === 0 && /654321/i.test(fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')), '[positional] flags before, between and after the two positionals do not disturb them', al2.all)
  const dash = dna(tmp, ['allow', '--everywhere', 'color', '#abcdef', '--as', 'pale', '--why', '-not a flag'])
  expect(dash.code === 0 && /abcdef/i.test(fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')), '[positional] a reason that starts with a single dash is the reason', dash.all)
  // gen-manifest [screen]: a --config value is not the screen
  const gm = dna(tmp, ['gen-manifest', '--config', 'cfg.json', 'home'])
  const gm0 = dna(tmp, ['gen-manifest', 'home'])
  expect(gm.code === gm0.code && gm.out === gm0.out && gm.err === gm0.err, '[positional] `gen-manifest --config cfg.json home` takes `home` as the screen, as `gen-manifest home` does', gm.all)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── [missing] named, exit 1, nothing run, nothing written ────────────────────────────
for (const [args, flag, why] of [
  [['check', '--base'], '--base', 'last argument'],
  [['check', '--base='], '--base', 'empty value'],
  [['check', '--base', '--only=lint'], '--base', 'followed by --only'],
  [['check', '--base', ''], '--base', 'empty argument'],
  [['check', '--only'], '--only', 'last argument'],
  [['check', '--only='], '--only', 'empty value'],
  [['check', '--audit', '--config'], '--config', 'last argument'],
  [['check', '--config', '--audit'], '--config', 'followed by --audit'],
  [['similar', '--base'], '--base', 'last argument'],
  [['doctor', '--config'], '--config', 'last argument'],
  [['allow', 'spacing', '13', '--why'], '--why', 'last argument'],
  [['allow', 'spacing', '13', '--why', '--as', 'x'], '--why', 'followed by --as'],
  [['allow', 'spacing', '13', '--as', '--why', 'y'], '--as', 'followed by --why'],
]) {
  const tmp = repo()
  const before = snapshot(tmp)
  const r = dna(tmp, args)
  const name = args.join(' ')
  expect(r.code === 1 && r.out === '' && r.err.includes(`dna ${args[0]}: ${flag} needs a value`) && r.err.includes(why), `[missing] \`dna ${name}\` is named (${why}) and exits 1 with nothing run`, r.all)
  expect(snapshot(tmp) === before, `[missing] \`dna ${name}\` writes nothing`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // `--config=` / `--config ''` is the one empty value that is passed on: its own named failure (#261)
  const e1 = dna(R, ['check', '--config='])
  const e2 = dna(R, ['check', '--config', ''])
  expect(e1.code === 1 && /config file not found: \(empty path\)/.test(e1.err) && same(e1, e2), '[missing] an empty --config keeps its own named failure ("(empty path)", exit 1)', e1.all)
  // a flag a command does not take is still just an unknown flag
  // (#374 made `--cwd` a value flag of `check`; `--fresh` is `figma diff`'s alone)
  const u = dna(R, ['check', '--audit', '--fresh', 'x'])
  expect(/unknown flag --fresh/.test(u.err), '[missing] `--fresh` stays an unknown flag for `dna check` (not a value flag there)', u.all)
}

// ── [repeat] a flag given twice: the first value wins, except in `allow` (the last) ────
{
  const first = dna(R, ['check', '--base=HEAD~1', '--only=lint'])
  const twice = dna(R, ['check', '--base=HEAD~1', '--base=HEAD', '--only=lint'])
  const spaceTwice = dna(R, ['check', '--base', 'HEAD~1', '--base', 'HEAD', '--only=lint'])
  expect(first.code === 1 && same(twice, first) && same(spaceTwice, first), '[repeat] `check --base=HEAD~1 --base=HEAD` diffs against HEAD~1, in both spellings', twice.all)
  const tmp = repo()
  const al = dna(tmp, ['allow', '--everywhere', 'spacing', '13', '--why', 'first reason', '--why', 'second reason'])
  const ledger = fs.readFileSync(path.join(tmp, '.dna/decisions.jsonl'), 'utf8')
  expect(al.code === 0 && ledger.includes('second reason') && !ledger.includes('first reason'), '[repeat] `allow … --why a --why b` records b (allow keeps the last)', al.all + ledger)
  fs.rmSync(tmp, { recursive: true, force: true })
}
// ── [equals] a value that contains `=` is kept whole ─────────────────────────────────
{
  fs.mkdirSync(path.join(R, 'odd=dir'), { recursive: true })
  fs.copyFileSync(path.join(R, 'ds-lint.config.json'), path.join(R, 'odd=dir/c.json'))
  const ok = dna(R, ['check', '--audit', '--only=lint', '--config=odd=dir/c.json'])
  expect(!/config file not found/.test(ok.all) && /off-grid-spacing/.test(ok.out) && same(ok, dna(R, ['check', '--audit', '--only=lint', '--config=ds-lint.config.json'])), '[equals] `--config=odd=dir/c.json` reads that file (the value is not cut at the second =)', ok.all)
  const gone = dna(R, ['check', '--config=odd=dir/missing.json'])
  expect(gone.code === 1 && gone.err.includes('config file not found: odd=dir/missing.json'), '[equals] ...and a missing one is named by its whole path', gone.all)
  const spaced = dna(R, ['check', '--audit', '--only=lint', '--config', 'odd=dir/c.json'])
  expect(same(spaced, ok), '[equals] the space form with the same value is the same run', spaced.all)
}
// ── [hook] `hook --force install`: the subcommand is found wherever the flag sits ─────
{
  const a = repo(), b = repo()
  const r1 = dna(a, ['hook', '--force', 'install'])
  const r2 = dna(b, ['hook', 'install', '--force'])
  const hookA = path.join(a, '.git/hooks/pre-commit'), hookB = path.join(b, '.git/hooks/pre-commit')
  expect(r1.code === 0 && fs.existsSync(hookA) && fs.existsSync(hookB) && fs.readFileSync(hookA, 'utf8') === fs.readFileSync(hookB, 'utf8') && r1.out.replaceAll(a, '<D>') === r2.out.replaceAll(b, '<D>'), '[hook] `hook --force install` installs, the same as `hook install --force`', r1.all)
  const none = dna(a, ['hook', '--force'])
  expect(none.code === 1 && /usage: dna hook install/.test(none.err), '[hook] `hook --force` alone is still the usage error')
  fs.rmSync(a, { recursive: true, force: true }); fs.rmSync(b, { recursive: true, force: true })
}
// ── [only] a name that is not a step is named, nothing runs ──────────────────────────
for (const [args, named] of [
  [['check', '--only=bogus'], '"bogus"'],
  [['check', '--only', 'lnt'], '"lnt"'],
  [['check', '--only=,'], '(empty)'],
  [['check', '--only=lint,,cn'], '(empty)'],
  [['check', '--only=lint=x'], '"lint=x"'],
  [['check', '--only=lnt,cnn,lint'], '"lnt", "cnn"'],
]) {
  const tmp = repo()
  const before = snapshot(tmp)
  const r = dna(tmp, args)
  expect(r.code === 1 && r.out === '' && r.err.includes(`dna check: --only names`) && r.err.includes(named) && r.err.includes('The steps are lint, cn, render, manifest') && r.err.includes('nothing was run'), `[only] \`dna ${args.join(' ')}\` names ${named}, lists the valid steps, exits 1`, r.all)
  expect(snapshot(tmp) === before, `[only] \`dna ${args.join(' ')}\` runs and writes nothing`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  const ok = dna(R, ['check', '--base=HEAD~1', '--only=lint,cn'])
  expect(ok.code === 1 && /off-grid-spacing/.test(ok.out) && ok.err === '', '[only] control: the real steps, comma-separated, still run (`--only=lint,cn`)', ok.all)
  const dupe = dna(R, ['check', '--base=HEAD~1', '--only=lint,lint'])
  expect(dupe.code === 1 && dupe.err === '', '[only] control: naming a step twice is not an error')
  const help = dna(R, ['check', '--only=bogus', '--help'])
  expect(help.code === 0 && /dna check/.test(help.out), '[only] --help still wins over a bad --only')
}
// the MCP `dna_check` input is checked the same way (the schema enum is the client-facing half;
// a call that does not go through it gets the same named answer, and nothing runs)
{
  const { checkToolGroup } = await import('../mcp/tools/check-tools.mjs')
  const tools = {}
  checkToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root: R }))
  const answer = async (only) => JSON.parse((await tools.dna_check({ audit: true, cwd: R, only })).content[0].text)
  for (const [only, named] of [[['lnt'], '"lnt"'], [[''], '(empty)'], [['lint', 'bogus', 'cnn'], '"bogus", "cnn"']]) {
    const p = await answer(only)
    expect(p.status === 'error' && p.message.startsWith(`only names`) && p.message.includes(named) && p.message.includes('The steps are lint, cn, render, manifest') && p.message.includes('nothing was run') && p.findings.length === 0 && p.steps.lint.status === 'not-run', `[only] MCP dna_check only=${JSON.stringify(only)} is status "error" naming ${named}, every step not-run`, JSON.stringify(p).slice(0, 300))
  }
  const good = await answer(['lint'])
  expect(good.status !== 'error', '[only] MCP control: only=["lint"] runs')
}

// ── [help] --help still wins ─────────────────────────────────────────────────────────
for (const args of [['check', '--base', '--help'], ['check', '--help', '--base'], ['allow', 'spacing', '13', '--why', '--help'], ['check', '--only', '-h']]) {
  const before = snapshot(R)
  const r = dna(R, args)
  expect(r.code === 0 && /^ {2}dna (check|allow)/m.test(r.out) && r.err === '' && snapshot(R) === before, `[help] \`dna ${args.join(' ')}\` prints usage, exit 0, runs nothing`, r.all)
}

// ── [headline] dna start --force over an existing identity ───────────────────────────
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-352-start-'))
  fs.mkdirSync(path.join(tmp, 'src'))
  fs.writeFileSync(path.join(tmp, 'src/a.css'), '.a{padding:8px}\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  const first = dna(tmp, ['start'])
  expect(/^✓ identity created — \.dna\/identity\.yaml$/m.test(first.out), '[headline] a first `dna start` still says "identity created"', first.out.split('\n')[0])
  const again = dna(tmp, ['start', '--force'])
  expect(/^✓ identity re-extracted — \.dna\/identity\.yaml$/m.test(again.out) && !/identity created/.test(again.out), '[headline] `dna start --force` over it says "identity re-extracted", never "created"', again.out.split('\n').slice(0, 3).join('\n'))
  expect(/identity unchanged/.test(again.out), '[headline] ...and the line that follows still says what changed (here: nothing)')
  fs.unlinkSync(path.join(tmp, '.dna/identity.yaml'))
  const gone = dna(tmp, ['start', '--force'])
  expect(/^✓ identity created —/m.test(gone.out), '[headline] `--force` with no identity on disk is a creation and says so', gone.out.split('\n')[0])
  fs.writeFileSync(path.join(tmp, 'src/bad.css'), '.b{color:#12') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  const warned = dna(tmp, ['start', '--force'])
  expect(/^⚠ identity re-extracted —/m.test(warned.out) && !/^✓ identity/m.test(warned.out), '[headline] a file skipped (a parse error) keeps the ⚠: "⚠ identity re-extracted"', warned.out.split('\n')[0])
  fs.rmSync(tmp, { recursive: true, force: true })
}

fs.rmSync(R, { recursive: true, force: true })
console.log(failures ? `\n${failures} failure(s)\n` : '\nall cli-flag-values checks passed\n')
process.exit(failures ? 1 : 0)
