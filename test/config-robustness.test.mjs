#!/usr/bin/env node
/**
 * Issue #356 — a ds-lint config that is not valid JSON, or that starts with a UTF-8 byte-order
 * mark, no longer crashes every command with a raw `SyntaxError` stack.
 *
 *   - Invalid JSON: ONE named line (the file, the line and column, the parser's reason, what
 *     was not done), exit 1, no stack — from `check`, `start`, `inventory`, `similar`,
 *     `resolve`, `allow`; `doctor`'s `rules` line names the file; the MCP tools answer with
 *     a structured error and the server keeps answering.
 *   - A leading BOM is read as the same file without it, everywhere dna parses a config; an
 *     edit dna makes (the `inventory.dirs` backfill) keeps the BOM and the file's formatting.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startSession } from './fixtures/mcp-stdio-session.mjs'
import { parseJsonText, stripBom, describeJsonError } from '../core/json-text.mjs'
import { insertTopLevelKey } from '../core/config-edit.mjs'
import { loadConfig, ConfigInvalidError } from '../core/index.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(HERE, '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nconfig-robustness (issue #356) — an invalid-JSON or BOM-prefixed ds-lint config')

const BOM = String.fromCharCode(0xfeff)
const DIR = ['src', 'components'].join('/') // the folder `dna start` finds in the fixture
const dna = (cwd, args) => {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', timeout: 120000, input: '' })
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr }
}
const noStack = (s) => !/SyntaxError|^\s+at .*\(|node:internal/m.test(s)

/** A project with a style file and a component, `dna start --yes` already run. */
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-cfg-robust-'))
  fs.mkdirSync(path.join(root, 'src', 'components'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'a.css'), '.a{padding:8px;color:#123456}\n.b{padding:13px}\n')
  fs.writeFileSync(path.join(root, 'src', 'components', 'Card.jsx'), 'export const Card = () => null\n')
  const s = dna(root, ['start', '--yes'])
  if (s.code !== 0) throw new Error(`fixture: dna start --yes failed\n${s.all}`)
  return root
}
const CONFIG = (root) => path.join(root, 'ds-lint.config.json')

// ── 1. units ──
{
  expect(stripBom(BOM + '{}') === '{}' && stripBom('{}') === '{}' && stripBom(BOM + BOM + '{}') === BOM + '{}', 'stripBom removes exactly one leading BOM')
  expect(JSON.stringify(parseJsonText(BOM + '{"a":1}')) === '{"a":1}', 'parseJsonText reads a BOM-prefixed document')
  let err
  const text = '{\n  "a": 1,\n}\n'
  try { parseJsonText(text) } catch (e) { err = e }
  const d = describeJsonError(err, text)
  expect(d.line === 3 && d.column === 1 && /double-quoted property name|property name|Unexpected token '?\}'?/.test(d.reason), 'describeJsonError: line 3, column 1 and the parser reason', () => JSON.stringify(d))
  expect(!/\bat position|in JSON/.test(d.reason), 'the reason carries no position tail (it reads the same on every Node version)', () => d.reason)
  // (some Node versions word an error as `Unexpected token '}', "…" is not valid JSON`: no offset to read)
  for (const [bad, line, column, reason] of [['{ "a": }', 1, 8, "Unexpected token '}'"], ['[1,\n 2,\n]', 3, 1, "Unexpected token ']'"], ['{"a":1} x', 1, 9, null], ['<<<<<<< HEAD\n{}', 1, 1, "Unexpected token '<'"]]) {
    try { parseJsonText(bad) } catch (e) { err = e }
    const w = describeJsonError(err, bad)
    expect(w.line === line && w.column === column && (reason === null || w.reason === reason) && !/\bat position|is not valid JSON/.test(w.reason), `describeJsonError places ${JSON.stringify(bad)} at line ${line}, column ${column}`, () => JSON.stringify(w))
  }
  // truncated input: the position is the end of the text on every Node (Node 18 gives none of its own)
  for (const [bad, line, column] of [['{\n  "includePaths": ["src"]\n', 3, 1], ['{"a":', 1, 6], ['[1,', 1, 4]]) {
    try { parseJsonText(bad) } catch (e) { err = e }
    const w = describeJsonError(err, bad)
    expect(w.line === line && w.column === column, `describeJsonError places the end of ${JSON.stringify(bad)} at line ${line}, column ${column}`, () => JSON.stringify(w))
  }
  try { parseJsonText('  \n') } catch (e) { err = e }
  expect(describeJsonError(err, '  \n').line === null, 'a whitespace-only text has no position')
  // invisible and control characters in the reason are shown escaped, whatever Node prints
  const dbl = BOM + BOM + '{}'
  try { parseJsonText(dbl) } catch (e) { err = e }
  const wb = describeJsonError(err, dbl)
  expect(wb.reason === "Unexpected token '\\ufeff'" && wb.line === 1 && wb.column === 1, 'a double BOM: the reason shows \\ufeff, not the invisible character', () => JSON.stringify(wb))
  const nul = '{"a":' + String.fromCharCode(0) + '}'
  try { parseJsonText(nul) } catch (e) { err = e }
  expect(describeJsonError(err, nul).reason === "Unexpected token '\\u0000'", 'a NUL: the reason shows \\u0000, not a raw NUL byte', () => JSON.stringify(describeJsonError(err, nul)))
  const nulStr = '{"a":"x' + String.fromCharCode(0) + 'y"}'
  try { parseJsonText(nulStr) } catch (e) { err = e }
  expect(!/\p{Cc}|\p{Cf}/u.test(describeJsonError(err, nulStr).reason), 'a NUL inside a string: no raw control character in the reason')
  // the bad token survives trimming, escaped, and the position matches V8 on every Node
  for (const [bad, token] of [[BOM + BOM + '{}', "'\\ufeff'"], [' {}', "'\\u00a0'"], ['　{}', "'\\u3000'"]]) {
    try { parseJsonText(bad) } catch (e) { err = e }
    const w = describeJsonError(err, bad)
    expect(w.reason === `Unexpected token ${token}` && w.line === 1 && w.column === 1, `${JSON.stringify(bad)}: the reason is "Unexpected token ${token}" at 1:1`, () => JSON.stringify(w))
  }
  for (const [bad, column] of [['{"a":"\\u00e', 12], ['{"a":"\\u', 9], ['{"a":"\\u00zz"}', 11]]) {
    try { parseJsonText(bad) } catch (e) { err = e }
    const w = describeJsonError(err, bad)
    expect(w.line === 1 && w.column === column, `${JSON.stringify(bad)}: a \\u escape cut short is placed at column ${column}`, () => JSON.stringify(w))
  }
  for (const [bad, column] of [[' ', 1], ['　', 1], [' ', 1], [BOM + BOM, 1], ['   ', 2]]) {
    try { parseJsonText(bad) } catch (e) { err = e }
    const w = describeJsonError(err, bad)
    expect(w.line === 1 && w.column === column, `a body of ${JSON.stringify(bad)} (not JSON whitespace) is placed at line 1, column ${column}`, () => JSON.stringify(w))
  }
  // a longer text: V8 (Node 20+) quotes a snippet with "..." on both sides; it is not part of the reason
  const long = '{\n  "includePaths": ["src"],\n  "excludePaths": ["dist"],\n  "rules": { "no-raw-color": { "severity": x } }\n}\n'
  try { parseJsonText(long) } catch (e) { err = e }
  const wl = describeJsonError(err, long)
  expect(wl.reason === "Unexpected token 'x'" && wl.line === 4 && wl.column === 44, 'a ~100 character config with the bad token in the middle: the reason is just "Unexpected token \'x\'" at 4:44', () => JSON.stringify(wl))
  // a single quote as the bad token (JS-style 'src'): quoted like any other, no V8 snippet in the reason
  for (const [bad, line, column] of [['{\n  "includePaths": ["src"],\n  "excludePaths": ["dist"],\n  "x": \'y\'}\n', 4, 8], ["'", 1, 1]]) {
    try { parseJsonText(bad) } catch (e) { err = e }
    const wq = describeJsonError(err, bad)
    expect(wq.reason === "Unexpected token '''" && wq.line === line && wq.column === column, `${JSON.stringify(bad.slice(-14))}: the reason is "Unexpected token '''" at ${line}:${column}`, () => JSON.stringify(wq))
  }
  // the bad token is itself whitespace (Node 18 prints it bare): still quoted and escaped, never trimmed away
  const nl = '{"a":nul\n}'
  try { parseJsonText(nl) } catch (e) { err = e }
  expect(describeJsonError(err, nl).reason === "Unexpected token '\\u000a'", 'a newline as the bad token: the reason is "Unexpected token \'\\u000a\'"', () => JSON.stringify(describeJsonError(err, nl)))
  try { parseJsonText('') } catch (e) { err = e }
  const e0 = describeJsonError(err, '')
  expect(e0.line === null && e0.column === null && e0.reason.length > 0, 'an empty file has a reason and no position', () => JSON.stringify(e0))
  const bomText = BOM + '{ "a": 1, }'
  try { parseJsonText(bomText) } catch (e) { err = e }
  expect(describeJsonError(err, bomText).column === 11, 'the column is counted without the BOM', () => JSON.stringify(describeJsonError(err, bomText)))
}

// ── 2. insertTopLevelKey keeps a BOM and the file's formatting ──
{
  const crlf = BOM + '{\r\n    "includePaths": ["src"]\r\n}\r\n'
  const out = insertTopLevelKey(crlf, 'inventory', { dirs: [DIR] })
  expect(out !== null && out.startsWith(BOM + '{\r\n    "includePaths": ["src"],\r\n    "inventory"') && out.endsWith('\r\n}\r\n') , 'a BOM + CRLF + 4-space config: the key is added, the BOM and the formatting kept', () => JSON.stringify(out))
  expect(out !== null && !/[^\r]\n/.test(out), '...every line ending is still CRLF')
  expect(out !== null && JSON.stringify(parseJsonText(out)) === JSON.stringify({ includePaths: ['src'], inventory: { dirs: [DIR] } }), '...and it parses back to the intended object')
  const plain = insertTopLevelKey(crlf.slice(1), 'inventory', { dirs: [DIR] })
  expect(out === BOM + plain, 'the BOM file\'s edit is exactly the BOM-less file\'s edit with the BOM in front')
}

// ── 3. invalid JSON through every command ──
{
  const root = project()
  const good = fs.readFileSync(CONFIG(root), 'utf8')
  fs.writeFileSync(CONFIG(root), '{\n  "includePaths": ["src"],\n}\n')
  const LINE = '✗ ds-lint.config.json is not valid JSON (line 3, column 1: '
  const cases = [
    [['check', '--only=lint', '--audit'], 'nothing was checked'],
    [['check', '--audit'], 'nothing was checked'],
    [['check', '--only=cn'], 'nothing was checked'],
    [['start'], 'nothing was written'],
    [['start', '--force', '--yes'], 'nothing was written'],
    [['inventory'], 'nothing was listed'],
    [['similar'], 'nothing was checked'],
    [['resolve', '8px'], 'nothing was resolved'],
    [['allow', 'spacing', '13px', '--why', 'adopted'], 'nothing was changed'],
    [['check', '--audit', '--config=ds-lint.config.json'], 'nothing was checked'],
  ]
  for (const [args, tail] of cases) {
    const r = dna(root, args)
    const lines = r.all.split('\n').filter((l) => l.includes('is not valid JSON'))
    expect(r.code === 1 && lines.length === 1 && lines[0].startsWith(LINE) && lines[0].endsWith(`) — ${tail}`) && noStack(r.all), `dna ${args.join(' ')}: exit 1, one named line, no stack`, () => `exit ${r.code}\n${r.all.slice(0, 400)}`)
  }
  const statefile = dna(root, ['check', '--audit'])
  expect(statefile.all.split('\n').filter((l) => l.trim()).length === 1, '`dna check` prints the line once (no later step repeats it)', () => statefile.all)

  // doctor: text and --json name the file and the reason on the `rules` line; the exit code is doctor's own
  const doc = dna(root, ['doctor'])
  expect(/• rules: unknown — ds-lint\.config\.json is not valid JSON \(line 3, column 1: [^)]+\)/.test(doc.out) && noStack(doc.all), 'dna doctor: the rules line names the file, the line/column and the reason', () => doc.all.slice(0, 600))
  const docJson = dna(root, ['doctor', '--json'])
  let rules
  try { rules = JSON.parse(docJson.out).checks.find((c) => c.id === 'rules') } catch { /* asserted below */ }
  expect(rules?.status === 'unknown' && /^unknown — ds-lint\.config\.json is not valid JSON \(line 3, column 1: /.test(rules.detail) && /ds-lint\.config\.json/.test(rules.fix), 'dna doctor --json: the same, as data', () => JSON.stringify(rules))

  // other shapes of "not valid"
  for (const [body, want] of [['', /\(Unexpected end of JSON input\)/], ['null', /^✗ ds-lint\.config\.json is not a JSON object \(its top level is null\) — nothing was checked$/m], ['[1]', /is not a JSON object \(its top level is a list\)/], ['42', /is not a JSON object \(its top level is a number\)/], ['{\n  "includePaths": ["src"]\n', /\(line 3, column 1: [^)]+\) — nothing was checked/]]) {
    fs.writeFileSync(CONFIG(root), body)
    const r = dna(root, ['check', '--only=lint', '--audit'])
    expect(r.code === 1 && want.test(r.all) && noStack(r.all), `a config of ${JSON.stringify(body)}: named, exit 1, no stack`, () => r.all.slice(0, 300))
  }

  // the library: a named error class carrying the parts
  fs.writeFileSync(CONFIG(root), '{ "a": }')
  let thrown
  try { loadConfig(root) } catch (e) { thrown = e }
  expect(thrown instanceof ConfigInvalidError && thrown.relPath === 'ds-lint.config.json' && thrown.line === 1 && thrown.column === 8 && thrown.message.startsWith('ds-lint.config.json is not valid JSON (line 1, column 8: '), 'loadConfig throws ConfigInvalidError with the file, line, column and reason', () => String(thrown?.stack ?? thrown))

  // MCP: a real stdio server, a broken config, and it keeps answering
  fs.writeFileSync(CONFIG(root), '{\n  "includePaths": ["src"],\n}\n')
  const session = await startSession(root)
  try {
    for (const [tool, args] of [['dna_check', {}], ['dna_check', { audit: true }], ['dna_similar', {}]]) {
      const r = await session.call(tool, args)
      const text = r.payload?.message ?? r.error ?? JSON.stringify(r)
      expect(r.payload?.status === 'error' && /^ds-lint\.config\.json is not valid JSON \(line 3, column 1: .*\) — nothing was checked$/.test(r.payload.message) && Array.isArray(r.payload.findings), `MCP ${tool}${args.audit ? ' (audit)' : ''}: a structured error naming the file`, () => String(text).slice(0, 300))
    }
    const d = await session.call('dna_doctor', {})
    const rl = d.payload?.checks?.find((c) => c.id === 'rules')
    expect(rl?.status === 'unknown' && /ds-lint\.config\.json is not valid JSON \(line 3, column 1: /.test(rl.detail), 'MCP dna_doctor: the rules check names the file and the reason', () => JSON.stringify(d).slice(0, 300))
    for (const [tool, args] of [['dna_inventory', {}], ['dna_resolve', { value: '8px' }]]) {
      const r = await session.call(tool, args)
      expect(r.payload?.status === 'error' && /^ds-lint\.config\.json is not valid JSON \(line 3, column 1: /.test(r.payload.message ?? '') && !r.exited, `MCP ${tool}: a structured error naming the file (the server answers)`, () => JSON.stringify(r).slice(0, 300))
    }
    const sp = await session.call('dna_start_preview', {})
    expect(sp.payload?.status === 'error' && /^ds-lint\.config\.json is not valid JSON \(line 3, column 1: .*— nothing was written$/.test(sp.payload.message ?? ''), 'MCP dna_start_preview: a structured error naming the file', () => JSON.stringify(sp).slice(0, 300))
    // fix the file while the server runs: it reads the fixed config on the next call
    fs.writeFileSync(CONFIG(root), good)
    const after = await session.call('dna_check', { audit: true })
    expect(after.payload && after.payload.status !== 'error', 'MCP: the server is still up, and reads the config once it is fixed', () => JSON.stringify(after).slice(0, 300))
    expect(session.exited() === null, 'MCP: the server process never exited')
  } finally { await session.close() }
  fs.rmSync(root, { recursive: true, force: true })
}

// ── 4. a BOM config is read exactly as the same file without it ──
{
  const a = project(), b = project()
  const text = fs.readFileSync(CONFIG(a), 'utf8')
  fs.writeFileSync(CONFIG(b), BOM + text)
  // (the same bytes, a BOM in front: only the project path differs between the two outputs)
  const norm = (r, root) => r.all.split(root).join('<root>')
  for (const args of [['check', '--audit'], ['check', '--only=lint', '--audit'], ['inventory'], ['inventory', '--json'], ['similar'], ['resolve', '8px'], ['doctor', '--json']]) {
    const ra = dna(a, args), rb = dna(b, args)
    expect(ra.code === rb.code && norm(ra, a) === norm(rb, b) && noStack(rb.all) && !rb.all.includes('is not valid JSON'), `dna ${args.join(' ')}: a BOM config gives the output of the same config without it`, () => `${ra.code}/${rb.code}\n${norm(rb, b).slice(0, 300)}`)
  }
  // start --force: the same identity and the same output
  const sa = dna(a, ['start', '--force', '--yes']), sb = dna(b, ['start', '--force', '--yes'])
  const id = (root) => fs.readFileSync(path.join(root, '.dna', 'identity.yaml'), 'utf8')
  expect(sa.code === 0 && sb.code === 0 && norm(sa, a) === norm(sb, b), 'dna start --force --yes: the same output with and without a BOM', () => norm(sb, b).slice(0, 300))
  expect(id(a) === id(b), '...and the same identity, byte for byte')
  expect(fs.readFileSync(CONFIG(b), 'utf8').startsWith(BOM), '...and the config file still starts with its BOM')
  fs.rmSync(a, { recursive: true, force: true }); fs.rmSync(b, { recursive: true, force: true })
}

// ── 5. the inventory.dirs backfill of a BOM + CRLF + 4-space config ──
{
  const root = project()
  const original = BOM + '{\r\n    "includePaths": ["src"]\r\n}\r\n'
  fs.writeFileSync(CONFIG(root), original)
  const preview = dna(root, ['start'])
  expect(preview.code === 0 && /add "inventory"/.test(preview.out) && fs.readFileSync(CONFIG(root), 'utf8') === original, '`dna start` on a BOM config proposes the backfill and writes nothing', () => preview.all.slice(0, 400))
  const yes = dna(root, ['start', '--yes'])
  const bytes = fs.readFileSync(CONFIG(root))
  const expected = insertTopLevelKey(original, 'inventory', { dirs: [DIR] })
  expect(yes.code === 0 && /inventory\.dirs backfilled/.test(yes.out), '`dna start --yes` backfills a BOM config', () => yes.all.slice(0, 400))
  expect(expected !== null && bytes.toString('utf8') === expected && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf, '...keeping the BOM and the CRLF 4-space formatting, byte for byte', () => JSON.stringify(bytes.toString('utf8')))
  expect(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) && bytes.indexOf(Buffer.from([0xef, 0xbb, 0xbf]), 3) === -1, '...exactly one BOM')
  const again = dna(root, ['start', '--yes'])
  expect(!/backfilled/.test(again.out) && fs.readFileSync(CONFIG(root)).equals(bytes), 'a second `dna start --yes` changes nothing (a fixed point)')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── 6. the other config readers take a BOM; the render step names a broken ds-lint config ──
{
  const root = project()
  // manifest.config.json (dna check --only=manifest)
  fs.writeFileSync(path.join(root, 'manifest.config.json'), BOM + JSON.stringify({ manifestDir: 'manifests', cacheDir: '.dna/figma' }))
  const m = dna(root, ['check', '--only=manifest', '--audit'])
  expect(noStack(m.all) && !/Unexpected token/.test(m.all), 'manifest.config.json with a BOM: read (no SyntaxError)', () => m.all.slice(0, 300))

  // figma/shapes.mjs: the config is read, so its (missing) dump is what is named
  fs.writeFileSync(path.join(root, 'manifest.config.json'), BOM + JSON.stringify({ shapes: { dump: 'no-such-dump.json' } }))
  const sh = dna(root, ['shapes'])
  expect(noStack(sh.all) && /dump not found: no-such-dump\.json/.test(sh.all), 'dna shapes: manifest.config.json with a BOM is read (its dump is named)', () => sh.all.slice(0, 300))

  // figma/diff.mjs: a BOM config + identical baseline and fresh dumps
  const dump = JSON.stringify([{ name: 'Sec-Hero', y: 0 }, { name: 'Sec-Body', y: 100 }])
  fs.mkdirSync(path.join(root, '.dna', 'figma'), { recursive: true })
  fs.mkdirSync(path.join(root, 'fresh'), { recursive: true })
  fs.writeFileSync(path.join(root, '.dna', 'figma', 'home.figma.json'), dump)
  fs.writeFileSync(path.join(root, 'fresh', 'home.figma.json'), dump)
  fs.writeFileSync(path.join(root, 'manifest.config.json'), BOM + JSON.stringify({ cacheDir: '.dna/figma', screens: { home: { figma: 'x', page: 'pages/home.tsx' } } }))
  const fd = dna(root, ['figma', 'diff', '--fresh=fresh'])
  expect(fd.code === 0 && /structurally identical/.test(fd.out) && noStack(fd.all), 'dna figma diff: manifest.config.json with a BOM is read', () => fd.all.slice(0, 300))

  // render/rendered.mjs: a BOM check-rendered.config.json is read (its dsLintConfig is then
  // followed, and a broken one is named); the same without a BOM gives the same line
  fs.writeFileSync(path.join(root, 'broken.json'), '{ "includePaths": }')
  const rcfg = JSON.stringify({ routes: ['/'], rootSelector: 'body', dsLintConfig: 'broken.json' })
  const named = /✗ check:rendered — broken\.json is not valid JSON \(line 1, column 19: [^)]+\) — the render check did not run/
  for (const [label, text] of [['', rcfg], [' with a BOM', BOM + rcfg]]) {
    fs.writeFileSync(path.join(root, 'check-rendered.config.json'), text)
    const rr = dna(root, ['check', '--only=render', '--audit'])
    expect(rr.code === 1 && named.test(rr.all) && noStack(rr.all) && rr.all.split('\n').filter((l) => l.includes('is not valid JSON')).length === 1, `the render step${label}: a dsLintConfig that is not valid JSON is named once, exit 1`, () => `exit ${rr.code}\n${rr.all.slice(0, 400)}`)
  }
  fs.rmSync(root, { recursive: true, force: true })
}

if (failures) { console.log(`\n✗ config-robustness: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ config-robustness: all checks passed')
