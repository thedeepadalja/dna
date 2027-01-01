#!/usr/bin/env node
/**
 * Issue #498 — a path a config file supplies cannot make dna write outside the project.
 *
 *   [helper]      insideRoot: `..`, absolute, siblings with the root's name as a prefix, Windows forms
 *   [manifestDir] `gen-manifest` refuses a manifestDir outside the project, before writing anything
 *   [screen-name] a screen name holding a separator or `..` is refused, nothing is written
 *   [cacheDir]    an absolute cacheDir is honoured (read); a relative one is as before
 *   [ledger]      logFile / decisionsFile / stateFile / ledgerDir outside the project: nothing written there
 *                 (#685: a config's ledger keys are ignored and named; the ledger is .dna/ or --ledger-dir)
 *   [fresh]       `figma diff --fresh=<absolute>` finds the dump; no dump is exit 1, named
 *   [agent-file]  a symlinked CLAUDE.md / AGENTS.md is refused (agent-block and the start consent step);
 *                 the write is a rename
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { insideRoot } from '../core/inside-root.mjs'
import { runAgentBlock, planAgentInstructions, writeAgentInstructions, withAgentInstructions } from '../core/agent-instructions.mjs'
import { runStart } from '../core/index.mjs'
import { settleProposals } from '../core/consent.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => {
  if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(String(detail).split('\n').map((l) => `      ${l}`).join('\n')) } else console.log(`  ✓ ${msg}`)
}
console.log('\npath-containment (issue #498) — config-supplied paths stay inside the project')

const mk = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `dna-498-${name}-`))
function dna(cwd, args) {
  try { return { code: 0, out: execFileSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), err: '' } }
  catch (e) { return { code: e.status ?? 1, out: String(e.stdout ?? ''), err: String(e.stderr ?? '') } }
}
const dump = (names) => JSON.stringify(names.map((n, i) => ({ name: `Sec-${n}`, y: i * 100 })))

/** a project at <parent>/proj, so "next to the repo" is <parent>/…, with a Figma dump for `home` */
function figmaProject(cfg, { screens = { home: { figma: 'x', page: 'pages/home.tsx' } } } = {}) {
  const parent = mk('fig')
  const root = path.join(parent, 'proj')
  fs.mkdirSync(path.join(root, '.dna/figma'), { recursive: true })
  for (const s of Object.keys(screens).filter((n) => !/[\\/]/.test(n))) fs.writeFileSync(path.join(root, '.dna/figma', `${s}.figma.json`), dump(['Hero', 'Footer']))
  fs.writeFileSync(path.join(root, 'manifest.config.json'), JSON.stringify({ screens, ...cfg }))
  return { parent, root }
}
const entries = (dir) => fs.readdirSync(dir).sort().join(',')

// ── [helper] ──────────────────────────────────────────────────────────────────────────
{
  const R = path.resolve('/tmp/proj')
  expect(insideRoot(R, R) && insideRoot(R, 'a/b') && insideRoot(R, path.join(R, 'a')) && insideRoot(R, 'a/../b'), '[helper] root itself, a child, an absolute child and a harmless `..` are inside')
  expect(!insideRoot(R, '..') && !insideRoot(R, '../x') && !insideRoot(R, 'a/../../x') && !insideRoot(R, path.resolve('/tmp/other')), '[helper] `..`, `../x`, `a/../../x` and an absolute elsewhere are outside')
  expect(!insideRoot(R, '/tmp/proj-x/f') && insideRoot(R, '..cache/x'), '[helper] a sibling sharing the root name as a prefix is outside; a name starting with `..` is a child')
  expect(!insideRoot(R, path.resolve('/')), '[helper] the file system root is outside')
}

// ── [manifestDir] ─────────────────────────────────────────────────────────────────────
{
  const { parent, root } = figmaProject({ manifestDir: '../escape-out' })
  const r = dna(root, ['gen-manifest'])
  expect(r.code === 1 && /manifestDir/.test(r.err) && /outside the project/.test(r.err), '[manifestDir] "../escape-out" is refused with a named error, exit 1', r.out + r.err)
  expect(entries(parent) === 'proj', '[manifestDir] nothing was created next to the project', entries(parent))
  const elsewhere = path.join(mk('abs-target'), 'm')
  const abs = figmaProject({ manifestDir: elsewhere })
  const ra = dna(abs.root, ['gen-manifest'])
  expect(ra.code === 1 && !fs.existsSync(elsewhere), '[manifestDir] an absolute manifestDir elsewhere is refused too, nothing created', ra.out + ra.err)
  const ok = figmaProject({ manifestDir: 'out/manifests' })
  const rok = dna(ok.root, ['gen-manifest'])
  expect(rok.code === 0 && fs.existsSync(path.join(ok.root, 'out/manifests/home.json')), '[manifestDir] control: a manifestDir inside the project still writes', rok.out + rok.err)
  const okAbs = figmaProject({})
  fs.writeFileSync(path.join(okAbs.root, 'manifest.config.json'), JSON.stringify({ manifestDir: path.join(okAbs.root, 'abs-in'), screens: { home: { figma: 'x', page: 'p.tsx' } } }))
  expect(dna(okAbs.root, ['gen-manifest']).code === 0 && fs.existsSync(path.join(okAbs.root, 'abs-in/home.json')), '[manifestDir] control: an absolute manifestDir inside the project writes there')
  for (const d of [parent, abs.parent, ok.parent, okAbs.parent, path.dirname(elsewhere)]) fs.rmSync(d, { recursive: true, force: true })
}

// ── [screen-name] ─────────────────────────────────────────────────────────────────────
{
  for (const bad of ['../../esc', 'a/b', 'a\\b', '..']) {
    const { parent, root } = figmaProject({}, { screens: { [bad]: { figma: 'x', page: 'p.tsx' } } })
    const r = dna(root, ['gen-manifest'])
    expect(r.code === 1 && /screen/.test(r.err) && /file name/.test(r.err) && /path separator or a NUL character|not a usable file name/.test(r.err), `[screen-name] ${JSON.stringify(bad)} is refused, named, exit 1`, r.out + r.err)
    expect(entries(parent) === 'proj' && !fs.existsSync(path.join(root, 'manifests')), `[screen-name] ${JSON.stringify(bad)}: nothing written outside or inside`, entries(parent))
    fs.rmSync(parent, { recursive: true, force: true })
  }
  // one bad screen refuses the run before a good one is written
  const { parent, root } = figmaProject({}, { screens: { home: { figma: 'x', page: 'p.tsx' }, 'x/y': { figma: 'x', page: 'p.tsx' } } })
  const r = dna(root, ['gen-manifest'])
  expect(r.code === 1 && !fs.existsSync(path.join(root, 'manifests/home.json')), '[screen-name] a bad name refuses the whole run before the good screen is written', r.out + r.err)
  fs.rmSync(parent, { recursive: true, force: true })
}

// ── [cacheDir] ────────────────────────────────────────────────────────────────────────
{
  const { parent, root } = figmaProject({})
  const cache = mk('cache')
  fs.writeFileSync(path.join(cache, 'home.figma.json'), dump(['Hero', 'Body', 'Footer']))
  fs.writeFileSync(path.join(root, 'manifest.config.json'), JSON.stringify({ cacheDir: cache, screens: { home: { figma: 'x', page: 'p.tsx' } } }))
  const r = dna(root, ['gen-manifest'])
  const written = fs.existsSync(path.join(root, 'manifests/home.json')) ? fs.readFileSync(path.join(root, 'manifests/home.json'), 'utf8') : ''
  expect(r.code === 0 && /body/.test(written), '[cacheDir] an absolute cacheDir is read as given (not <root>/<abs>)', r.out + r.err + written)
  fs.rmSync(parent, { recursive: true, force: true }); fs.rmSync(cache, { recursive: true, force: true })
}

// ── [fresh] ───────────────────────────────────────────────────────────────────────────
{
  const { parent, root } = figmaProject({})
  const fresh = mk('fresh')
  fs.writeFileSync(path.join(fresh, 'home.figma.json'), dump(['Hero', 'Body', 'Footer']))
  const r = dna(root, ['figma', 'diff', `--fresh=${fresh}`])
  expect(r.code === 0 && /added\s+'body'/.test(r.out), '[fresh] --fresh=<absolute> finds the dump and reports the delta', r.out + r.err)
  const empty = mk('fresh-empty')
  const none = dna(root, ['figma', 'diff', `--fresh=${empty}`])
  expect(none.code === 2 && /no fresh dump found for 'home'/.test(none.err) && /checked nothing — exit 2/.test(none.err), '[fresh] no fresh dump is named, and exit 2 (nothing compared, #500), not exit 0', none.out + none.err)
  const rel = dna(root, ['figma', 'diff', '--fresh=nowhere'])
  expect(rel.code === 2 && /no fresh dump found/.test(rel.err), '[fresh] a relative --fresh with no dump is the same error', rel.out + rel.err)
  for (const d of [parent, fresh, empty]) fs.rmSync(d, { recursive: true, force: true })
}

// ── [ledger] ──────────────────────────────────────────────────────────────────────────
function lintProject(config) {
  const parent = mk('ledger')
  const root = path.join(parent, 'proj')
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.mkdirSync(path.join(root, '.dna'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src/a.css'), ':root { --ink: #14141a; }\n.a { color: var(--ink); padding: 16px; }\n.b { padding: 13px; }\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  fs.writeFileSync(path.join(root, '.dna/identity.yaml'), 'palette:\n  ink: "#14141a"\n')
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['src'], tokenSources: ['src/**/*.css'], ...config })) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  return { parent, root }
}
{
  const away = mk('ledger-away')
  const cases = {
    ledgerDir: { ledgerDir: path.join(away, 'dir') },
    logFile: { logFile: path.join(away, 'log.jsonl') },
    decisionsFile: { decisionsFile: '../outside-decisions.jsonl' },
    stateFile: { stateFile: path.join(away, 'state.json') },
  }
  for (const [key, cfg] of Object.entries(cases)) {
    const { parent, root } = lintProject(cfg)
    const r = dna(root, ['check', '--record', '--audit', '--only=lint'])
    expect(r.err.includes(`"${key}"`) && /is ignored — a repository file cannot choose where dna writes/.test(r.err) && /--ledger-dir=<absolute directory> or set DNA_LEDGER_DIR/.test(r.err), `[ledger] ${key} outside the project is ignored (#685): named key, the user-side opt-in`, r.out + r.err)
    expect(entries(parent) === 'proj' && entries(away) === '' && fs.existsSync(path.join(root, '.dna/log.jsonl')), `[ledger] ${key}: nothing was written outside; the ledger is .dna/ (#685)`, `${entries(parent)} | ${entries(away)}`)
    fs.rmSync(parent, { recursive: true, force: true })
  }
  // the other commands that load the config name it too
  const { parent, root } = lintProject({ ledgerDir: path.join(away, 'dir') })
  const sim = dna(root, ['similar', '--audit'])
  const doc = dna(root, ['doctor'])
  expect(/"ledgerDir".* is ignored/.test(sim.err) && entries(away) === '', '[ledger] `dna similar` names it as ignored too, and writes nothing there (#685)', sim.out + sim.err)
  expect(/--ledger-dir/.test(doc.out + doc.err) && entries(away) === '', '[ledger] `dna doctor` names it (and writes nothing)', doc.out + doc.err)
  fs.rmSync(parent, { recursive: true, force: true })

  // the opt-in: #314's use case, a ledger at an absolute location outside the project — #653: the
  // user's own --ledger-dir (a config's "ledger": { "allowOutside": true } is ignored, named)
  const opt = lintProject({})
  const ok = dna(opt.root, ['check', '--record', '--audit', '--only=lint', `--ledger-dir=${path.join(away, 'abs-ledger')}`])
  expect(fs.existsSync(path.join(away, 'abs-ledger/log.jsonl')) && fs.existsSync(path.join(away, 'abs-ledger/state.json')), '[ledger] with --ledger-dir the ledger is written at the absolute location (#314, #653)', ok.out + ok.err)
  expect(ok.out.includes('ledger directory from --ledger-dir') && ok.out.includes(path.join(away, 'abs-ledger', 'log.jsonl')), '[ledger] ...and the output says where dna wrote', ok.out)
  expect(entries(opt.parent) === 'proj' && !fs.existsSync(path.join(opt.root, 'private')), '[ledger] ...and nothing is created under the project root from the absolute path')
  const off = lintProject({ ledgerDir: path.join(away, 'abs2'), ledger: { allowOutside: true } })
  const offRun = dna(off.root, ['check', '--record', '--audit', '--only=lint'])
  expect(!fs.existsSync(path.join(away, 'abs2')) && /ledger\.allowOutside in ds-lint\.config\.json is ignored/.test(offRun.err) && /"ledgerDir".* is ignored/.test(offRun.err), '[ledger] the config\'s own "allowOutside": true opts in no more (#653): nothing written there, both keys named as ignored (#685)', offRun.out + offRun.err)
  // a ledger inside the project, absolute or `..`-detouring, is not outside
  const inside = lintProject({})
  fs.writeFileSync(path.join(inside.root, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['src'], tokenSources: ['src/**/*.css'], ledgerDir: path.join(inside.root, 'led'), logFile: 'a/../b/log.jsonl' })) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  const ri = dna(inside.root, ['check', '--record', '--audit', '--only=lint'])
  expect(!fs.existsSync(path.join(inside.root, 'led')) && !fs.existsSync(path.join(inside.root, 'b')) && fs.existsSync(path.join(inside.root, '.dna/state.json')) && /"ledgerDir".*"logFile".* are ignored/.test(ri.err), '[ledger] control: paths that stay inside the project are ignored too (#685): the ledger is .dna/', ri.out + ri.err)
  const def = lintProject({})
  const rd = dna(def.root, ['check', '--record', '--audit', '--only=lint'])
  expect(fs.existsSync(path.join(def.root, '.dna/log.jsonl')) && !/ledger\.allowOutside/.test(rd.out), '[ledger] control: the default ledger writes as before, with no extra line', rd.out + rd.err)
  for (const d of [opt.parent, off.parent, inside.parent, def.parent, away]) fs.rmSync(d, { recursive: true, force: true })
}

// ── [link-dir] a link in the path leads outside: the message names the real location ──────
{
  const parent = mk('linkdir')
  const root = path.join(parent, 'proj')
  const away = path.join(parent, 'outside')
  fs.mkdirSync(path.join(root, '.dna/figma'), { recursive: true })
  fs.mkdirSync(away)
  fs.writeFileSync(path.join(root, '.dna/figma/home.figma.json'), dump(['Hero']))
  try { fs.symlinkSync(away, path.join(root, 'lnk')) } catch { /* no symlinks here */ }
  if (fs.existsSync(path.join(root, 'lnk'))) {
    fs.writeFileSync(path.join(root, 'manifest.config.json'), JSON.stringify({ manifestDir: 'lnk/m', screens: { home: { figma: 'x', page: 'p.tsx' } } }))
    const r = dna(root, ['gen-manifest'])
    const realAway = fs.realpathSync(away)
    expect(r.code === 1 && r.err.includes('"manifestDir": "lnk/m"') && r.err.includes(`${path.join(root, 'lnk/m')}, a link to ${path.join(realAway, 'm')}, outside the project`), '[link-dir] a manifestDir below a link that leads out names the written path AND the real one', r.err)
    expect(entries(away) === '', '[link-dir] ...and nothing was written there')
    // the default manifestDir ("manifests") being a link out: said as the default, not as a config key
    fs.rmSync(path.join(root, 'lnk'))
    fs.symlinkSync(away, path.join(root, 'manifests'))
    fs.writeFileSync(path.join(root, 'manifest.config.json'), JSON.stringify({ screens: { home: { figma: 'x', page: 'p.tsx' } } }))
    const d = dna(root, ['gen-manifest'])
    expect(d.code === 1 && d.err.includes('the default manifestDir "manifests"') && !d.err.includes('"manifestDir": "manifests"') && d.err.includes(`a link to ${realAway}, outside the project`), '[link-dir] an unconfigured manifestDir that is a link out says "the default manifestDir", names the real location', d.err)
    fs.rmSync(path.join(root, 'manifests'))
    // a ledger below a link that leads out
    fs.mkdirSync(path.join(root, 'src'), { recursive: true })
    fs.mkdirSync(path.join(root, '.dna'), { recursive: true })
    fs.writeFileSync(path.join(root, 'src/a.css'), '.a { padding: 16px; }\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
    fs.writeFileSync(path.join(root, '.dna/identity.yaml'), 'palette:\n  ink: "#14141a"\n')
    fs.symlinkSync(away, path.join(root, 'lnk'))
    fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['src'], ledgerDir: 'lnk/led' })) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
    const l = dna(root, ['check', '--record', '--audit', '--only=lint'])
    expect(l.out.includes('logs → .dna/log.jsonl') && entries(away) === '', '[link-dir] a ledgerDir below a link that leads out is ignored (#685); nothing is written there', l.out + l.err + ' / away: ' + entries(away))
  } else console.log('  - [link-dir] symlinks not available here; skipped')
  fs.rmSync(parent, { recursive: true, force: true })
}

// ── [agent-file] ──────────────────────────────────────────────────────────────────────
const canLink = (() => { const d = mk('lnk'); try { fs.symlinkSync(d, path.join(d, 'l')); return true } catch { return false } finally { fs.rmSync(d, { recursive: true, force: true }) } })()
if (!canLink) console.log('  - [agent-file] symlinks not available here; skipped')
else {
  const parent = mk('agent')
  const root = path.join(parent, 'proj')
  fs.mkdirSync(root)
  const secret = path.join(parent, 'real-claude.md')
  fs.writeFileSync(secret, '# mine\n')
  fs.symlinkSync(secret, path.join(root, 'CLAUDE.md'))
  const r = runAgentBlock({ root })
  expect(r.code === 1 && r.status === 'error' && /CLAUDE\.md is a link to/.test(r.message) && /outside the project/.test(r.message), '[agent-file] agent-block refuses a symlinked CLAUDE.md with a named message', r.message)
  expect(fs.readFileSync(secret, 'utf8') === '# mine\n' && fs.lstatSync(path.join(root, 'CLAUDE.md')).isSymbolicLink(), '[agent-file] ...the link target is untouched and the link is still a link')
  // CLAUDE.md -> AGENTS.md (a link to a regular file inside the project) is the common convention (#685: the one link dna writes through):
  // the block goes into AGENTS.md, the link stays, exit 0, the same bytes the write-through gave
  const inner = path.join(root, 'AGENTS.md')
  fs.writeFileSync(inner, '# agents\n')
  const innerIno = fs.statSync(inner).ino
  fs.rmSync(path.join(root, 'CLAUDE.md'))
  fs.symlinkSync('AGENTS.md', path.join(root, 'CLAUDE.md'))
  const ri = runAgentBlock({ root })
  expect(ri.code === 0 && fs.readFileSync(inner, 'utf8') === withAgentInstructions('# agents\n') && fs.lstatSync(path.join(root, 'CLAUDE.md')).isSymbolicLink() && fs.readlinkSync(path.join(root, 'CLAUDE.md')) === 'AGENTS.md', '[agent-file] CLAUDE.md -> AGENTS.md: the block goes into AGENTS.md, exit 0, the link is kept, the bytes are what a write through the link gave', ri.message)
  expect(!fs.readdirSync(root).some((f) => f.endsWith('.tmp')) && runAgentBlock({ root }).status === 'up-to-date', '[agent-file] ...no temporary file is left, and a second run is "up to date"')
  expect(fs.statSync(inner).ino !== innerIno, '[agent-file] ...AGENTS.md itself was replaced by rename (atomic, into the real file)')
  fs.rmSync(path.join(root, 'CLAUDE.md')); fs.rmSync(inner)
  // a dangling link
  fs.symlinkSync(path.join(parent, 'nowhere.md'), path.join(root, 'CLAUDE.md'))
  const rd = runAgentBlock({ root })
  expect(rd.code === 1 && !fs.existsSync(path.join(parent, 'nowhere.md')), '[agent-file] a dangling link is refused; the file it names is not created', rd.message)
  fs.rmSync(path.join(root, 'CLAUDE.md'))
  // AGENTS.md as the target
  fs.symlinkSync(secret, path.join(root, 'AGENTS.md'))
  const ra = runAgentBlock({ root })
  expect(ra.code === 1 && /AGENTS\.md is a link/.test(ra.message), '[agent-file] a symlinked AGENTS.md is refused too', ra.message)
  fs.rmSync(path.join(root, 'AGENTS.md'))
  // the start consent step: same refusal, nothing written
  fs.symlinkSync(secret, path.join(root, 'CLAUDE.md'))
  const plan = planAgentInstructions(root)
  const [res] = await settleProposals([{ kind: 'agent-block', ...plan, summary: 's', question: 'q', apply: 'a' }], { yes: true, log: () => {} })
  expect(res.outcome === 'refused' && /CLAUDE\.md is a link/.test(res.refused ?? '') && fs.readFileSync(secret, 'utf8') === '# mine\n', '[agent-file] the `dna start` consent step refuses it as well and writes nothing', JSON.stringify({ o: res.outcome, r: res.refused }))
  let threw = null
  try { writeAgentInstructions(root, fs, path) } catch (e) { threw = e }
  expect(threw && /link/.test(threw.message) && fs.readFileSync(secret, 'utf8') === '# mine\n', '[agent-file] writeAgentInstructions throws the same message instead of writing through the link')
  // `dna start` told to write a CLAUDE.md that links outside: exit 1, outcome 'refused', the identity stays written
  {
    const sp = mk('start-agent')
    const sroot = path.join(sp, 'proj')
    fs.mkdirSync(path.join(sroot, 'src'), { recursive: true })
    fs.writeFileSync(path.join(sroot, 'src/a.css'), ':root { --ink: #14141a; }\n.a { color: var(--ink); padding: 16px; }\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
    const outside = path.join(sp, 'outside.md')
    fs.writeFileSync(outside, '# theirs\n')
    fs.symlinkSync(outside, path.join(sroot, 'CLAUDE.md'))
    const logs = []
    const orig = console.log
    console.log = (...a) => logs.push(a.join(' '))
    let rs
    try { rs = await runStart({ root: sroot, yes: true }) } finally { console.log = orig }
    const entry = (rs.setup ?? []).find((x) => x.file === 'CLAUDE.md')
    expect(rs.code === 1 && entry?.outcome === 'refused', "[start] a refused agent file: exit 1 and the setup entry's outcome is 'refused' (not 'declined')", JSON.stringify({ code: rs.code, setup: rs.setup }))
    expect(fs.existsSync(path.join(sroot, '.dna/identity.yaml')) && fs.readFileSync(outside, 'utf8') === '# theirs\n', '[start] ...the identity stays written, the file outside is untouched')
    expect(logs.some((l) => /not written — CLAUDE\.md is a link/.test(l)), '[start] ...and the run says which file was refused', logs.join('\n'))
    fs.rmSync(sp, { recursive: true, force: true })
  }
  fs.rmSync(path.join(root, 'CLAUDE.md'))
  // a regular file: written atomically (a rename: new inode, no temp file left), content correct
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# project\n')
  const inoBefore = fs.statSync(path.join(root, 'CLAUDE.md')).ino
  const rw = runAgentBlock({ root })
  const after = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8')
  expect(rw.code === 0 && after.startsWith('# project\n') && after.includes('dna'), '[agent-file] control: a regular CLAUDE.md gets the block', rw.message)
  expect(fs.statSync(path.join(root, 'CLAUDE.md')).ino !== inoBefore && !fs.readdirSync(root).some((f) => f.endsWith('.tmp')), '[agent-file] ...written by rename (new inode) with no temporary file left behind')
  fs.rmSync(parent, { recursive: true, force: true })
}

console.log(failures ? `\n✗ path-containment: ${failures} failure(s)\n` : '\n✓ path-containment: all checks passed\n')
process.exit(failures ? 1 : 0)
