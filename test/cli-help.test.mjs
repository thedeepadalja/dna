#!/usr/bin/env node
/**
 * Issue #233 — `--help`/`-h` on any command prints usage and exits 0 with ZERO writes and
 * no spawned processes; before the fix `dna start --help` wrote files and
 * `dna hook install --help` installed a git hook. Unknown `--flags` are named on stderr.
 * Every command's `--help`/`-h` must leave a scratch tree (including .git) byte-identical.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { spawnSync, execFileSync } from 'node:child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

const dna = (cwd, args) => spawnSync('node', [BIN, ...args], { cwd, encoding: 'utf8', timeout: 20000 })

// full tree snapshot: relative path -> type + content hash (dirs, files, symlinks, modes)
function snapshot(root) {
  const out = {}
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, name)
      const st = fs.lstatSync(p)
      const rel = path.relative(root, p)
      if (st.isDirectory()) { out[rel] = 'dir'; walk(p) }
      else if (st.isSymbolicLink()) out[rel] = 'link:' + fs.readlinkSync(p)
      else out[rel] = 'file:' + (st.mode & 0o777) + ':' + crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex')
    }
  }
  walk(root)
  return JSON.stringify(out)
}

const scratch = (_setup) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-help-'))
  execFileSync('git', ['init', '-q'], { cwd: d }); execFileSync('git', ['config', 'maintenance.auto', 'false'], { cwd: d }); execFileSync('git', ['config', 'gc.auto', '0'], { cwd: d })
  fs.writeFileSync(path.join(d, 'a.css'), ':root { --brand: #112233; }\n')
  return d
}

console.log('\ncli-help fixture (issue #233)')
const COMMANDS = [['check'], ['gen-manifest'], ['figma'], ['figma', 'diff'], ['hook'], ['hook', 'install'], ['agent-block'], ['start'], ['resolve'], ['resolve', '#fff'], ['allow'], ['allow', 'color', '#fff'], ['mcp'], ['doctor'], ['inventory'], ['similar'], ['shapes']]

for (const flag of ['--help', '-h']) {
  for (const c of COMMANDS) {
    const d = scratch()
    const before = snapshot(d)
    const r = dna(d, [...c, flag])
    const label = `dna ${[...c, flag].join(' ')}`
    expect(r.status === 0, `${label} exits 0`)
    expect(/^\s*dna /m.test(r.stdout) && r.stdout.includes(`dna ${c[0]}`), `${label} prints that command's usage`)
    expect(snapshot(d) === before, `${label} leaves the scratch tree (incl. .git) byte-identical`)
    expect(!fs.existsSync(path.join(d, '.git/hooks/pre-commit')) && !fs.existsSync(path.join(d, '.dna')), `${label} installs no hook, writes no .dna`)
    fs.rmSync(d, { recursive: true, force: true })
  }
}

// help in the middle of the args still wins
for (const a of [['hook', '--help', 'install'], ['start', '-h', '--force']]) {
  const d = scratch(); const before = snapshot(d)
  const r = dna(d, a)
  expect(r.status === 0 && r.stdout.includes(`dna ${a[0]}`) && snapshot(d) === before, `\`dna ${a.join(' ')}\` prints help, writes nothing`)
  fs.rmSync(d, { recursive: true, force: true })
}
// allow's flag value is skipped by the unknown-flag scan
{
  const d = scratch()
  const r = dna(d, ['allow', 'spacing', '4px', '--why', '--legacy-reason'])
  expect(!r.stderr.includes('--legacy-reason'), '`allow --why <value>` does not name the value as an unknown flag')
  fs.rmSync(d, { recursive: true, force: true })
}
// topics are never patterns
for (const topic of ['(', 'c.*']) {
  const d = scratch()
  const r = dna(d, ['help', topic])
  expect(r.status === 1 && r.stderr.includes(`unknown command "${topic}"`) && !r.stderr.includes('SyntaxError'), `\`dna help ${topic}\` is an unknown command, exit 1, no crash`)
  fs.rmSync(d, { recursive: true, force: true })
}
// config note appears for config-reading commands only
{
  const d = scratch()
  expect(dna(d, ['check', '--help']).stdout.includes('--config=path is a global flag'), '`check --help` includes the --config note')
  expect(!dna(d, ['agent-block', '--help']).stdout.includes('--config=path'), '`agent-block --help` omits it')
  fs.rmSync(d, { recursive: true, force: true })
}

// help wins even where a flag's value would go
{
  const d = scratch(); const before = snapshot(d)
  const r = dna(d, ['allow', 'color', '#fff', '--why', '--help'])
  expect(r.status === 0 && snapshot(d) === before, '`dna allow ... --why --help` prints help, writes nothing')
  fs.rmSync(d, { recursive: true, force: true })
}

// per-command usage is a subset of the one HELP text (no second copy)
{
  const d = scratch()
  const global = dna(d, ['--help']).stdout
  const per = dna(d, ['start', '--help']).stdout.trim()
  expect(per.length > 0 && per.split('\n').every((l) => global.includes(l)), 'per-command usage is derived from the global usage text')
  expect(!per.includes('dna check'), 'per-command usage is only that command')
  // #298 — `--all` is described, in one line
  expect(per.split('\n').filter((l) => /^ {2}dna start --all {2,}\S/.test(l)).length === 1, `\`dna start --help\` describes --all in one line (got ${JSON.stringify(per.split('\n').slice(0, 3))})`)
  for (const a of [['--help'], ['-h'], ['help'], []]) {
    const before = snapshot(d)
    const r = dna(d, a)
    expect(r.status === 0 && r.stdout === global && r.stdout.includes('dna check'), `\`dna ${a.join(' ')}\` prints the global usage, exit 0`)
    expect(snapshot(d) === before, `\`dna ${a.join(' ')}\` writes nothing`)
  }
  const h = dna(d, ['help', 'start'])
  expect(h.status === 0 && h.stdout.trim() === per, '`dna help start` equals `dna start --help`')
  const bad = dna(d, ['help', 'nope'])
  expect(bad.status === 1 && bad.stderr.includes('nope'), '`dna help nope` names the unknown command, exit 1')
  fs.rmSync(d, { recursive: true, force: true })
}

// unknown flags are named on stderr; known flags and negative-length positionals are not
{
  const d = scratch()
  const r = dna(d, ['doctor', '--bogus', '--json', '--also=x'])
  expect(r.stderr.includes('--bogus') && r.stderr.includes('--also') && !r.stderr.includes('--json'), 'unknown flags named on stderr, known ones not')
  expect(r.status === 0, 'unknown flag does not change the exit code')
  const ok = dna(d, ['resolve', '-4px'])
  expect(!ok.stderr.includes('unknown flag'), 'a negative-length positional is a value, not an unknown flag')
  const cfg = dna(d, ['doctor', '--config=ds-lint.config.json'])
  expect(!cfg.stderr.includes('unknown flag'), 'global --config is never reported unknown')
  const al = dna(d, ['allow', 'color', '#fff', '--why', 'x', '--as', 'y'])
  expect(!al.stderr.includes('unknown flag'), '`allow --why/--as` are known')
  fs.rmSync(d, { recursive: true, force: true })
}

// ── Issue #263 — `dna --version` / `-v`: the package version, exit 0, zero writes ──
{
  const VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version
  for (const a of [['--version'], ['-v'], ['--version', 'start'], ['-v', '--force']]) {
    const d = scratch(); const before = snapshot(d)
    const r = dna(d, a)
    expect(r.status === 0 && r.stdout === VERSION + '\n' && r.stderr === '', `\`dna ${a.join(' ')}\` prints exactly the package version, exit 0 (got ${JSON.stringify(r.stdout)}, exit ${r.status})`)
    expect(snapshot(d) === before, `\`dna ${a.join(' ')}\` leaves the scratch tree (incl. .git) byte-identical`)
    fs.rmSync(d, { recursive: true, force: true })
  }
  // after a command `--version` wins the way `--help` does: the command does not run
  for (const c of COMMANDS) {
    const d = scratch(); const before = snapshot(d)
    const r = dna(d, [...c, '--version'])
    const label = `dna ${[...c, '--version'].join(' ')}`
    expect(r.status === 0 && r.stdout === VERSION + '\n', `${label} prints the version, exit 0 (got ${JSON.stringify(r.stdout.slice(0, 60))}, exit ${r.status})`)
    expect(snapshot(d) === before && !fs.existsSync(path.join(d, '.dna')), `${label} runs nothing: the scratch tree is byte-identical`)
    expect(!r.stderr.includes('unknown flag'), `${label} is not reported as an unknown flag`)
    fs.rmSync(d, { recursive: true, force: true })
  }
  {
    const d = scratch(); const before = snapshot(d)
    const r = dna(d, ['allow', 'color', '#fff', '--why', '--version'])
    expect(r.status === 0 && r.stdout === VERSION + '\n' && snapshot(d) === before, '`dna allow ... --why --version` prints the version, writes nothing')
    // help and version together after a command: help wins
    const both = dna(d, ['start', '--version', '--help'])
    expect(both.status === 0 && both.stdout.includes('dna start') && snapshot(d) === before, '`dna start --version --help` prints help (help wins), writes nothing')
    // `-v` after a command is a positional value, as every single-dash token is — not the version
    const pos = dna(d, ['resolve', '-v'])
    expect(pos.stdout !== VERSION + '\n', '`dna resolve -v`: after a command `-v` is a value, not the version flag')
    expect(dna(d, ['--help']).stdout.includes('dna --version'), 'the global usage documents --version')
    for (const a of [['help', '--version'], ['help', 'start', '--version']]) {
      const hv = dna(d, a)
      expect(hv.status === 0 && hv.stdout === VERSION + '\n' && hv.stderr === '' && snapshot(d) === before, `\`dna ${a.join(' ')}\` prints the version too, exit 0 (got ${JSON.stringify(hv.stdout.slice(0, 40))} / ${JSON.stringify(hv.stderr.slice(0, 60))}, exit ${hv.status})`)
    }
    fs.rmSync(d, { recursive: true, force: true })
  }
}

// ── Issue #263 — a flag that takes no value, written `--flag=…`, is never dropped silently ──
{
  const d = scratch()
  fs.mkdirSync(path.join(d, 'styles'))
  fs.writeFileSync(path.join(d, 'styles/a.css'), ':root { --brand: #112233; }\n.a { color: var(--brand); }\n')
  dna(d, ['start', '--yes']) // #329 — with its starter config, so `--force` re-reads styles/
  const idPath = path.join(d, '.dna/identity.yaml')
  // `--force=true` forces; before, the name was "known" and the flag was not read
  for (const form of ['--force', '--force=1', '--force=true']) {
    const r = dna(d, ['start', form])
    expect(r.status === 0 && /identity unchanged|identity diff/.test(r.stdout) && r.stderr === '', `\`dna start ${form}\` re-extracts (got ${JSON.stringify(r.stdout.split('\n')[0])}, stderr ${JSON.stringify(r.stderr)})`)
  }
  for (const form of ['--force=0', '--force=false']) {
    const r = dna(d, ['start', form])
    expect(!/identity unchanged|identity diff/.test(r.stdout) && r.stderr === '', `\`dna start ${form}\` does not force, and says nothing on stderr`)
  }
  // the LAST spelling given wins
  const forced = (args) => /identity unchanged|identity diff/.test(dna(d, ['start', ...args]).stdout)
  expect(forced(['--force', '--force=0']) === false, '`--force --force=0`: the last spelling wins — off')
  expect(forced(['--force=0', '--force']) === true, '`--force=0 --force`: the last spelling wins — on')
  expect(forced(['--force=1', '--force=false', '--force=true']) === true && forced(['--force=true', '--force=false']) === false, '…with any mix of spellings')
  const before = fs.readFileSync(idPath, 'utf8')
  const bad = dna(d, ['start', '--force=yes'])
  expect(/flag --force takes no value/.test(bad.stderr) && bad.stderr.includes('--force=yes') && !/identity unchanged|identity diff/.test(bad.stdout) && fs.readFileSync(idPath, 'utf8') === before, `\`dna start --force=yes\` is named on stderr and not applied (stderr ${JSON.stringify(bad.stderr)})`)
  // --all-findings=1 reaches the checker: with a cap of 1,000 nothing shows here, so prove it through --json
  const j1 = dna(d, ['doctor', '--json=1'])
  expect(j1.stdout.trim().startsWith('{') && j1.stderr === '', '`dna doctor --json=1` is --json')
  const j0 = dna(d, ['doctor', '--json=false'])
  expect(!j0.stdout.trim().startsWith('{') && j0.stderr === '', '`dna doctor --json=false` is the text report')
  const af = dna(d, ['check', '--audit=1', '--all-findings=maybe'])
  expect(/flag --all-findings takes no value/.test(af.stderr) && !/--audit/.test(af.stderr) && /audit \(whole repo\)/.test(af.stdout), `\`--all-findings=maybe\` is named; \`--audit=1\` is --audit (stderr ${JSON.stringify(af.stderr)})`)
  expect(!dna(d, ['check', '--base=HEAD', '--only=lint']).stderr.includes('takes no value'), 'a flag that does take a value is not reported')
  fs.rmSync(d, { recursive: true, force: true })
}

// ── Issue #329 — `--yes` is a flag that takes no value, and `-y` is its short form ──
{
  for (const [form, on] of [['--yes', true], ['-y', true], ['--yes=1', true], ['--yes=true', true], ['--yes=0', false], ['--yes=false', false]]) {
    const d = scratch()
    fs.mkdirSync(path.join(d, 'styles'))
    fs.writeFileSync(path.join(d, 'styles/a.css'), ':root { --brand: #112233; }\n')
    const r = dna(d, ['start', form])
    const wrote = ['ds-lint.config.json', 'CLAUDE.md', '.gitignore'].map((f) => fs.existsSync(path.join(d, f)))
    expect(r.status === 0 && r.stderr === '' && wrote.every((w) => w === on) && fs.existsSync(path.join(d, '.dna/identity.yaml')), `\`dna start ${form}\` ${on ? 'makes' : 'does not make'} the changes outside .dna/, says nothing on stderr, writes the identity (wrote ${JSON.stringify(wrote)}, stderr ${JSON.stringify(r.stderr)})`)
    fs.rmSync(d, { recursive: true, force: true })
  }
}

// ── Issue #263 — a `--config` value that is not a file is the NAMED failure, not a stack trace ──
{
  const d = scratch()
  fs.mkdirSync(path.join(d, 'styles'))
  fs.writeFileSync(path.join(d, 'styles/a.css'), ':root { --brand: #112233; }\n.a { color: var(--brand); }\n')
  dna(d, ['start', '--yes'])
  const missing = dna(d, ['check', '--config=nope.json'])
  expect(missing.status === 1 && /✗ config file not found: nope\.json/.test(missing.stderr), 'a missing --config file: exit 1, named (the reference behaviour)')
  for (const [args, named] of [[['check', '--config='], '(empty path)'], [['check', '--config=styles'], 'styles (not a file)'], [['check', '--audit', '--config=.'], '. (not a file)'], [['doctor', '--config='], '(empty path)'], [['resolve', '#fff', '--config='], '(empty path)'], [['allow', 'color', '#abcdef', '--as', 'x', '--why', 'y', '--config='], '(empty path)']]) {
    const r = dna(d, args)
    const all = r.stdout + r.stderr
    // doctor is advisory (exit 0) and reports the same thing on its `rules` line
    const want = args[0] === 'doctor' ? `rules: config: ${named} (missing — named by --config, not found)` : `config file not found: ${named}`
    expect(all.includes(want) && !/EISDIR|^\s+at /m.test(all), `\`dna ${args.join(' ')}\` names the config path as not found — no EISDIR, no stack trace (got ${JSON.stringify(all.split('\n').find((l) => /config/.test(l))?.trim().slice(0, 120))})`)
    if (args[0] !== 'doctor') expect(r.status === 1, `\`dna ${args.join(' ')}\` exits 1 (got ${r.status})`)
  }
  fs.rmSync(d, { recursive: true, force: true })
}

if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall passed')
