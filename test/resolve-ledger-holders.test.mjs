#!/usr/bin/env node
/**
 * Issue #314 — (1) `dna resolve` and (4) `prefer-token-class` name EVERY palette token that
 * holds a colour, in one order, with a single holder answered as before; (2) an ABSOLUTE
 * `ledgerDir` / `logFile` / `decisionsFile` / `stateFile` is used as given — nothing lands
 * under the project root and the printed `logs → …` line names the file written, while a
 * relative one is unchanged. (The route-key warning grouping is in rendered-routes-shape,
 * the staleness count in identity-staleness.)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runLint, runResolve, formatResolve, runAllow } from '../core/index.mjs'
import { resolveToolGroup } from '../mcp/tools/resolve-tools.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}

function project() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-314-'))
  fs.mkdirSync(path.join(tmp, 'src'))
  fs.writeFileSync(path.join(tmp, 'src', 'app.css'),
    ':root { --card: 0 0% 100%; --popover: 0 0% 100%; --accent-foreground: 0 0% 100%; --paper: #ffffff; --ink: #14141a; --Milk: #FFF; --bone: rgb(255, 255, 255) }\n' +
    '.a { background: hsl(var(--card)); color: hsl(var(--popover)); border-color: hsl(var(--accent-foreground)) }\n' +
    '.b { background: var(--paper); color: var(--ink) }\n')
  fs.writeFileSync(path.join(tmp, 'src', 'A.tsx'), 'export const A = () => <div className="bg-[#ffffff] text-[#14141a]" />\n')
  return tmp
}
// Six holders in four stored forms (hsl, hex, short hex, comma-form rgb). `Milk` sorts BEFORE
// the lowercase names (code unit), and `bone` (rgb(), a separate map key that comes after the hex key)
// sorts between them, so the expected order is only reached by a real sort; six is one more
// than the five the prefer-token-class message lists.
const HOLDERS = ['Milk', 'accent-foreground', 'bone', 'card', 'paper', 'popover']

const proj = project()
await capture(() => runStart({ yes: true, root: proj }))

console.log('\n#314 item 1 — dna resolve names every holder')
for (const q of ['#ffffff', 'hsl(0 0% 100%)', 'rgb(255, 255, 255)']) {
  const r = await runResolve({ root: proj, value: q })
  const names = r.matches.map((m) => m.token)
  expect(JSON.stringify(names) === JSON.stringify(HOLDERS), `'${q}' → all six holders, sorted by code unit (uppercase first) (got ${JSON.stringify(names)})`)
}
{
  const text = formatResolve(await runResolve({ root: proj, value: '#ffffff' }))
  expect(HOLDERS.every((h) => text.includes(h)) && !/axes/.test(text), 'the printed answer lists all six and does not call them axes')
  const one = await runResolve({ root: proj, value: '#14141a' })
  expect(one.matches.length === 1 && one.matches[0].token === 'ink', 'a colour held by one entry is answered with that one entry')
  const srv = { tools: {}, tool(n, _d, _s, h) { this.tools[n] = h } }
  resolveToolGroup.register(srv, async () => ({ root: proj }))
  const payload = JSON.parse((await srv.tools.dna_resolve({ value: '#ffffff', cwd: proj })).content[0].text)
  expect(JSON.stringify(payload.matches.map((m) => m.token)) === JSON.stringify(HOLDERS), 'dna_resolve over MCP returns the same six names')
}

console.log('\n#314 item 4 — prefer-token-class names every holder')
{
  const { ret } = await capture(() => runLint({ root: proj, audit: true }))
  const msgs = [...ret.errors, ...ret.warnings].filter((f) => f.rule === 'prefer-token-class').map((f) => f.value)
  const multi = msgs.find((m) => m.startsWith('bg-[#ffffff]'))
  // resolve and prefer-token-class must name the same set, in the same order: the message
  // lists the first five and counts the rest.
  const listed = (multi?.match(/"[^"]+"/g) ?? []).map((q) => q.slice(1, -1))
  expect(JSON.stringify(listed) === JSON.stringify(HOLDERS.slice(0, 5)), `the message lists the first five holders in resolve's order (got ${JSON.stringify(listed)})`)
  expect(/ … and 1 more\)/.test(multi ?? ''), `and counts the remainder (the sixth is "popover") (got ${JSON.stringify(multi)})`)
  expect(msgs.includes('text-[#14141a] → use your "ink" palette token instead of the arbitrary class'), 'a single holder keeps the original message byte for byte')
}

console.log('\n#314 item 2 — absolute ledger paths')
{
  const abs = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-314-abs-'))
  const absLedger = path.join(abs, 'ledger')
  const cfgPath = path.join(proj, 'abs.config.json')
  const base = JSON.parse(fs.readFileSync(path.join(proj, 'ds-lint.config.json'), 'utf8'))
  // #653 — a ledger outside the project is the user's own choice: DNA_LEDGER_DIR (or --ledger-dir)
  fs.writeFileSync(cfgPath, JSON.stringify({ ...base }))
  process.env.DNA_LEDGER_DIR = absLedger
  let out
  try { ({ out } = await capture(() => runLint({ root: proj, audit: true, configPath: 'abs.config.json' }))) } finally { delete process.env.DNA_LEDGER_DIR }
  expect(fs.existsSync(path.join(absLedger, 'log.jsonl')) && fs.existsSync(path.join(absLedger, 'decisions.jsonl')) && fs.existsSync(path.join(absLedger, 'state.json')), 'log, decisions and state are written at the absolute location')
  expect(!fs.existsSync(path.join(proj, absLedger)), 'nothing is created under the project root at the absolute path')
  expect(out.includes(`logs → ${path.join(absLedger, 'log.jsonl')} · decisions → ${path.join(absLedger, 'decisions.jsonl')}`), `the printed line names the real files (got ${JSON.stringify(out.split('\n').find((l) => l.includes('logs →')))})`)

  // each file key on its own, an absolute path inside the project: #685 — a config's ledger keys are ignored
  const abs2 = path.join(proj, 'abs2-ledger')
  fs.writeFileSync(cfgPath, JSON.stringify({ ...base, logFile: path.join(abs2, 'l.jsonl'), decisionsFile: path.join(abs2, 'd.jsonl'), stateFile: path.join(abs2, 's.json') }))
  const errWrite = process.stderr.write
  process.stderr.write = () => true
  try { await capture(() => runLint({ root: proj, audit: true, configPath: 'abs.config.json' })) } finally { process.stderr.write = errWrite }
  expect(!fs.existsSync(abs2) && fs.existsSync(path.join(proj, '.dna/log.jsonl')), 'logFile, decisionsFile and stateFile in a config are ignored (#685): nothing at their path, the ledger is .dna/')
  expect(!fs.existsSync(path.join(proj, abs2.slice(1))), 'and none of them leaks under the root')
  fs.rmSync(abs2, { recursive: true, force: true })

  // dna allow appends to the same ledger
  const abs3 = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-314-abs3-'))
  process.env.DNA_LEDGER_DIR = abs3
  let allowed
  try { allowed = await capture(() => runAllow({ everywhere: true, root: proj, axis: 'color', valueArg: '#123456', as: 'sample', why: 'test' })) } finally { delete process.env.DNA_LEDGER_DIR }
  expect(fs.existsSync(path.join(abs3, 'decisions.jsonl')) && !fs.existsSync(path.join(proj, abs3)), 'dna allow appends to the decisions file in the user\'s ledger directory, not a copy under the root')
  expect((allowed.ret?.message ?? '').includes(path.join(abs3, 'decisions.jsonl')), `and its message names that file (got ${JSON.stringify(allowed.ret?.message?.slice(0, 300))})`)
  fs.writeFileSync(path.join(proj, 'ds-lint.config.json'), JSON.stringify(base))
}
{
  const { out } = await capture(() => runLint({ root: proj, audit: true }))
  expect(/logs → \.dna\/log\.jsonl · decisions → \.dna\/decisions\.jsonl/.test(out), 'a relative (default) ledger prints exactly as before')
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
