#!/usr/bin/env node
/**
 * Issue #329 / ADR-0002 — `dna start` asks before it changes a file outside `.dna/`.
 *
 *   A. the prompt logic with an injected answer source (core/consent.mjs): yes writes
 *      exactly what was previewed, no and end-of-input write nothing, a byte-identical
 *      target is never written; one question per file.
 *   B. the config backfill keeps the file's own formatting (core/config-edit.mjs): 2-space,
 *      4-space, tab, CRLF, single-line, no final newline, an empty object; a key it cannot
 *      add as text gives `null` (the snippet is printed instead).
 *   C. the reproduction from the issue, as a CLI run that is not interactive: the three
 *      files are byte-identical and untouched after, each change is printed with its
 *      apply command, and a stdin that is left open is never waited on.
 *   D. the same fixture in-process with injected answers (yes / no / end of input).
 *   E. `--yes`: the writes, the 4-space and tab configs kept as they were but for the key,
 *      and a `--force --yes` re-run that writes nothing and says `already up to date`.
 *   F. `dna check` and `dna doctor` still name the missing agent block after a no.
 *   G. real pseudo-terminal runs (`script`), when the system has one: answers, stdout to
 *      a file (no question), `-y`, Ctrl-C.
 *   H. no config file: the printed apply commands make every change, from the same sources.
 *   I. a file edited while its question is open is not overwritten.
 *
 * Every child process runs with a deadline: a prompt that waits would fail here, not hang.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runStart, runDoctor } from '../core/index.mjs'
import { isYes, isInteractive, changedLines, settleProposals } from '../core/consent.mjs'
import { insertTopLevelKey } from '../core/config-edit.mjs'
import { withAgentInstructions, MARKER_START } from '../core/agent-instructions.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/dna.mjs')
const DEADLINE_MS = 60_000
let failures = 0
const expect = (cond, msg, why) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${why ? ` — ${why()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nstart-consent — dna start asks before it changes a file outside .dna/ (#329)')

async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}
const sha = (p) => (fs.existsSync(p) ? crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex') : 'absent')
const stamp = (dir, files) => Object.fromEntries(files.map((f) => [f, `${sha(path.join(dir, f))}@${fs.existsSync(path.join(dir, f)) ? fs.statSync(path.join(dir, f)).mtimeMs : '-'}`]))
const FILES = ['AGENTS.md', '.gitignore', 'ds-lint.config.json']

// The issue's reproduction fixture, with the config written in `configText`.
const FOUR = '{\n    "includePaths": ["ui"],\n    "tokenSources": ["ui/**/*.css"]\n}\n'
function fixture(tag, configText = FOUR) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `dna-consent-${tag}-`))
  fs.mkdirSync(path.join(d, 'ui/components'), { recursive: true })
  fs.writeFileSync(path.join(d, 'AGENTS.md'), 'Notes for agents.\n')
  fs.writeFileSync(path.join(d, '.gitignore'), 'node_modules/\n')
  fs.writeFileSync(path.join(d, 'ds-lint.config.json'), configText)
  fs.writeFileSync(path.join(d, 'ui/components/Button.tsx'), 'export function Button() { return <button className="btn">x</button> }\n')
  fs.writeFileSync(path.join(d, 'ui/app.css'), ':root { --brand: #ff8800; }\n.btn { color: var(--brand); }\n')
  // mtimes a write would visibly move
  const past = new Date(Date.now() - 3_600_000)
  for (const f of FILES) fs.utimesSync(path.join(d, f), past, past)
  return d
}

// A CLI run with a deadline; `stdinOpen` leaves stdin a pipe that is never written or closed.
function cli(cwd, args, { stdinOpen = false } = {}) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [BIN, ...args], { cwd, stdio: [stdinOpen ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
    let out = '', err = '', timedOut = false
    c.stdout.on('data', (b) => (out += b)); c.stderr.on('data', (b) => (err += b))
    const t = setTimeout(() => { timedOut = true; c.kill('SIGKILL') }, DEADLINE_MS)
    c.on('close', (code) => { clearTimeout(t); resolve({ code, out, err, timedOut }) })
  })
}

// ── A. the prompt logic, with an injected answer source ─────────────────────────────
{
  expect(['y', 'Y', 'yes', 'YES', ' y '].every(isYes) && !['', 'n', 'no', 'yy', 'sure', null, undefined].some(isYes), '[A] only y / yes (any case) is a yes; an empty line, anything else and end of input are no')
  expect(!isInteractive({ isTTY: true }, { isTTY: false }) && !isInteractive({ isTTY: false }, { isTTY: true }) && !isInteractive({}, {}) && isInteractive({ isTTY: true }, { isTTY: true }), '[A] interactive only when stdin AND stdout are both a TTY')
  expect(JSON.stringify(changedLines('a\nb\n', 'a\nb\nc\n')) === JSON.stringify(['+ c']) && JSON.stringify(changedLines(null, 'x\n\ny\n')) === JSON.stringify(['+ x', '+', '+ y']) && JSON.stringify(changedLines('a\nold\nz\n', 'a\nnew\nz\n')) === JSON.stringify(['- old', '+ new']), '[A] the preview shows exactly the lines that change')

  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-consent-unit-'))
  const mk = (name, before, after) => {
    const abs = path.join(d, name)
    if (before != null) fs.writeFileSync(abs, before)
    return { kind: name, file: name, abs, before, after, summary: `change ${name}`, question: `Change ${name}?`, apply: `apply ${name}` }
  }
  const asked = []
  const answers = ['y', 'n', null]
  const ask = async (q) => { asked.push(q); return answers.shift() }
  const same = mk('same.txt', 'keep\n', 'keep\n')
  const sameMtime = fs.statSync(same.abs).mtimeMs
  const ps = [same, mk('yes.txt', 'one\n', 'one\ntwo\n'), mk('no.txt', 'one\n', 'one\nthree\n'), mk('eof.txt', null, 'new\n')]
  const { out, ret } = await capture(() => settleProposals(ps, { ask }))
  expect(JSON.stringify(ret.map((r) => r.outcome)) === JSON.stringify(['up-to-date', 'written', 'declined', 'declined']) && ret[3].eof === true && ret[2].eof === false, '[A] outcomes: identical → up-to-date, y → written, n → declined, end of input → declined (eof)', () => JSON.stringify(ret.map((r) => r.outcome)))
  expect(asked.length === 3 && asked.every((q) => q.endsWith('[y/N] ')), '[A] asked once per file that would change, never about an identical one, default shown as N', () => JSON.stringify(asked))
  expect(fs.readFileSync(path.join(d, 'yes.txt'), 'utf8') === 'one\ntwo\n' && fs.readFileSync(path.join(d, 'no.txt'), 'utf8') === 'one\n' && !fs.existsSync(path.join(d, 'eof.txt')), '[A] yes writes exactly the previewed content; no and end of input write nothing')
  expect(fs.statSync(same.abs).mtimeMs === sameMtime, '[A] the identical file is not written (mtime unchanged)')
  expect(out.includes('yes.txt (edit) — change yes.txt:') && out.includes('      + two') && out.includes('eof.txt (create)') && out.includes('      + new'), '[A] each question is preceded by the file, created or edited, and its exact lines', () => out)

  let called = false
  const noAsk = await capture(() => settleProposals([mk('quiet.txt', 'a\n', 'b\n')], {}))
  expect(noAsk.ret[0].outcome === 'proposed' && fs.readFileSync(path.join(d, 'quiet.txt'), 'utf8') === 'a\n' && noAsk.out === '', '[A] no answer source → proposed, nothing written, nothing asked')
  const yes = await capture(() => settleProposals([mk('all.txt', 'a\n', 'b\n')], { yes: true, ask: async () => { called = true; return 'n' } }))
  expect(yes.ret[0].outcome === 'written' && fs.readFileSync(path.join(d, 'all.txt'), 'utf8') === 'b\n' && !called, '[A] yes → written without asking')
  fs.rmSync(d, { recursive: true, force: true })
}

// ── B. the config backfill keeps the file's own formatting ──────────────────────────
{
  const v = { dirs: ['ui/components'] }
  const cases = {
    'two-space': [JSON.stringify({ includePaths: ['ui'] }, null, 2) + '\n', JSON.stringify({ includePaths: ['ui'], inventory: v }, null, 2) + '\n'],
    'four-space': ['{\n    "includePaths": ["ui"]\n}\n', '{\n    "includePaths": ["ui"],\n    "inventory": {\n        "dirs": [\n            "ui/components"\n        ]\n    }\n}\n'],
    tab: ['{\n\t"includePaths": [\n\t\t"ui"\n\t],\n\t"scale": 4\n}\n', '{\n\t"includePaths": [\n\t\t"ui"\n\t],\n\t"scale": 4,\n\t"inventory": {\n\t\t"dirs": [\n\t\t\t"ui/components"\n\t\t]\n\t}\n}\n'],
    crlf: ['{\r\n  "includePaths": ["ui"]\r\n}\r\n', '{\r\n  "includePaths": ["ui"],\r\n  "inventory": {\r\n    "dirs": [\r\n      "ui/components"\r\n    ]\r\n  }\r\n}\r\n'],
    'single-line': ['{"includePaths": ["ui"]}', '{"includePaths": ["ui"], "inventory": {"dirs": ["ui/components"]}}'],
    'compact, no final newline': ['{"includePaths":["ui"]}', '{"includePaths":["ui"],"inventory":{"dirs":["ui/components"]}}'],
    'empty object': ['{}\n', '{"inventory": {"dirs": ["ui/components"]}}\n'],
  }
  for (const [name, [before, want]] of Object.entries(cases)) {
    const got = insertTopLevelKey(before, 'inventory', v)
    expect(got === want, `[B] ${name}: only the key is added, in the file's own indentation and line endings`, () => JSON.stringify(got))
  }
  expect(insertTopLevelKey('{\n  "inventory": {}\n}\n', 'inventory', v) === null, '[B] a key that is already there is not added a second time (null — the snippet is printed)')
  expect(insertTopLevelKey('[1]', 'inventory', v) === null && insertTopLevelKey('{ nope', 'inventory', v) === null, '[B] a root that is not an object, or not JSON, gives null')
}

// ── C. the issue's reproduction, not interactive: nothing outside .dna/ changes ─────
{
  const d = fixture('repro')
  const before = stamp(d, FILES)
  const r = await cli(d, ['start'], { stdinOpen: true })
  expect(!r.timedOut && r.code === 0, '[C] `dna start` with stdin a pipe left open finishes without waiting for input', () => `code ${r.code}, timed out ${r.timedOut}`)
  expect(fs.existsSync(path.join(d, '.dna/identity.yaml')), '[C] the identity inside .dna/ is written as before')
  expect(JSON.stringify(stamp(d, FILES)) === JSON.stringify(before), '[C] AGENTS.md, .gitignore and ds-lint.config.json are byte-identical and untouched (mtime unchanged)', () => JSON.stringify(stamp(d, FILES)))
  expect(!/\[y\/N\]/.test(r.out), '[C] no question is printed when nobody can answer it')
  expect(/not changed — 3 proposed changes outside \.dna\//.test(r.out), '[C] the output says three changes were proposed and not made', () => r.out)
  expect(r.out.includes('ds-lint.config.json (edit)') && r.out.includes('+     "inventory": {') && r.out.includes('apply: dna start --yes'), '[C] the config change: its lines and the command that applies it')
  expect(r.out.includes('AGENTS.md (edit)') && r.out.includes(`+ ${MARKER_START}`) && r.out.includes('apply: dna agent-block'), '[C] the agent block: its lines and `dna agent-block`')
  expect(r.out.includes('.gitignore (edit)') && r.out.includes('+ .dna/log.jsonl') && r.out.includes('+ .dna/state.json') && r.out.includes('apply: add the lines above to .gitignore'), '[C] the .gitignore change: the two lines to add')
  expect(!/agent instructions written|\.gitignore updated|backfilled/.test(r.out), '[C] nothing claims to have been written')
  const piped = await cli(d, ['start', '--force'])
  expect(piped.code === 0 && JSON.stringify(stamp(d, FILES)) === JSON.stringify(before) && /not changed — 3 proposed/.test(piped.out), '[C] `dna start --force` piped: the same, still nothing outside .dna/ written')
  fs.rmSync(d, { recursive: true, force: true })
}

// ── D. in-process with injected answers ─────────────────────────────────────────────
{
  const d = fixture('answers')
  const before = { agents: fs.readFileSync(path.join(d, 'AGENTS.md'), 'utf8'), gi: fs.readFileSync(path.join(d, '.gitignore'), 'utf8'), cfg: fs.readFileSync(path.join(d, 'ds-lint.config.json'), 'utf8') }
  const asked = []
  const answers = [null, 'y', 'n'] // config: end of input; agent block: yes; .gitignore: no
  const { out, ret } = await capture(() => runStart({ root: d, ask: async (q) => { asked.push(q); return answers.shift() } }))
  expect(ret.code === 0 && asked.length === 3, '[D] asked three times, once per file', () => JSON.stringify(asked))
  expect(asked[0].includes('ds-lint.config.json') && asked[1].includes('AGENTS.md') && asked[2].includes('.gitignore'), '[D] ...about the config, the agent block and .gitignore, in that order')
  expect(fs.readFileSync(path.join(d, 'AGENTS.md'), 'utf8') === withAgentInstructions(before.agents), '[D] yes: AGENTS.md is exactly the previewed content (the block appended)')
  expect(fs.readFileSync(path.join(d, '.gitignore'), 'utf8') === before.gi && fs.readFileSync(path.join(d, 'ds-lint.config.json'), 'utf8') === before.cfg, '[D] no and end of input: .gitignore and the config are unchanged')
  expect(/agent instructions written — AGENTS\.md/.test(out) && /not changed — \.gitignore \(you answered no\)/.test(out) && /not changed — ds-lint\.config\.json \(input closed\)/.test(out), '[D] the summary says which change was made and which were skipped, and why', () => out)
  expect(/To apply it later: add the lines above to \.gitignore/.test(out) && /To apply it later: dna start --yes/.test(out), '[D] ...each skipped one with the command that applies it')
  expect(JSON.stringify(ret.setup.map((s) => s.outcome)) === JSON.stringify(['declined', 'written', 'declined']), '[D] the result carries each outcome', () => JSON.stringify(ret.setup))
  fs.rmSync(d, { recursive: true, force: true })
}

// ── E. --yes: the writes, formatting kept, and a re-run that writes nothing ──────────
{
  for (const [tag, configText, want] of [
    ['four-space', FOUR, '{\n    "includePaths": ["ui"],\n    "tokenSources": ["ui/**/*.css"],\n    "inventory": {\n        "dirs": [\n            "ui/components"\n        ]\n    }\n}\n'],
    ['tab', '{\n\t"includePaths": ["ui"],\n\t"tokenSources": ["ui/**/*.css"]\n}\n', '{\n\t"includePaths": ["ui"],\n\t"tokenSources": ["ui/**/*.css"],\n\t"inventory": {\n\t\t"dirs": [\n\t\t\t"ui/components"\n\t\t]\n\t}\n}\n'],
  ]) {
    const d = fixture(`yes-${tag}`, configText)
    const r = await cli(d, ['start', '--yes'])
    expect(r.code === 0 && fs.readFileSync(path.join(d, 'ds-lint.config.json'), 'utf8') === want, `[E] --yes, ${tag} config: inventory.dirs added and every other byte kept`, () => JSON.stringify(fs.readFileSync(path.join(d, 'ds-lint.config.json'), 'utf8')))
    expect(fs.readFileSync(path.join(d, 'AGENTS.md'), 'utf8') === withAgentInstructions('Notes for agents.\n') && fs.readFileSync(path.join(d, '.gitignore'), 'utf8') === 'node_modules/\n\n.dna/log.jsonl\n.dna/state.json\n', `[E] --yes, ${tag}: the agent block and the .gitignore lines written as before`)
    expect(/agent instructions written — AGENTS\.md/.test(r.out) && /\.gitignore updated/.test(r.out) && /inventory\.dirs backfilled/.test(r.out) && !/not changed/.test(r.out), `[E] --yes, ${tag}: each write reported, nothing proposed`)
    if (tag === 'four-space') {
      const past = new Date(Date.now() - 3_600_000)
      for (const f of FILES) fs.utimesSync(path.join(d, f), past, past)
      const before = stamp(d, FILES)
      const again = await cli(d, ['start', '--force', '--yes'])
      expect(again.code === 0 && JSON.stringify(stamp(d, FILES)) === JSON.stringify(before), '[E] `--force --yes` with nothing to change writes none of the three (mtimes unchanged)', () => JSON.stringify(stamp(d, FILES)))
      expect(/agent instructions already up to date — AGENTS\.md/.test(again.out) && /\.gitignore already up to date/.test(again.out) && !/agent instructions written/.test(again.out), '[E] ...and says `already up to date` for the agent block and .gitignore', () => again.out)
      const plain = await cli(d, ['start', '--force'])
      expect(JSON.stringify(stamp(d, FILES)) === JSON.stringify(before) && /already up to date/.test(plain.out) && !/proposed change/.test(plain.out), '[E] not interactive and nothing to change: only `already up to date`, no proposal')
    }
    fs.rmSync(d, { recursive: true, force: true })
  }
}

// ── E2. a config whose `inventory` object has no `dirs`: never rewritten, the snippet printed ──
{
  const text = '{\n  "includePaths": ["ui"],\n  "tokenSources": ["ui/**/*.css"],\n  "inventory": { "note": 1 }\n}\n'
  const d = fixture('snippet', text)
  const r = await cli(d, ['start', '--yes'])
  expect(r.code === 0 && fs.readFileSync(path.join(d, 'ds-lint.config.json'), 'utf8') === text, '[E2] --yes: a config with an "inventory" object but no "dirs" is not rewritten')
  expect(/not changed — ds-lint\.config\.json: add "dirs": \["ui\/components"\] to its "inventory" object/.test(r.out) && r.out.includes('"dirs": ["ui/components"]   (inside the existing "inventory" object)'), '[E2] ...and the snippet to add by hand is printed', () => r.out)
  fs.rmSync(d, { recursive: true, force: true })
}

// ── F. check and doctor still name the missing block after a no ─────────────────────
{
  const d = fixture('declined')
  await capture(() => runStart({ root: d, ask: async () => 'n' }))
  const check = await cli(d, ['check', '--audit'])
  expect(/agent-instruction block missing/.test(check.out + check.err) && /dna agent-block/.test(check.out + check.err), '[F] `dna check` warns that the block is missing and names `dna agent-block`', () => check.out + check.err)
  const doctor = await runDoctor({ root: d })
  const line = doctor.checks.find((c) => c.id === 'agent-block')
  expect(line && line.status === 'missing' && line.fix === 'dna agent-block', '[F] `dna doctor`: agent-block missing, fix `dna agent-block`', () => JSON.stringify(line ?? doctor).slice(0, 300))
  fs.rmSync(d, { recursive: true, force: true })
}

// ── G. a real pseudo-terminal (`script`), where there is one ────────────────────────
{
  // macOS / BSD: `script -q /dev/null cmd…`; util-linux: `script -q -e -c "cmd…" /dev/null`.
  // `script` reads its own stdin as the terminal's keyboard; a socket is refused there, so
  // it is fed through `cat` (a real pipe). `inner` is the shell command run in the terminal.
  const which = spawnSync('sh', ['-c', 'command -v script'], { encoding: 'utf8' })
  const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`
  const dnaCmd = (...args) => [process.execPath, BIN, ...args].map(q).join(' ')
  const bsd = process.platform === 'darwin' || process.platform.endsWith('bsd')
  // `__DNA_DONE__` marks the command's end on the terminal: the keyboard (`cat`) is then closed
  const inTerminal = (inner) => { const cmd = `${inner}; echo __DNA_DONE__`; return bsd ? `cat | script -q /dev/null sh -c ${q(cmd)}` : `cat | script -q -e -c ${q(cmd)} /dev/null` }
  // Runs `inner` in a terminal; `keys[i]` is typed once the (i+1)th `[y/N]` is on the screen.
  // Any question beyond `keys` is answered with Ctrl-C, so a run that asks when it must not
  // still ends (and the extra question is counted).
  const pty = (d, inner, keys, deadline = DEADLINE_MS) => new Promise((resolve) => {
    // its own process group, so the deadline ends `cat`, `script` and dna together (killing
    // only `sh` would leave them holding the output pipe open, and this would never return)
    const c = spawn('sh', ['-c', inTerminal(inner)], { cwd: d, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
    let out = '', sent = 0, timedOut = false, ended = false
    const end = () => { if (!ended) { ended = true; c.stdin.end() } }
    c.stdout.on('data', (b) => {
      out += b
      const asked = (out.match(/\[y\/N\]/g) || []).length
      while (sent < asked) c.stdin.write(sent < keys.length ? keys[sent++] : (sent++, '\u0003'))
      if (out.includes('__DNA_DONE__')) end()
    })
    c.stderr.on('data', (b) => (out += b))
    const t = setTimeout(() => { timedOut = true; try { process.kill(-c.pid, 'SIGKILL') } catch { c.kill('SIGKILL') } }, deadline)
    c.on('close', () => { clearTimeout(t); resolve({ out: out.replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''), timedOut }) })
  })
  if (process.platform === 'win32' || which.status !== 0) console.log(`  • NOT EXERCISED: [G] the pseudo-terminal runs (${process.platform === 'win32' ? 'win32' : 'no `script` on this system'})`)
  else {
    const d = fixture('pty')
    const before = { cfg: fs.readFileSync(path.join(d, 'ds-lint.config.json'), 'utf8'), gi: fs.readFileSync(path.join(d, '.gitignore'), 'utf8') }
    const r = await pty(d, dnaCmd('start'), ['n\r', 'y\r', '\u0004']) // config: no; agent block: yes; .gitignore: Ctrl-D
    if (/tcgetattr|not supported|usage: script/i.test(r.out) && !/\[y\/N\]/.test(r.out)) console.log(`  • NOT EXERCISED: [G] the pseudo-terminal runs (\`script\` would not start here: ${JSON.stringify(r.out.trim().split('\n')[0])})`)
    else {
      expect(!r.timedOut, '[G] under a real terminal the run finishes once each question is answered')
      expect((r.out.match(/\[y\/N\]/g) || []).length === 3 && r.out.includes('Add inventory.dirs to ds-lint.config.json? [y/N]') && r.out.includes('Add the dna agent-instruction block to AGENTS.md? [y/N]'), '[G] one question per file, default No, after each preview', () => r.out.slice(-1500))
      expect(fs.readFileSync(path.join(d, 'AGENTS.md'), 'utf8') === withAgentInstructions('Notes for agents.\n') && fs.readFileSync(path.join(d, 'ds-lint.config.json'), 'utf8') === before.cfg && fs.readFileSync(path.join(d, '.gitignore'), 'utf8') === before.gi, '[G] y wrote the agent block; n and Ctrl-D wrote nothing')
      expect(/not changed — ds-lint\.config\.json \(you answered no\)/.test(r.out) && /not changed — \.gitignore \(input closed\)/.test(r.out), '[G] the summary names both skipped changes', () => r.out.slice(-1500))

      // stdin a terminal, stdout a file: nobody can see a question, so none is asked
      const d2 = fixture('pty-stdout-file')
      const before2 = stamp(d2, FILES)
      const r2 = await pty(d2, `${dnaCmd('start')} > out.txt`, [], 40_000)
      const file2 = fs.existsSync(path.join(d2, 'out.txt')) ? fs.readFileSync(path.join(d2, 'out.txt'), 'utf8') : ''
      expect(!r2.timedOut && !/\[y\/N\]/.test(r2.out.replace(/echo __DNA_DONE__/g, '') + file2) && /not changed — 3 proposed changes/.test(file2) && JSON.stringify(stamp(d2, FILES)) === JSON.stringify(before2), '[G] stdin a terminal but stdout a file: no question, nothing written, the proposals printed to the file', () => `timed out ${r2.timedOut}; ${JSON.stringify((r2.out + file2).slice(-400))}`)

      // `-y` in a terminal: no question, every change made
      const d3 = fixture('pty-y')
      const r3 = await pty(d3, dnaCmd('start', '-y'), [], 40_000)
      expect(!r3.timedOut && !/\[y\/N\]/.test(r3.out) && fs.readFileSync(path.join(d3, 'AGENTS.md'), 'utf8') === withAgentInstructions('Notes for agents.\n') && /inventory\.dirs backfilled/.test(r3.out) && /\.gitignore updated/.test(r3.out), '[G] `dna start -y` in a terminal asks nothing and makes every change', () => r3.out.slice(-600))

      // Ctrl-C at the first question: No to it and to every later one; the run ends
      const d4 = fixture('pty-ctrl-c')
      const before4 = stamp(d4, FILES)
      const r4 = await pty(d4, dnaCmd('start'), ['\u0003'], 40_000)
      expect(!r4.timedOut && (r4.out.match(/\[y\/N\]/g) || []).length === 1 && JSON.stringify(stamp(d4, FILES)) === JSON.stringify(before4) && /not changed — ds-lint\.config\.json \(input closed\)/.test(r4.out) && /not changed — \.gitignore \(input closed\)/.test(r4.out), '[G] Ctrl-C at the first question: asked once, nothing written, every change named as not made, the run ends', () => `timed out ${r4.timedOut}; ${r4.out.slice(-800)}`)
      for (const x of [d2, d3, d4]) fs.rmSync(x, { recursive: true, force: true })
    }
    fs.rmSync(d, { recursive: true, force: true })
  }
}

// ── H. no config file: the printed commands really apply every change (#329 round 2) ──
{
  // Sources in the built-in default folder and in another one: before, a run after the
  // first read the defaults (no config file, but an identity), so the starter config was
  // never proposed again, and in a non-default folder `--force` found nothing to extract.
  const proj = (tag, dir) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), `dna-consent-${tag}-`))
    fs.mkdirSync(path.join(d, dir, 'components'), { recursive: true })
    fs.writeFileSync(path.join(d, dir, 'theme.css'), ':root { --brand: #ff8800; }\n.a { color: var(--brand); padding: 8px; }\n')
    fs.writeFileSync(path.join(d, dir, 'components/Card.tsx'), 'export function Card() { return <div className="a">x</div> }\n')
    return d
  }
  const read = (d, f) => (fs.existsSync(path.join(d, f)) ? fs.readFileSync(path.join(d, f), 'utf8') : null)
  // the content a proposal previews, rebuilt from its `+` lines
  const previewed = (out, file) => {
    const lines = out.split('\n')
    const at = lines.findIndex((l) => l.startsWith(`    ${file} (create)`))
    if (at < 0) return null
    const body = []
    for (const l of lines.slice(at + 1)) { const m = l.match(/^ {8}\+(?: (.*))?$/); if (!m) break; body.push(m[1] ?? '') }
    return body.join('\n') + '\n'
  }
  for (const dir of ['src', 'app']) { // generic-ok: the built-in default folder, and one that is not
    const ref = proj(`ref-${dir}`, dir)
    await cli(ref, ['start', '--yes'])
    const want = { cfg: read(ref, 'ds-lint.config.json'), claude: read(ref, 'CLAUDE.md'), gi: read(ref, '.gitignore'), id: read(ref, '.dna/identity.yaml') }

    // (a) every printed apply command, one by one
    const a = proj(`apply-${dir}`, dir)
    const first = await cli(a, ['start'])
    const preview = previewed(first.out, 'ds-lint.config.json')
    expect(preview === want.cfg && first.out.includes('apply: dna start --yes (with an identity already in .dna/, this writes only ds-lint.config.json)') && read(a, 'ds-lint.config.json') === null, `[H] ${dir}/: the non-interactive first run previews the starter config a --yes run writes, and writes none`, () => JSON.stringify(preview))
    const applied = await cli(a, ['start', '--yes'])
    expect(applied.code === 0 && read(a, 'ds-lint.config.json') === preview && /starter config written/.test(applied.out), `[H] ${dir}/: \`dna start --yes\` (the printed command) writes exactly the previewed config`, () => applied.out)
    await cli(a, ['agent-block'])
    fs.writeFileSync(path.join(a, '.gitignore'), previewed(first.out, '.gitignore'))
    expect(read(a, 'CLAUDE.md') === want.claude && read(a, '.gitignore') === want.gi && read(a, '.dna/identity.yaml') === want.id, `[H] ${dir}/: after every apply command, CLAUDE.md, .gitignore and the identity are what a first \`dna start --yes\` makes`)

    // (b) the one closing command
    const b = proj(`force-${dir}`, dir)
    await cli(b, ['start'])
    const forced = await cli(b, ['start', '--force', '--yes'])
    expect(forced.code === 0 && !/No identity to extract/.test(forced.out) && /identity unchanged/.test(forced.out), `[H] ${dir}/: \`dna start --force --yes\` re-extracts from the same sources (identity unchanged)`, () => forced.out.slice(0, 600))
    expect(read(b, 'ds-lint.config.json') === want.cfg && read(b, 'CLAUDE.md') === want.claude && read(b, '.gitignore') === want.gi && read(b, '.dna/identity.yaml') === want.id, `[H] ${dir}/: ...and makes every proposed change: config, agent block, .gitignore, identity all as a first --yes run`)
    for (const x of [ref, a, b]) fs.rmSync(x, { recursive: true, force: true })
  }
}

// ── I. a file edited while the question is open is not overwritten ──────────────────
{
  const d = fixture('edited')
  const mine = 'Notes for agents.\nA line I typed while dna was asking.\n'
  const answers = ['n', 'y', 'n']
  const { out, ret } = await capture(() => runStart({ root: d, ask: async (q) => { if (q.includes('AGENTS.md')) fs.writeFileSync(path.join(d, 'AGENTS.md'), mine); return answers.shift() } }))
  expect(fs.readFileSync(path.join(d, 'AGENTS.md'), 'utf8') === mine && ret.setup[1].outcome === 'declined', '[I] yes to a file that changed after the preview: not written, the edit kept', () => fs.readFileSync(path.join(d, 'AGENTS.md'), 'utf8'))
  expect(/not changed — AGENTS\.md \(it changed on disk after dna read it/.test(out) && /To apply it to the file as it is now: dna agent-block/.test(out), '[I] ...and the run says so, with the command to apply it to the file as it is now', () => out)
  fs.rmSync(d, { recursive: true, force: true })
}


console.log(failures ? `\n${failures} failure(s)\n` : '\n✓ start-consent: all checks passed\n')
process.exit(failures ? 1 : 0)
