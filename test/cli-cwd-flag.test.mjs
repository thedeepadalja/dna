#!/usr/bin/env node
/**
 * Issue #374 — `--cwd=<dir>` (and `--cwd <dir>`) on every project command means: run exactly as
 * if started in <dir>. Before, every command but `mcp` printed `unknown flag --cwd — ignored`
 * and ran in the shell's directory. Every case runs the REAL binary.
 *
 *   [same]      a sequence of every project command, run once as `cd p && dna <cmd> …` and once
 *               as `dna <cmd> … --cwd=p` from an empty directory (the fixture restored in
 *               between): the same stdout, stderr and exit code, and the same files in the
 *               project after each step — with a relative --config (read from <dir>, the Lead
 *               decision on #374), a relative --fresh, a ledgerDir, the project's own
 *               TypeScript (#330), a theme config that reads a file by a relative path, and a
 *               monorepo package below the git top (#401/#416). The `=` and space forms, an
 *               absolute and a relative <dir>, and a <dir> reached through a symlink.
 *   [outside]   nothing is written outside <dir>: the directory dna was started in stays empty
 *   [error]     --cwd with no value, empty, a missing directory, a file, a path through a file:
 *               one named error, exit 1, nothing written, nothing run — for every command
 *   [config]    #448 — a --config with nothing at it names the path it was looked for, the same
 *               bytes through `cd` and `--cwd`
 *   [eacces]    #448 — a directory that cannot be entered: the path as given and as resolved,
 *               and the same hint as the other --cwd errors, for every command
 *   [help]      the --cwd paragraph is in the global usage and in each project command's usage;
 *               `dna mcp --help` keeps its own --cwd only
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { spawnSync, execFileSync } from 'node:child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')
const DNA_TS = path.join(__dirname, '../node_modules/typescript')

let failures = 0
const expect = (cond, msg, detail) => {
  if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(String(typeof detail === 'function' ? detail() : detail).split('\n').map((l) => `      ${l}`).join('\n')) }
  else console.log(`  ✓ ${msg}`)
}
console.log('\ncli-cwd-flag (issue #374) — `dna <cmd> --cwd=<dir>` is `cd <dir> && dna <cmd>`')

// os.tmpdir() is NOT resolved through symlinks (macOS: /var → /private/var), so the --cwd form
// below names the project by a path that is not the one `process.cwd()` reports after a `cd`
const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-cwd-'))
const P = path.join(BASE, 'p'), ELSE = path.join(BASE, 'elsewhere'), LINK = path.join(BASE, 'plink'), SNAP = path.join(BASE, 'snap.tar')
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8' })
const write = (rel, text) => { const f = path.join(P, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text) }
fs.mkdirSync(P); fs.mkdirSync(ELSE); fs.symlinkSync(P, LINK)
git(P, 'init', '-q'); git(P, 'config', 'maintenance.auto', 'false'); git(P, 'config', 'gc.auto', '0')
write('src/tokens.css', ':root { --brand: #112233; --space-2: 8px; }\n.a { color: #445566; padding: 8px; margin: 13px; }\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
write('src/components/Button.tsx', 'export function Button({ label }: { label: string }) { return <button className="p-2 text-sm">{label}</button> }\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
write('src/app/Page.tsx', 'export const Page = () => <div><button className="p-2 text-sm">x</button><span style={{ color: "#999999" }}>y</span></div>\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
// a theme config that reads a file by a path relative to the process's directory
write('theme.json', '{ "accent": "#abcdef" }\n')
write('tailwind.config.js', "const fs = require('fs')\nconst t = JSON.parse(fs.readFileSync('theme.json', 'utf8'))\nmodule.exports = { theme: { extend: { colors: { accent: t.accent } } } }\n") // generic-ok: a theme config of the fixture (a temp project), not a project's file
// a ds-lint config at a non-default path, read through a relative --config, with its own ledgerDir
write('cfg/alt.json', JSON.stringify({ includePaths: ['src'], tokenSources: ['src/**/*.css', 'tailwind.config.*'], ledgerDir: 'ledger', inventory: { dirs: ['src/components'] } }, null, 2) + '\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
write('manifest.config.json', JSON.stringify({ cacheDir: 'figma', screens: {} }, null, 2) + '\n')
// a monorepo package below the git top, with a config of its own
write('pkg/ui/src/a.css', ':root { --ink: #101010; }\n.b { color: #202020; padding: 4px; }\n')
write('pkg/ui/cfg.json', JSON.stringify({ includePaths: ['src'], tokenSources: ['src/**/*.css'] }) + '\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
git(P, 'add', '-A'); git(P, 'commit', '-qm', 'init')
write('src/app/Page.tsx', 'export const Page = () => <div><span style={{ color: "#777777", margin: 7 }}>z</span></div>\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
// #330 — the project's own TypeScript (a link to dna's, so doctor names it `(project)`)
const hasTs = fs.existsSync(DNA_TS)
if (hasTs) { fs.mkdirSync(path.join(P, 'node_modules')); fs.symlinkSync(DNA_TS, path.join(P, 'node_modules/typescript')) }
execFileSync('tar', ['-cf', SNAP, '-C', BASE, 'p'])
const restore = () => { fs.rmSync(P, { recursive: true, force: true }); execFileSync('tar', ['-xf', SNAP, '-C', BASE]) }

// the project's files, timestamps and run ids masked (two runs never share a clock)
const mask = (t) => t.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z(#\d+)?/g, 'TS')
function snapshot(root) {
  const out = {}
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, name), st = fs.lstatSync(p), rel = path.relative(root, p)
      if (rel === '.git/index' || rel.startsWith('.git/objects')) continue
      if (st.isDirectory()) { out[rel] = 'dir'; walk(p) }
      else if (st.isSymbolicLink()) out[rel] = 'link:' + fs.readlinkSync(p)
      else out[rel] = 'file:' + (st.mode & 0o777) + ':' + crypto.createHash('sha1').update(mask(fs.readFileSync(p, 'latin1'))).digest('hex')
    }
  }
  walk(root)
  return out
}
const dna = (cwd, args) => {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0' }, timeout: 60000 })
  return { code: r.status, out: r.stdout, err: r.stderr }
}

// ── [same] / [outside] ──────────────────────────────────────────────────────────────────
// [label, the project directory (under p), args]
const STEPS = [
  ['doctor (no identity)', '.', ['doctor']],
  ['check (no identity)', '.', ['check']],
  ['start --yes', '.', ['start', '--yes']],
  ['start --force --all', '.', ['start', '--force', '--all']],
  ['check (diff)', '.', ['check']],
  ['check --audit', '.', ['check', '--audit']],
  ['check --audit --config <relative> (ledgerDir)', '.', ['check', '--audit', '--config=cfg/alt.json']],
  ['check --base HEAD --only=lint,cn', '.', ['check', '--base', 'HEAD', '--only=lint,cn']],
  ['doctor', '.', ['doctor']],
  ['doctor --json --config <relative>', '.', ['doctor', '--json', '--config', 'cfg/alt.json']],
  ['inventory --json --config <relative>', '.', ['inventory', '--json', '--config=cfg/alt.json']],
  ['similar --audit --config <relative>', '.', ['similar', '--audit', '--config=cfg/alt.json']],
  ['resolve', '.', ['resolve', '#112233']],
  ['resolve --config <relative>', '.', ['resolve', '#abcdef', '--config=cfg/alt.json']],
  ['allow spacing', '.', ['allow', 'spacing', '13', '--why', 'legacy']],
  ['allow family --yes', '.', ['allow', 'family', 'slate', '--why', 'kept', '--yes']],
  ['hook install --config <relative>', '.', ['hook', 'install', '--config=cfg/alt.json']],
  ['agent-block', '.', ['agent-block']],
  ['gen-manifest', '.', ['gen-manifest']],
  ['figma diff --fresh <relative>', '.', ['figma', 'diff', '--fresh=fresh']],
  ['shapes', '.', ['shapes']],
  ['check --audit (after all of it)', '.', ['check', '--audit']],
  ['package: doctor', 'pkg/ui', ['doctor']],
  ['package: start --yes --config <relative>', 'pkg/ui', ['start', '--yes', '--config=cfg.json']],
  ['package: check --audit --config <relative>', 'pkg/ui', ['check', '--audit', '--config=cfg.json']],
  ['package: doctor --json --config <relative>', 'pkg/ui', ['doctor', '--json', '--config=cfg.json']],
  ['package: hook install', 'pkg/ui', ['hook', 'install']],
]
// the --cwd forms, by turn: `=` absolute, space relative (from the empty directory), `=` through a symlink
const FORMS = [
  (sub) => [`--cwd=${path.join(P, sub)}`],
  (sub) => ['--cwd', path.relative(ELSE, path.join(P, sub))],
  (sub) => [`--cwd=${path.join(LINK, sub)}`],
]
const sequence = (viaCwd) => {
  restore()
  return STEPS.map(([, sub, args], i) => {
    const r = viaCwd ? dna(ELSE, [...args, ...FORMS[i % FORMS.length](sub)]) : dna(path.join(P, sub), args)
    return { r, tree: snapshot(P), elsewhere: fs.readdirSync(ELSE) }
  })
}
const cd = sequence(false), viaCwd = sequence(true)
STEPS.forEach(([label, , args], i) => {
  const a = cd[i], b = viaCwd[i]
  const treeDiff = [...new Set([...Object.keys(a.tree), ...Object.keys(b.tree)])].filter((k) => a.tree[k] !== b.tree[k])
  const form = ['--cwd=<absolute>', '--cwd <relative>', '--cwd=<through a symlink>'][i % FORMS.length]
  expect(a.r.code === b.r.code && a.r.out === b.r.out && a.r.err === b.r.err && treeDiff.length === 0,
    `[same] dna ${args.join(' ')} ${form}  ≡  cd ${STEPS[i][1]} && dna ${args.join(' ')}  (${label}; exit ${a.r.code})`,
    () => [`exit ${a.r.code} vs ${b.r.code}`, a.r.out !== b.r.out ? `stdout (cd):\n${a.r.out.slice(0, 1200)}\nstdout (--cwd):\n${b.r.out.slice(0, 1200)}` : '', a.r.err !== b.r.err ? `stderr (cd):\n${a.r.err.slice(0, 1200)}\nstderr (--cwd):\n${b.r.err.slice(0, 1200)}` : '', treeDiff.length ? `files that differ: ${treeDiff.join(', ')}` : ''].filter(Boolean).join('\n'))
  expect(!/unknown flag --cwd/.test(b.r.err), `[same] ${label}: --cwd is not reported as an unknown flag`, b.r.err)
  expect(b.elsewhere.length === 0, `[outside] ${label}: nothing written in the directory dna was started in`, b.elsewhere.join(', '))
})
// the fixture really reaches what it is meant to (a sequence that ran nothing would also be "the same")
const at = (label) => STEPS.findIndex(([l]) => l === label)
const outOf = (label) => cd[at(label)].r.out + cd[at(label)].r.err
expect(/identity created/.test(outOf('start --yes')) && !/config-load-error/.test(outOf('start --yes')), '[same] control: `dna start` read the theme config, whose relative read worked from the project directory', outOf('start --yes'))
// #685 — a config's ledgerDir is ignored (named on stderr, the same with --cwd and with cd): the ledger stays .dna/
expect(!fs.existsSync(path.join(P, 'ledger')) && !Object.keys(cd[at('check --audit --config <relative> (ledgerDir)')].tree).some((k) => k.startsWith('ledger/')) && /"ledgerDir": "ledger" in cfg\/alt\.json is ignored/.test(outOf('check --audit --config <relative> (ledgerDir)')), '[same] control: `check --config=cfg/alt.json` names its ledgerDir as ignored and writes nothing there (#685)', () => Object.keys(cd[at('check --audit --config <relative> (ledgerDir)')].tree).join(', '))
expect(!hasTs || /typescript \S+ \(project\)/.test(outOf('doctor')), '[same] control: doctor uses the project\'s own TypeScript (#330)', outOf('doctor'))
expect(/inside the git repository at/.test(outOf('package: hook install')), '[same] control: the package is below the git top (the hook install names the top)', outOf('package: hook install'))
expect(Object.keys(cd[at('package: start --yes --config <relative>')].tree).includes('pkg/ui/.dna/identity.yaml'), '[same] control: the package\'s identity is written in the package')
expect(/"Button"/.test(outOf('inventory --json --config <relative>')), '[same] control: inventory read the relative config\'s inventory.dirs', outOf('inventory --json --config <relative>'))

// ── [error] ──────────────────────────────────────────────────────────────────────────────
restore()
const before = JSON.stringify(snapshot(P))
const PROJECT_COMMANDS = [['check'], ['doctor'], ['start', '--yes'], ['inventory'], ['similar'], ['resolve', '8px'], ['allow', 'spacing', '6', '--why', 'x'], ['hook', 'install'], ['agent-block'], ['gen-manifest'], ['figma', 'diff', '--fresh=f'], ['shapes']]
const CASES = [
  ['a missing directory', (c) => [...c, `--cwd=${path.join(BASE, 'nope')}`], /--cwd ".*nope": no such directory — nothing was run/],
  ['a relative missing directory', (c) => [...c, '--cwd', 'nope'], /--cwd "nope" \(.*nope\): no such directory — nothing was run/],
  ['a file', (c) => [...c, `--cwd=${path.join(P, 'theme.json')}`], /--cwd ".*theme\.json" is a file, not a directory — nothing was run/],
  ['a path through a file', (c) => [...c, `--cwd=${path.join(P, 'theme.json', 'x')}`], /no such directory \(a part of the path is a file\) — nothing was run/],
  ['no value (last)', (c) => [...c, '--cwd'], /--cwd needs a value — --cwd is the last argument/],
  ['an empty value', (c) => [...c, '--cwd='], /--cwd needs a value — --cwd= has an empty value/],
  ['followed by a flag', (c) => [...c, '--cwd', '--config=x'], /--cwd needs a value — --cwd is followed by --config, not a value/],
]
for (const c of PROJECT_COMMANDS) {
  for (const [what, argsOf, re] of CASES) {
    const args = argsOf(c)
    const r = dna(ELSE, args)
    const named = r.err.split('\n').filter((l) => /--cwd/.test(l))
    expect(r.code === 1 && re.test(r.err) && named.length === 1 && r.out === '' && JSON.stringify(snapshot(P)) === before && fs.readdirSync(ELSE).length === 0,
      `[error] dna ${c[0]}${c[0] === 'hook' || c[0] === 'figma' ? ' ' + c[1] : ''} with --cwd ${what}: one named error, exit 1, nothing run or written`,
      () => `args: ${JSON.stringify(args)}\nexit ${r.code}\nstdout: ${r.out.slice(0, 400)}\nstderr: ${r.err.slice(0, 600)}`)
  }
}

// ── [config] — issue #448: a missing --config is named with the path dna looked for ─────────
// `cfg.json` exists only in the shell's directory; the project has none. Both runs name the path
// resolved from the project (never the shell's file), in the same bytes.
{
  restore()
  const SHELL = path.join(BASE, 'shell')
  fs.mkdirSync(SHELL, { recursive: true })
  fs.writeFileSync(path.join(SHELL, 'cfg.json'), '{}\n')
  const viaCd = dna(P, ['check', '--audit', '--config=cfg.json'])
  const viaFlag = dna(SHELL, ['check', '--audit', '--config=cfg.json', `--cwd=${P}`])
  const want = `✗ config file not found: cfg.json (looked for ${path.join(fs.realpathSync(P), 'cfg.json')})\n`
  expect(viaCd.code === 1 && viaCd.err === want && viaCd.out === '', '[config] `cd p && dna check --config=cfg.json` names the path it looked for', () => `want: ${want}got: ${viaCd.err}`)
  expect(viaFlag.code === viaCd.code && viaFlag.out === viaCd.out && viaFlag.err === viaCd.err, '[config] ...and `dna check --cwd=p --config=cfg.json` from the directory holding cfg.json prints the same bytes', () => `cd: ${viaCd.err}--cwd: ${viaFlag.err}`)
  fs.rmSync(SHELL, { recursive: true, force: true })
}

// ── [eacces] — issue #448: a directory that cannot be entered is named like the other errors ─
if (process.platform !== 'win32' && process.getuid?.() !== 0) {
  restore()
  const LOCKED = path.join(BASE, 'locked')
  fs.mkdirSync(LOCKED)
  fs.chmodSync(LOCKED, 0o000)
  const HINT = " — nothing was run. Give --cwd the project's directory (--cwd=<dir>)"
  for (const c of PROJECT_COMMANDS) {
    const abs = dna(ELSE, [...c, `--cwd=${LOCKED}`])
    const rel = dna(BASE, [...c, '--cwd', 'locked'])
    const label = `${c[0]}${c[0] === 'hook' || c[0] === 'figma' ? ' ' + c[1] : ''}`
    expect(abs.code === 1 && abs.out === '' && abs.err === `dna ${c[0]}: --cwd ${JSON.stringify(LOCKED)} cannot be entered (EACCES)${HINT}\n`, `[eacces] dna ${label} --cwd=<a directory that cannot be entered>: the path and the hint, exit 1`, abs.err)
    expect(rel.code === 1 && rel.out === '' && rel.err === `dna ${c[0]}: --cwd "locked" (${path.join(fs.realpathSync(BASE), 'locked')}) cannot be entered (EACCES)${HINT}\n`, `[eacces] dna ${label} --cwd <relative>: the path as given and as resolved`, rel.err)
  }
  fs.chmodSync(LOCKED, 0o755)
}

// ── [help] ───────────────────────────────────────────────────────────────────────────────
{
  const global = dna(ELSE, ['--help']).out
  expect(/--cwd=dir \(or --cwd dir\) runs a project command exactly as if it were started in\s+dir/.test(global), '[help] the global usage describes --cwd', global)
  for (const c of ['check', 'doctor', 'start', 'inventory', 'similar', 'resolve', 'allow', 'hook', 'agent-block', 'gen-manifest', 'figma', 'shapes']) {
    const u = dna(ELSE, [c, '--help']).out
    expect(/--cwd=dir \(or --cwd dir\)/.test(u) && /A relative --config or --fresh\s+path is read from dir/.test(u), `[help] \`dna ${c} --help\` lists --cwd`, u)
  }
  const m = dna(ELSE, ['mcp', '--help']).out
  expect(/dna mcp \[--cwd=dir\]/.test(m) && !/--cwd=dir \(or --cwd dir\) runs a project command/.test(m), '[help] `dna mcp --help` keeps its own --cwd, not the project-command paragraph', m)
}

fs.rmSync(BASE, { recursive: true, force: true })
console.log(failures ? `\n${failures} failure(s)\n` : '\nall cli-cwd-flag checks passed\n')
process.exit(failures ? 1 : 0)
