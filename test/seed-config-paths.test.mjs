#!/usr/bin/env node
/**
 * Issue #399 — a configured `provenanceSeed` that is a directory, missing or unreadable, and a
 * `ds-lint.config.json` directory blamed on `--config`.
 *
 * Before: `loadSeed` passed a directory (`existsSync`) and `readFileSync` died with an EISDIR
 * stack in `dna start --force` and `dna allow`; a seed path that did not exist dropped every
 * seed rule without a word; and a directory at the DEFAULT config path was described as
 * "named by --config" although no `--config` was given.
 *
 *   A. the seed is a directory: `✗ provenanceSeed "<path>" is a directory, not a JSONL file —
 *      nothing was written`, exit 1, no stack, the project byte for byte unchanged, in `dna
 *      start --force` and in `dna allow` on every axis (family included); `dna doctor` names
 *      it on a line of its own; the MCP `dna_start_preview` returns the error instead of
 *      throwing. Another non-file (a named pipe) is named the same way.
 *   B. the seed is unreadable (EACCES; skipped as root): named the same way, nothing written.
 *   C. the seed does not exist: a ⚠ naming it in `dna start --force` (the run goes on: exit 0,
 *      identity written, no seed rules applied, no file created) and on a line of its own in
 *      `dna doctor`; `dna allow` goes on and says it created the file.
 *   D. no `provenanceSeed` key, or a seed file that reads: no new line anywhere.
 *   E. `ds-lint.config.json` is a directory and no `--config` was given: every command says it
 *      is a directory at `ds-lint.config.json`, with no mention of `--config`; with
 *      `--config=<dir>` the wording is unchanged.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runStart, runDoctor, loadSeed, loadConfig, ConfigNotFoundError } from '../core/index.mjs'
import { SeedUnreadableError } from '../core/seed.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'
import { doctorToolGroup } from '../mcp/tools/doctor-tools.mjs'
import { similarToolGroup } from '../mcp/tools/similar-tools.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nseed-config-paths (issue #399) — a seed that is a directory, missing or unreadable; a config directory at the default path')

const scratch = []
const TOKENS = ':root { --ink: #111111; }\n.a { font-size: 16px; padding: 8px; color: #123456; }\n'
const SEED_TEXT = '{"rule":"palette.ink","from":"design","at":"2026-01-01","reason":"brand book"}\n'
const noStack = (text) => !/^\s+at .*(\.mjs|node:)/m.test(text) && !/(EISDIR|EACCES: permission denied, )/.test(text) && !/^(Error|TypeError): /m.test(text)
const silently = async (fn) => { const log = console.log, err = console.error; console.log = () => {}; console.error = () => {}; try { return await fn() } finally { console.log = log; console.error = err } }

/** A project with an identity already written (without a seed); `seed` is then put in its config. */
async function project(name, seed) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-seedpaths-${name}-`)))
  scratch.push(root)
  fs.mkdirSync(path.join(root, 'styles'))
  fs.writeFileSync(path.join(root, 'styles', 'tokens.css'), TOKENS)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/tokens.css'] }))
  await silently(() => runStart({ root }))
  if (seed !== undefined) setSeed(root, seed)
  return root
}
const setSeed = (root, seed) => fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/tokens.css'], ...(seed === null ? {} : { provenanceSeed: seed }) }))
const dna = (root, args) => {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', timeout: 120000 })
  return { code: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}${r.stderr}` }
}
/** Every file under `root` with its bytes (a directory as `<dir>`), to show nothing was written. */
function snap(root) {
  const out = {}
  const walk = (d) => {
    for (const n of fs.readdirSync(d).sort()) {
      const p = path.join(d, n)
      const st = fs.lstatSync(p)
      if (st.isDirectory()) { out[path.relative(root, p)] = '<dir>'; walk(p) } else if (st.isFile()) {
        try { out[path.relative(root, p)] = fs.readFileSync(p, 'utf8') } catch { out[path.relative(root, p)] = '<unreadable>' } // (the unreadable seed itself)
      } else out[path.relative(root, p)] = '<special>'
    }
  }
  walk(root)
  return JSON.stringify(out)
}
const checkLine = (checks, id) => checks.find((c) => c.id === id)
const doctor = async (root, configPath) => (await runDoctor({ root, configPath })).checks
const fakeServer = () => { const tools = {}; return { tools, tool: (name, _d, _s, handler) => { tools[name] = handler } } }
const AXES = [['type', '13', null], ['radius', '13', 'r13'], ['color', '#123456', 'brandx'], ['font', 'Foo Sans', null], ['spacing', '13', null], ['family', 'teal', null]]
const allowArgs = ([axis, value, as]) => ['allow', '--everywhere', axis, value, ...(as ? ['--as', as] : []), '--why', 'deliberate']
const canChmod = process.platform !== 'win32' && process.getuid?.() !== 0
if (!canChmod) console.log('  • NOT EXERCISED here: [B] the unreadable seed file (running as root, or on win32)')

// ── A. the seed is a directory ──
{
  const root = await project('dir', 'docs/seed')
  fs.mkdirSync(path.join(root, 'docs', 'seed'), { recursive: true })
  const NAMED = '✗ provenanceSeed "docs/seed" is a directory, not a JSONL file — nothing was written'
  const before = snap(root)
  const start = dna(root, ['start', '--force'])
  expect(start.code === 1 && start.err.trim() === NAMED && start.out.trim() === '', '[A start --force] one named line on stderr, exit 1, nothing on stdout', () => JSON.stringify(start))
  expect(noStack(start.all), '[A start --force] no stack trace')
  expect(snap(root) === before, '[A start --force] nothing written: the project is byte for byte what it was')
  for (const axisCase of AXES) {
    const r = dna(root, allowArgs(axisCase))
    expect(r.code === 1 && r.all.trim() === NAMED && noStack(r.all), `[A allow ${axisCase[0]}] the same line, exit 1, no stack`, () => r.all)
  }
  expect(snap(root) === before, '[A allow] no axis wrote anything: no identity change, no ledger, no seed line')

  const seedCheck = checkLine(await doctor(root), 'provenance-seed')
  expect(seedCheck?.status === 'missing' && seedCheck.detail.startsWith('provenanceSeed "docs/seed" is a directory, not a JSONL file') && /JSONL file/.test(seedCheck.fix), '[A doctor] a line of its own names the directory', () => JSON.stringify(seedCheck))
  expect(seedCheck?.provenanceSeed?.problem === 'not-a-file' && seedCheck.provenanceSeed.path === 'docs/seed', '[A doctor] --json / dna_doctor carry { path, problem }')
  const text = dna(root, ['doctor']).out
  expect(/^ {2}✗ provenance-seed: provenanceSeed "docs\/seed" is a directory, not a JSONL file/m.test(text), '[A doctor] and the CLI prints it as a ✗ line', () => text)
  expect(!/^ {2}. rules: .*seed/m.test(text), '[A doctor] ...not folded into the rules line')

  const server = fakeServer()
  startToolGroup.register(server, async () => ({ root }))
  let payload
  try { payload = JSON.parse((await silently(() => server.tools.dna_start_preview({ cwd: root, force: true }))).content[0].text) } catch (e) { payload = { threw: String(e) } }
  expect(payload.status === 'error' && payload.message === NAMED.slice(2), '[A mcp] dna_start_preview returns the error instead of throwing', () => JSON.stringify(payload))

  let thrown
  try { loadSeed(root, 'docs/seed') } catch (e) { thrown = e }
  expect(thrown instanceof SeedUnreadableError && thrown.kind === 'not-a-file' && thrown.seedPath === 'docs/seed', '[A lib] loadSeed throws SeedUnreadableError (not-a-file), with the path as configured')

  // a seed path whose parent is a file is a path with nothing at it, not an error
  fs.writeFileSync(path.join(root, 'notadir'), 'x')
  let blocked
  try { loadSeed(root, 'notadir/seed.jsonl') } catch (e) { blocked = e }
  expect(blocked instanceof SeedUnreadableError && blocked.kind === 'blocked' && blocked.message === 'provenanceSeed "notadir/seed.jsonl" cannot be used: "notadir" is a file, not a directory', '[A lib] a path under a plain file is named (ENOTDIR), not "missing"', () => String(blocked))
}

// ── A2. another non-file: a named pipe ──
if (process.platform !== 'win32') {
  const root = await project('pipe', 'seed.fifo')
  const made = spawnSync('mkfifo', [path.join(root, 'seed.fifo')])
  if (made.status === 0) {
    const r = dna(root, ['start', '--force'])
    expect(r.code === 1 && r.err.trim() === '✗ provenanceSeed "seed.fifo" is a named pipe, not a JSONL file — nothing was written' && noStack(r.all), '[A2 start --force] a named pipe is named, not read (no hang, no stack)', () => r.all)
  } else console.log('  • NOT EXERCISED here: [A2] mkfifo is unavailable')
}

// ── B. the seed cannot be read ──
if (canChmod) {
  const root = await project('eacces', 'seed.jsonl')
  fs.writeFileSync(path.join(root, 'seed.jsonl'), SEED_TEXT)
  fs.chmodSync(path.join(root, 'seed.jsonl'), 0)
  try {
    const NAMED = '✗ provenanceSeed "seed.jsonl" cannot be read (EACCES: permission denied) — nothing was written'
    const before = snap(root)
    const start = dna(root, ['start', '--force'])
    expect(start.code === 1 && start.err.trim() === NAMED && noStack(start.all), '[B start --force] named, exit 1, no stack', () => start.all)
    const allow = dna(root, allowArgs(['color', '#123456', 'brandx']))
    expect(allow.code === 1 && allow.all.trim() === NAMED && noStack(allow.all), '[B allow] the same line, exit 1, no stack', () => allow.all)
    expect(snap(root) === before, '[B] nothing was written')
    const seedCheck = checkLine(await doctor(root), 'provenance-seed')
    expect(seedCheck?.status === 'missing' && seedCheck.detail.startsWith('provenanceSeed "seed.jsonl" cannot be read (EACCES: permission denied)'), '[B doctor] a line of its own names it', () => JSON.stringify(seedCheck))
    expect(seedCheck?.fix.startsWith('make "seed.jsonl" and the folders above it readable by the user running dna (EACCES: permission denied)'), '[B doctor] the fix quotes the path and names the folders above it, not only the file', () => seedCheck?.fix)
  } finally { fs.chmodSync(path.join(root, 'seed.jsonl'), 0o644) }
}

// ── F. the key holds something that is no path (round 1 of the review: doctor threw) ──
{
  const root = await project('nopath')
  for (const [value, got] of [[123, 'a number'], [true, 'a boolean'], [{ a: 1 }, 'an object'], [['seed.jsonl'], 'a list']]) {
    const label = JSON.stringify(value)
    setSeed(root, value)
    const NAMED = `✗ provenanceSeed is not a path (got ${got})`
    const before = snap(root)
    const start = dna(root, ['start', '--force'])
    expect(start.code === 1 && start.err.trim() === `${NAMED} — nothing was written` && noStack(start.all), `[F ${label}] start --force: named, exit 1, no stack`, () => start.all)
    const allow = dna(root, allowArgs(['color', '#123456', 'brandx']))
    expect(allow.code === 1 && allow.all.trim() === `${NAMED} — nothing was written` && noStack(allow.all), `[F ${label}] allow: the same line, exit 1, no stack`, () => allow.all)
    expect(snap(root) === before, `[F ${label}] nothing was written`)
    const doc = dna(root, ['doctor'])
    expect(doc.code === 0 && noStack(doc.all) && new RegExp(`^ {2}✗ provenance-seed: provenanceSeed is not a path \\(got ${got}\\)`, 'm').test(doc.out), `[F ${label}] doctor (exit 0): a ✗ line of its own, no stack`, () => doc.all)
    const json = JSON.parse(dna(root, ['doctor', '--json']).out).checks.find((c) => c.id === 'provenance-seed')
    expect(json?.status === 'missing' && json.provenanceSeed?.problem === 'not-a-path' && json.provenanceSeed.path === JSON.stringify(value), `[F ${label}] doctor --json carries it`, () => JSON.stringify(json))
    // #425 — the fix, word for word (a mutation of it survived)
    expect(json?.fix === 'set "provenanceSeed" in your ds-lint config to the path of a JSONL file, written as a string (one {"rule", "from", "at", "reason"} object per line), or remove the key', `[F ${label}] doctor's fix, word for word`, () => json?.fix)
    expect(new RegExp('^ {6}fix: set "provenanceSeed" in your ds-lint config to the path of a JSONL file, written as a string \\(one \\{"rule", "from", "at", "reason"\\} object per line\\), or remove the key$', 'm').test(doc.out), `[F ${label}] and the text prints it under the line`, () => doc.out)
    const tools = fakeServer()
    doctorToolGroup.register(tools, async () => ({ root }))
    let mcp
    try { mcp = JSON.parse((await tools.tools.dna_doctor({ cwd: root })).content[0].text).checks.find((c) => c.id === 'provenance-seed') } catch (e) { mcp = { threw: String(e) } }
    expect(mcp?.status === 'missing' && mcp.detail.startsWith(`provenanceSeed is not a path (got ${got})`), `[F ${label}] dna_doctor returns it instead of rejecting`, () => JSON.stringify(mcp))
    const server = fakeServer()
    startToolGroup.register(server, async () => ({ root }))
    let payload
    try { payload = JSON.parse((await silently(() => server.tools.dna_start_preview({ cwd: root, force: true }))).content[0].text) } catch (e) { payload = { threw: String(e) } }
    expect(payload.status === 'error' && payload.message === `${NAMED.slice(2)} — nothing was written`, `[F ${label}] dna_start_preview returns the error`, () => JSON.stringify(payload))
  }
  setSeed(root, '')
  expect(dna(root, ['start', '--force']).code === 0 && !(await doctor(root)).some((c) => c.id === 'provenance-seed'), '[F ""] an empty string is still "no seed", as before')
}

// ── G. the seed path runs through a file (ENOTDIR) ──
{
  const SEED = 'styles/tokens.css/seed.jsonl'
  const root = await project('blocked', SEED)
  const NAMED = '✗ provenanceSeed "styles/tokens.css/seed.jsonl" cannot be used: "styles/tokens.css" is a file, not a directory'
  const before = snap(root)
  const start = dna(root, ['start', '--force'])
  expect(start.code === 1 && start.err.trim() === `${NAMED} — nothing was written` && noStack(start.all) && !/create the file/.test(start.all), '[G start --force] ✗ naming the file in the way, not "create the file"', () => start.all)
  for (const axisCase of AXES) {
    const r = dna(root, allowArgs(axisCase))
    expect(r.code === 1 && r.all.trim() === `${NAMED} — nothing was written` && noStack(r.all) && !/EEXIST|ENOTDIR/.test(r.all), `[G allow ${axisCase[0]}] the same line, exit 1`, () => r.all)
  }
  expect(snap(root) === before, '[G allow] wrote nothing: no identity change, no ledger line, no seed')
  const seedCheck = checkLine(await doctor(root), 'provenance-seed')
  expect(seedCheck?.status === 'missing' && seedCheck.detail.startsWith('provenanceSeed "styles/tokens.css/seed.jsonl" cannot be used: "styles/tokens.css" is a file, not a directory') && seedCheck.provenanceSeed?.problem === 'blocked', '[G doctor] a ✗ line of its own', () => JSON.stringify(seedCheck))
  // #425 — the fix, word for word (a mutation of it survived)
  expect(seedCheck?.fix === 'set "provenanceSeed" in your ds-lint config to a path whose folders exist, or remove the key ("styles/tokens.css" is a file, not a directory)', '[G doctor] the fix, word for word', () => seedCheck?.fix)
  expect(dna(root, ['doctor']).out.split('\n').includes('      fix: set "provenanceSeed" in your ds-lint config to a path whose folders exist, or remove the key ("styles/tokens.css" is a file, not a directory)'), '[G doctor] and the text prints it under the line')
  expect(loadSeed(root, 'styles/nope/seed.jsonl').missing === 'styles/nope/seed.jsonl', '[G lib] a missing FOLDER on the way is still a missing file (ENOENT)')
}

// ── C. the seed does not exist ──
{
  const root = await project('missing', 'docs/nope.jsonl')
  const WARN = '  ⚠ provenanceSeed "docs/nope.jsonl" does not exist — no seed rules were applied; create the file, or correct the path in your ds-lint config'
  const start = dna(root, ['start', '--force'])
  expect(start.code === 0 && start.out.split('\n').includes(WARN) && start.err === '', '[C start --force] a ⚠ naming the path; the run goes on (exit 0)', () => start.all)
  expect(fs.existsSync(path.join(root, '.dna', 'identity.yaml')) && !fs.existsSync(path.join(root, 'docs')), '[C start --force] the identity is written, and no seed file is created')
  const seedCheck = checkLine(await doctor(root), 'provenance-seed')
  expect(seedCheck?.status === 'warn' && seedCheck.detail === 'provenanceSeed "docs/nope.jsonl" does not exist — no seed rules are applied (`dna start` goes on without them)' && /^create "docs\/nope\.jsonl" /.test(seedCheck.fix), '[C doctor] a ⚠ line of its own, the path quoted in its fix', () => JSON.stringify(seedCheck))
  expect(seedCheck?.provenanceSeed?.problem === 'missing', '[C doctor] --json carries { path, problem: "missing" }')
  const server = fakeServer()
  startToolGroup.register(server, async () => ({ root }))
  const payload = JSON.parse((await silently(() => server.tools.dna_start_preview({ cwd: root, force: true }))).content[0].text)
  expect(payload.status === 'draft' && payload.seedMissing === 'docs/nope.jsonl', '[C mcp] dna_start_preview: a draft carrying seedMissing', () => JSON.stringify(Object.keys(payload)))
  expect(loadSeed(root, 'docs/nope.jsonl').missing === 'docs/nope.jsonl' && loadSeed(root, 'docs/nope.jsonl').entries.length === 0, '[C lib] loadSeed: no entries, `missing` names the path')
  // `dna allow` goes on, as before: the append creates the file, and the line now says so
  const allow = dna(root, allowArgs(['color', '#123456', 'brandx']))
  expect(allow.code === 0 && allow.out.includes('seed line appended → docs/nope.jsonl (the file did not exist, so it was created with this one line)'), '[C allow] goes on and says the seed file was created', () => allow.all)
  const again = dna(root, allowArgs(['color', '#abcdef', 'brandy']))
  expect(again.code === 0 && again.out.includes('seed line appended → docs/nope.jsonl') && !again.out.includes('did not exist'), '[C allow] a second time the file exists: the line it always was', () => again.all)
}

// ── D. no key, or a seed that reads: nothing new ──
{
  const none = await project('nokey', null)
  const start = dna(none, ['start', '--force'])
  expect(start.code === 0 && !/provenanceSeed/.test(start.all), '[D no key] start --force says nothing about a seed', () => start.all)
  expect(!(await doctor(none)).some((c) => c.id === 'provenance-seed'), '[D no key] doctor has no provenance-seed line')
  expect(JSON.stringify(loadSeed(none, undefined)) === '{"entries":[],"malformed":[]}', '[D no key] loadSeed answers exactly what it did')

  const ok = await project('okseed', 'seed.jsonl')
  fs.writeFileSync(path.join(ok, 'seed.jsonl'), SEED_TEXT)
  const start2 = dna(ok, ['start', '--force'])
  expect(start2.code === 0 && !/does not exist|is a directory|cannot be read/.test(start2.all), '[D seed file] start --force prints no seed problem', () => start2.all)
  expect(!/Seed /.test(start2.all) && /provenance seed: 1 inherited entry/.test(start2.out), '[D seed file] ...and still counts the inherited entry on the summary line', () => start2.out)
  expect(!(await doctor(ok)).some((c) => c.id === 'provenance-seed'), '[D seed file] doctor has no provenance-seed line')
  const read = loadSeed(ok, 'seed.jsonl')
  expect(read.entries.length === 1 && read.malformed.length === 0 && !('missing' in read), '[D seed file] loadSeed: the entry, no `missing` key')
  const allow = dna(ok, allowArgs(['color', '#123456', 'brandx']))
  expect(allow.code === 0 && allow.out.includes('seed line appended → seed.jsonl') && !allow.out.includes('did not exist'), '[D seed file] allow appends its line as it always did', () => allow.all)
}

// ── E. ds-lint.config.json is a directory, and no --config was given ──
{
  const root = await project('cfgdir')
  fs.rmSync(path.join(root, 'ds-lint.config.json'))
  fs.mkdirSync(path.join(root, 'ds-lint.config.json'))
  const NAMED = 'ds-lint.config.json is a directory, not a config file — rename or remove the directory'
  const before = snap(root)
  const cases = [
    ['check --only=lint', ['check', '--only=lint']],
    ['check', ['check']],
    ['start --force', ['start', '--force']],
    ['resolve', ['resolve', '8px']],
    ['inventory', ['inventory']],
    ['similar', ['similar']],
    ['allow', allowArgs(['color', '#123456', 'brandx'])],
  ]
  for (const [label, args] of cases) {
    const r = dna(root, args)
    expect(r.code === 1 && r.all.trim() === `✗ ${NAMED}` && !/--config|not found|not a file/.test(r.all) && noStack(r.all), `[E ${label}] "${NAMED}", exit 1, nothing about --config`, () => r.all)
  }
  expect(snap(root) === before, '[E] nothing was written by any of them')

  const d = dna(root, ['doctor']).out.split('\n')
  const i = d.findIndex((l) => /^ {2}. rules: /.test(l))
  expect(d[i] === '  ✗ rules: config: ds-lint.config.json is a directory, not a config file', '[E doctor] the rules line says what is at the path', () => d[i])
  expect(d[i + 1] === '      fix: ds-lint.config.json is a directory — rename or remove it so dna can read a ds-lint config file at that path', '[E doctor] ...and the fix does not mention --config', () => d[i + 1])
  expect(!/--config|named by/.test(`${d[i]}${d[i + 1]}`), '[E doctor] no "--config" and no "named by" in either')
  const rules = checkLine(await doctor(root), 'rules')
  expect(rules.status === 'missing', '[E doctor] still `missing`, as before', () => rules.status)

  const e = (() => { try { loadConfig(root) } catch (x) { return x } return null })()
  expect(e instanceof ConfigNotFoundError && e.kind === 'not-a-file' && e.explicit === false && e.given === 'ds-lint.config.json' && e.message === NAMED && e.relPath === 'ds-lint.config.json (not a file)', '[E error] the default path: kind not-a-file, explicit false, the new message', () => JSON.stringify({ kind: e?.kind, explicit: e?.explicit, message: e?.message }))

  // the MCP check tool returns the message instead of throwing
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root }))
  let payload
  try { payload = JSON.parse((await silently(() => server.tools.dna_check({ cwd: root }))).content[0].text) } catch (x) { payload = { threw: String(x) } }
  expect(payload.status === 'error' && payload.message === NAMED, '[E mcp] dna_check returns the message', () => JSON.stringify(payload))

  // `dna check --only=cn` reaches check-cn's own handler (core/check-cn.mjs)
  const cn = dna(root, ['check', '--only=cn'])
  expect(cn.code === 1 && cn.all.trim() === `✗ ${NAMED}`, '[E check --only=cn] check-cn names the directory too', () => cn.all)
  // the MCP similar tool returns a structured error and does not reject
  const simServer = fakeServer()
  similarToolGroup.register(simServer, async () => ({ root }))
  let sim
  try { sim = JSON.parse((await silently(() => simServer.tools.dna_similar({ cwd: root }))).content[0].text) } catch (x) { sim = { threw: String(x) } }
  expect(sim.status === 'error' && sim.message === `${NAMED} — nothing was checked`, '[E mcp] dna_similar returns status "error" and does not reject', () => JSON.stringify(sim))

  // with --config=<dir> the wording is today's
  const explicit = dna(root, ['check', '--only=lint', '--config=ds-lint.config.json'])
  expect(explicit.code === 1 && explicit.err.trim() === '✗ config file not found: ds-lint.config.json (not a file)', '[E --config=<dir>] check: today\'s wording', () => explicit.err)
  const dx = dna(root, ['doctor', '--config=ds-lint.config.json']).out.split('\n')
  const j = dx.findIndex((l) => /^ {2}. rules: /.test(l))
  expect(dx[j] === '  ✗ rules: config: ds-lint.config.json (not a file) (missing — named by --config, not found)' && dx[j + 1] === '      fix: ds-lint.config.json is a directory — give --config the path of a ds-lint config file, or drop --config to read ds-lint.config.json', '[E --config=<dir>] doctor: today\'s rules line and fix', () => `${dx[j]}\n${dx[j + 1]}`)
  fs.mkdirSync(path.join(root, 'conf'))
  const at = dna(root, ['check', '--only=lint', '--config=conf'])
  expect(at.err.trim() === '✗ config file not found: conf (not a file)', '[E --config=<other dir>] unchanged', () => at.err)
}

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n✗ seed-config-paths: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ seed-config-paths: a seed that is a directory, missing or unreadable is named, and a config directory at the default path is not blamed on --config')
