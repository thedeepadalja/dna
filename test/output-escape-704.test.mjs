#!/usr/bin/env node
/**
 * Issue #704 — a hostile file name cannot rewrite dna's terminal output.
 *
 * A file whose name carries ESC[1A (cursor up), ESC[2K (erase line), OSC 0 … BEL (set the title)
 * and U+202E (right-to-left override) used to be printed raw in the finding lines, the parse-error
 * line, doctor's lines and the hook run: a cloned repository or a PR could erase an ERROR line or
 * fake a clean run. dna now escapes at the sink (core/output.mjs: `dnaLog`, and every write to
 * stdout and stderr), and the MCP text results.
 *
 *   [unit]    escapeOutput / capEcho / guardOutputStreams / unguarded on their own
 *   [text]    dna check (diff), check --audit (both engines), DNA_HOOK=1 check, dna doctor, the
 *             parse-error line: no raw control or bidi character on stdout or stderr; the name
 *             is shown escaped; a 20,000-digit value is cut at 80 characters
 *   [json]    check --audit --json and doctor --json: no raw control or bidi character, still
 *             JSON, and the file name in the data is the real one
 *   [mcp]     dna mcp over stdio, dna_check and dna_doctor: the same on the wire, and in the text
 *   [reason]  doctor's ignore reason escapes a format character (U+202E), not only ESC
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { escapeOutput, capEcho, guardOutputStreams, unguarded, ECHO_CAP, dnaLog, withOutputSink } from '../core/output.mjs'

const DNA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).slice(0, 3000).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\noutput escaping: hostile file names and long values (issue #704)')
if (process.platform === 'win32') { console.log('  (skipped on Windows: a file name cannot hold these characters there)'); process.exit(0) }

/** A raw character no output of dna may hold: C0/C1 controls but a line break and a tab, DEL,
 *  format (bidi) characters but ZWNJ and ZWJ, U+2028/U+2029. */
const RAW = /(?![\n\t\u200c\u200d])[\p{Cc}\p{Cf}\u2028\u2029]/u
const rawAt = (s) => { const m = RAW.exec(s); return m ? `U+${m[0].codePointAt(0).toString(16).padStart(4, '0')} at ${m.index}: ${JSON.stringify(s.slice(Math.max(0, m.index - 60), m.index + 20))}` : null }

// ── [unit] ──────────────────────────────────────────────────────────────────────────────────
{
  const s = 'a\u001b[1A\u001b[2K\u001b]0;t\u0007\u202e\u0085\r\u2028\u{e0001}\ud800b\n\tc'
  const e = escapeOutput(s)
  expect(!RAW.test(e) && e.endsWith('b\n\tc'), '[unit] escapeOutput: every control, format and separator character escaped; a line break and a tab kept', JSON.stringify(e))
  expect(e.includes('\\u001b[1A') && e.includes('\\u202e') && e.includes('\\u0007') && e.includes('\\u000d') && e.includes('\\udb40\\udc01'), '[unit] …as \\uXXXX per UTF-16 unit (an astral one as its surrogate pair)', e)
  expect(escapeOutput(e) === e, '[unit] …and escaping twice changes nothing')
  // ZWNJ and ZWJ pass (#322 round 3: source text and printed commands as written); bidi, zero-width
  // space, word joiner, BOM, soft hyphen and tag characters do not
  const joiners = 'm\u06cc\u200c\u062e \u{1F468}\u200d\u{1F469}'
  expect(escapeOutput(joiners) === joiners, '[unit] escapeOutput: ZWNJ (U+200C) and ZWJ (U+200D) pass as written', JSON.stringify(escapeOutput(joiners)))
  const others = '\u202e\u200b\u2060\ufeff\u00ad\u{e0041}\u{e007f}'
  expect(escapeOutput(others) === '\\u202e\\u200b\\u2060\\ufeff\\u00ad\\udb40\\udc41\\udb40\\udc7f', '[unit] …U+202E, U+200B, U+2060, U+FEFF, U+00AD and tag characters are escaped', escapeOutput(others))
  const doc = JSON.stringify({ file: 'x\u202e\u0085\u2028y' })
  expect(!RAW.test(escapeOutput(doc)) && JSON.parse(escapeOutput(doc)).file === 'x\u202e\u0085\u2028y', '[unit] JSON text escaped is the same JSON')
  const long = `margin: ${'9'.repeat(20000)}px → unusual`
  const c = capEcho(long)
  expect(c === `margin: ${'9'.repeat(ECHO_CAP)}… → unusual` && ECHO_CAP === 80, '[unit] capEcho: a run over 80 characters is cut to 80 and …', c.slice(0, 200))
  expect(capEcho('short words only, a path app/a.css:1') === 'short words only, a path app/a.css:1', '[unit] capEcho leaves shorter text alone')

  // dnaLog escapes before the sink (an MCP call, a library caller): no stream guard needed
  const lines = []
  withOutputSink((args) => lines.push(...args), () => dnaLog(`  warn   x app/${'n\u001b[2K\u202e'}.css:1`, 3))
  expect(lines[0] === '  warn   x app/n\\u001b[2K\\u202e.css:1' && lines[1] === 3, '[unit] dnaLog: a string argument reaches the sink escaped', JSON.stringify(lines))

  // a fake stream: the guard escapes strings and Buffers (a character split across two writes kept whole)
  const got = []
  const fake = { write(chunk, enc, cb) { got.push(chunk); if (typeof cb === 'function') cb(); return true }, isTTY: true }
  guardOutputStreams([fake])
  fake.write('name\u001b[2K\u202e\n')
  const bytes = Buffer.from('é\u001b]0;t\u0007')
  fake.write(bytes.subarray(0, 1)); fake.write(bytes.subarray(1))
  let called = false
  fake.write('ok\n', () => { called = true })
  expect(got.join('') === 'name\\u001b[2K\\u202e\né\\u001b]0;t\\u0007ok\n' && called, '[unit] guardOutputStreams: strings and Buffers escaped, a split character kept, the callback called', JSON.stringify(got))
  const raw = unguarded(fake)
  got.length = 0
  raw.write('\u001b[2K> ')
  expect(got.join('') === '\u001b[2K> ' && raw.isTTY === true, '[unit] unguarded(stream): the write it had before (readline\'s own cursor sequences pass)', JSON.stringify(got))
}

// ── the fixture ───────────────────────────────────────────────────────────────────────────────
const tmps = []
const tmp = (p) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-704-${p}-`))); tmps.push(d); return d }
const SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'log.showSignature=false']
const git = (cwd, args) => execFileSync('git', [...SAFE, ...args], { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
const write = (root, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) } }
const ENV = { ...process.env }
delete ENV.DNA_HOOK
const dna = (cwd, args, env = {}) => {
  const r = spawnSync(process.execPath, [DNA, ...args], { cwd, encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024, env: { ...ENV, ...env } })
  return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? ''), stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

const EVIL = 'x\u001b[1A\u001b[2K\u001b]0;pwned\u0007\u202egpj'
const SHOWN = 'x\\u001b[1A\\u001b[2K\\u001b]0;pwned\\u0007\\u202egpj'
const LONG = '9'.repeat(20000)
const files = {
  'ds-lint.config.json': JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'] }, null, 2),
  'app/tokens.css': ':root { --brand: #ff0000; --space: 8px; }\n.a { color: var(--brand); padding: var(--space); }\n',
  [`app/${EVIL}.css`]: `.e { color: #123456; padding: 13px; margin: ${LONG}px; }\n`,
  [`app/${EVIL}-broken.css`]: '.e { color: #123456;\n',
  [`app/${EVIL}.tsx`]: 'export const A = () => <div className="p-[13px]" />\n',
  // [reason] an ignore that suppresses nothing, its reason carrying U+202E and ESC
  'app/ign.css': '.k { color: var(--brand); }\n/* ds-lint-ignore-next-line unusual-value — kept\u202e\u001b[2K for now */\n.z { color: var(--brand); }\n',
}
const root = tmp('repo')
write(root, { 'ds-lint.config.json': files['ds-lint.config.json'], 'app/tokens.css': files['app/tokens.css'] })
git(root, ['init', '-q'])
const start = dna(root, ['start', '--yes'])
git(root, ['add', '-A']); git(root, ['commit', '-qm', 'init'])
write(root, files)
git(root, ['add', '-A']) // staged: the diff and the hook see the new files

const clean = (label, r, { needName = true } = {}) => {
  expect(rawAt(r.out) === null, `${label}: no raw control or bidi character on stdout or stderr`, rawAt(r.out))
  if (needName) expect(r.out.includes(SHOWN), `${label}: the file name is shown, escaped`, r.out.slice(0, 2000))
}
const longCut = (label, r) => {
  const line = r.out.split('\n').find((l) => l.includes('margin:')) ?? ''
  expect(line.includes(`margin: ${'9'.repeat(ECHO_CAP)}…`) && !line.includes('9'.repeat(ECHO_CAP + 1)) && line.length < 1000, `${label}: the 20,000-digit value is cut at 80 characters (line of ${line.length})`, line.slice(0, 400))
}

clean('[text] dna start', start, { needName: false })

// ── [text] ───────────────────────────────────────────────────────────────────────────────────
for (const engine of ['learned', 'old']) {
  const audit = dna(root, ['check', '--audit', `--engine=${engine}`])
  clean(`[text] check --audit (${engine})`, audit)
  expect(audit.out.split('\n').some((l) => /^ {2}⚠ parse-error: /.test(l) && l.includes(`${SHOWN}-broken.css`)), `[text] check --audit (${engine}): the parse-error line names the file, escaped`, audit.out.slice(0, 3000))
  expect(audit.out.split('\n').some((l) => /^ {2}(warn|ERROR) /.test(l) && l.includes(`${SHOWN}.css:1`)), `[text] check --audit (${engine}): a finding line names the file, escaped`, audit.out.slice(0, 3000))
  longCut(`[text] check --audit (${engine})`, audit)
}
const diff = dna(root, ['check'])
clean('[text] dna check (diff)', diff)
longCut('[text] dna check (diff)', diff)
const hook = dna(root, ['check'], { DNA_HOOK: '1' })
clean('[text] the hook run (DNA_HOOK=1)', hook)
const doctor = dna(root, ['doctor'])
clean('[text] dna doctor', doctor)

// ── [json] ───────────────────────────────────────────────────────────────────────────────────
{
  const j = dna(root, ['check', '--audit', '--json'])
  expect(rawAt(j.stdout) === null && rawAt(j.stderr) === null, '[json] check --audit --json: no raw control or bidi character (stdout and stderr)', rawAt(j.stdout) ?? rawAt(j.stderr))
  let doc = null
  try { doc = JSON.parse(j.stdout) } catch { /* named below */ }
  expect(doc !== null, '[json] …still one JSON document', j.stdout.slice(0, 500))
  expect(doc?.findings?.some((f) => f.file === `app/${EVIL}.css`) && doc?.skipped?.files?.some((f) => f.file === `app/${EVIL}-broken.css`), '[json] …and the data holds the real file name', JSON.stringify(doc?.findings?.[0]))
  const d = dna(root, ['doctor', '--json'])
  let dd = null
  try { dd = JSON.parse(d.stdout) } catch { /* named below */ }
  expect(rawAt(d.out) === null && dd !== null, '[json] doctor --json: no raw control or bidi character, still JSON', rawAt(d.out) ?? d.stdout.slice(0, 300))
  // [reason] the ignore's reason: U+202E escaped as well as ESC (it was JSON.stringify alone)
  const decisions = dd?.checks?.find((c) => c.id === 'decisions')
  expect(decisions && decisions.detail.includes('kept\\u202e\\u001b[2K for now') && !RAW.test(decisions.detail), '[reason] doctor names the ignore\'s reason with U+202E and ESC escaped', decisions?.detail)
}

// ── [mcp] ────────────────────────────────────────────────────────────────────────────────────
{
  const msgs = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'dna_check', arguments: { audit: true } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'dna_doctor', arguments: {} } },
  ]
  const r = await new Promise((done) => {
    const child = spawn(process.execPath, [DNA, 'mcp', `--cwd=${root}`], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'], env: ENV })
    let out = '', err = ''
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8')
    child.stdout.on('data', (c) => { out += c; if (out.split('\n').filter(Boolean).length >= 3) child.stdin.end() })
    child.stderr.on('data', (c) => { err += c })
    child.stdin.on('error', () => {})
    const timer = setTimeout(() => { child.kill('SIGKILL'); done({ hung: true, out, err }) }, 90_000)
    child.on('exit', () => { clearTimeout(timer); done({ out, err }) })
    child.stdin.write(msgs.map((m) => JSON.stringify(m)).join('\n') + '\n')
  })
  expect(!r.hung, '[mcp] dna mcp answers and exits', r.err.slice(0, 500))
  expect(rawAt(r.out) === null && rawAt(r.err) === null, '[mcp] no raw control or bidi character on the wire (stdout) or stderr', rawAt(r.out) ?? rawAt(r.err))
  const answers = r.out.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } })
  const text = (id) => answers.find((a) => a?.id === id)?.result?.content?.map((c) => c.text).join('\n') ?? ''
  const check = text(2), doc = text(3)
  expect(check.length > 0 && doc.length > 0, '[mcp] dna_check and dna_doctor answered', r.out.slice(0, 500))
  expect(rawAt(check) === null && rawAt(doc) === null, '[mcp] …their text, decoded, holds no raw control or bidi character either', rawAt(check) ?? rawAt(doc))
  let inner = null
  try { inner = JSON.parse(check) } catch { /* named below */ }
  expect(inner?.findings?.some((f) => f.file === `app/${EVIL}.css`), '[mcp] …and dna_check\'s text is still JSON whose data holds the real file name', check.slice(0, 300))
}

// ── [notes] a path in an appended note is printed whole; only the value is cut ───────────────────
{
  const LP = 'app/packages/design-system/src/components/navigation/sidebar/SidebarNavigationItemWithAVeryLongName.css'
  const nroot = tmp('notes')
  write(nroot, { 'ds-lint.config.json': files['ds-lint.config.json'], 'app/tokens.css': ':root { --space: 8px; }\n' })
  git(nroot, ['init', '-q'])
  dna(nroot, ['start', '--yes'])
  git(nroot, ['add', '-A']); git(nroot, ['commit', '-qm', 'init'])
  write(nroot, { 'app/short.css': '.a { padding: 13px; }\n', [LP]: `.a { padding: 13px; margin: ${LONG}px; }\n` })
  dna(nroot, ['allow', 'spacing', '13', '--in', 'app/short.css', '--why', 'kept here'])
  git(nroot, ['add', '-A'])
  const r = dna(nroot, ['check', '--audit'])
  const line = r.out.split('\n').find((l) => l.includes('allowed only in')) ?? ''
  expect(LP.length > ECHO_CAP && line.includes(`add --in ${LP} to the dna allow command`), '[notes] the allowed-only note prints a path over 80 characters whole', line.slice(0, 600))
  const mline = r.out.split('\n').find((l) => l.includes('margin:')) ?? ''
  expect(mline.includes(`margin: ${'9'.repeat(ECHO_CAP)}…`) && !mline.includes('9'.repeat(ECHO_CAP + 1)), '[notes] …while a 20,000-digit value is still cut at 80 characters', mline.slice(0, 400))
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `\n${failures} failure(s)` : '\nall passed')
process.exit(failures ? 1 : 0)
