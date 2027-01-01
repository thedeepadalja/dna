#!/usr/bin/env node
/**
 * Issue #666 — a path for a spec value that is not a token: the nearest token (with its distance)
 * or a recorded exception (`dna allow <axis> <value> --why "<reason>"`).
 *
 *   - `dna resolve` / `dna_resolve`: a not-a-token colour or length names the closest tokens
 *     (even outside the near threshold, marked "not near") and the exact allow command;
 *   - the value in the command is quoted for a shell — a quote or `$` never becomes an injection;
 *   - `dna check`: the line of an off-system colour / length / radius ends with the same option;
 *   - the agent block says: prefer the nearest token, record a deliberate value, never swap a
 *     semantic colour.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runResolve, formatResolve, runLint } from '../core/index.mjs'
import { allowCommand, shellQuote } from '../core/near-match.mjs'
import { agentInstructionsBlock } from '../core/agent-instructions.mjs'
import { resolveToolGroup } from '../mcp/tools/resolve-tools.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
async function quiet(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  try { return { ret: await fn(), out } } finally { console.log = orig }
}
console.log('\nspec-value-path (issue #666) — the nearest token, or a recorded exception')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-spec-path-'))
w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['ui'], tokenSources: [] }))
w(root, '.dna/identity.yaml', [
  'palette:',
  '  error: { value: "#d32f2f" }',
  '  ink: { value: "#111111" }',
  'scales:',
  '  type:',
  '    body: { value: 14 }',
  '  spacingScale: [4, 8, 12, 16]',
  '',
].join('\n'))

// ── resolve: a colour ─────────────────────────────────────────────────────────────────
{
  const r = await runResolve({ root, value: '#dc4a45' })
  expect(r.status === 'not-a-token' && r.closest?.color?.matches?.[0]?.token === 'error' && typeof r.closest.color.matches[0].deltaE === 'number', `[colour] the closest token and its distance are returned although outside the threshold (got ${JSON.stringify(r.closest)})`)
  expect(r.allow?.[0]?.axis === 'color' && r.allow[0].command === `dna allow color '#dc4a45' --as "<name>" --why "<reason>"`, `[colour] the exact allow command (got ${JSON.stringify(r.allow)})`)
  const text = formatResolve(r)
  expect(/closest token[^\n]*\(not near\): error, ΔE \d/.test(text) && text.includes(`    dna allow color '#dc4a45' --as "<name>" --why "<reason>"`), `[colour] printed: the closest token with ΔE, then the command (got ${text})`)
  const near = await runResolve({ root, value: '#d32f30' })
  expect(near.near.color.matches.length === 1 && !near.closest, `[colour] a token within the threshold is the near answer, not repeated as "closest" (got ${JSON.stringify(near.closest)})`)
  const exact = await runResolve({ root, value: '#d32f2f' })
  expect(exact.status === 'resolved' && !exact.allow && !exact.closest, '[colour] an exact match carries neither')
}

// ── resolve: a length ─────────────────────────────────────────────────────────────────
{
  const r = await runResolve({ root, value: '100px' })
  expect(r.closest?.spacing?.steps?.[0]?.px === 16 && r.closest.spacing.steps[0].distance === 84 && r.closest.type?.steps?.[0]?.tokens?.[0] === 'body', `[length] the closest spacing and type steps, with their px distance (got ${JSON.stringify(r.closest)})`)
  expect(r.allow.map((a) => a.command).join('|') === 'dna allow spacing 100 --why "<reason>"|dna allow type 100 --why "<reason>"|dna allow radius 100 --as "<name>" --why "<reason>"', `[length] one allow command per axis (got ${JSON.stringify(r.allow)})`)
  expect(formatResolve(r).includes('closest spacing step') && formatResolve(r).includes('84px away'), '[length] printed with the distance')
  const near = await runResolve({ root, value: '13px' })
  expect(!near.closest, '[length] 13px has a near step; nothing "closest" is added')
}

// ── safe quoting ──────────────────────────────────────────────────────────────────────
{
  const evil = `it's $(touch pwned) \`id\` "q";\\`
  expect(shellQuote(evil) === `'it'\\''s $(touch pwned) \`id\` "q";\\'`, `[quote] a quote is closed, escaped and reopened (got ${shellQuote(evil)})`)
  const cmd = allowCommand('font', "Evil'; touch pwned; '")
  // the shell reads the command back as the words dna allow font <the value> --why <reason>
  const out = execFileSync('sh', ['-c', `set -- ${cmd.replace(/^dna /, '')}; printf '%s\\n' "$@"`], { encoding: 'utf8', cwd: root }).split('\n')
  expect(out[1] === 'font' && out[2] === "Evil'; touch pwned; '" && !fs.existsSync(path.join(root, 'pwned')), `[quote] a shell reads a hostile family back as ONE word, nothing runs (got ${JSON.stringify(out)})`)
  expect(allowCommand('color', 'red\nrm -rf') === null && allowCommand('color', 'a‮b') === null && allowCommand('font', 'x'.repeat(201)) === null, '[quote] a control or bidi character, or a very long value: no command, rather than a wrong one')
  expect(allowCommand('spacing', 'NaN') === null && allowCommand('spacing', -13) === 'dna allow spacing 13 --why "<reason>"', '[quote] a length is the plain positive number')
  const r = await runResolve({ root, value: `rgb(1,2,3)` })
  expect(r.allow[0].command === `dna allow color 'rgb(1,2,3)' --as "<name>" --why "<reason>"`, '[quote] parentheses and commas are quoted')
}

// ── dna check: the line ends with the option ──────────────────────────────────────────
{
  w(root, 'ui/a.css', '.a { color: #dc4a45; font-size: 17px; border-radius: 7px; }\n')
  const { ret, out } = await quiet(() => runLint({ root, audit: true }))
  const line = out.split('\n').find((l) => l.includes('color: #dc4a45')) ?? ''
  expect(line.endsWith(`(or dna allow color '#dc4a45' --as "<name>" --why "<reason>")`), `[check] an off-system colour: the line ends with the allow command (got ${line})`)
  expect(line.length < 200, `[check] ...and stays short (${line.length} characters)`)
  const type = out.split('\n').find((l) => l.includes('font-size: 17px')) ?? ''
  expect(type.includes('or dna allow type 17 --why "<reason>")'), `[check] an off-scale type size (got ${type})`)
  const rad = out.split('\n').find((l) => l.includes('border-radius: 7px')) ?? ''
  expect(rad.includes('or dna allow radius 7 --as "<name>" --why "<reason>")'), `[check] an off-scale radius (got ${rad})`)
  const f = [...ret.errors, ...ret.warnings].find((x) => x.value === 'color: #dc4a45')
  expect(f && f.value === 'color: #dc4a45', '[check] the finding value (data, the ledger key) is unchanged')
}

// ── a family colour (the TL-205 case: text-red-600 turned grey to pass) ───────────────
{
  w(root, 'ui/F.tsx', 'export const F = () => <p className="text-red-600" />\n')
  const { out } = await quiet(() => runLint({ root, audit: true }))
  const line = out.split('\n').find((l) => l.includes('text-red-600')) ?? ''
  expect(line.includes('color-family-allowlist') && line.endsWith('(or dna allow family red --why "<reason>" — allows every red-* shade)'), `[family] the line ends with the command that allows the family, by its own name, without the shade (got ${line})`)
  expect(allowCommand('family', 'red-600') === null && allowCommand('family', "red'; id") === null, '[family] a name that is not a bare family gets no command')
}

// ── a colour far from every token: no "closest" (it would point the wrong way) ───────
{
  const far = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-spec-far-'))
  w(far, '.dna/identity.yaml', ['palette:', '  blue-dark: { value: "#1e3a8a" }', '  grey: { value: "#6b7280" }', ''].join('\n'))
  const r = await runResolve({ root: far, value: '#b91c1c' })
  const text = formatResolve(r)
  expect(r.status === 'not-a-token' && !r.closest && r.allow?.[0]?.axis === 'color', `[far] an error red against a blue/grey palette lists no closest colour, and still has the command (got ${JSON.stringify(r.closest)})`)
  expect(text.includes('nothing close in the identity — if this value is deliberate, record it:') && !text.includes('prefer a token above') && !text.includes('blue-dark'), `[far] says "nothing close" and never "prefer a token above" (got ${text})`)
  const near = formatResolve(await runResolve({ root, value: '#dc4a45' }))
  expect(near.includes('prefer a token above'), '[far] "prefer a token above" stays when a closest token is listed')
  fs.rmSync(far, { recursive: true, force: true })
}

// ── the suggested command, placeholders and all, run through sh ───────────────────────
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-spec-sh-'))
  fs.writeFileSync(path.join(dir, 'name'), 'keep me')
  const cmds = [allowCommand('color', '#dc4a45'), allowCommand('radius', 7), allowCommand('spacing', 13), allowCommand('family', 'red')]
  for (const c of cmds) execFileSync('sh', ['-c', `dna() { :; }; ${c}`], { cwd: dir })
  const files = fs.readdirSync(dir).sort()
  expect(files.join(',') === 'name' && fs.readFileSync(path.join(dir, 'name'), 'utf8') === 'keep me', `[sh] the literal commands create no file and truncate none, with a file called name present (got ${JSON.stringify(files)})`)
  expect(allowCommand('color', '#dc4a45').includes('--as "<name>"'), '[sh] --as "<name>" is quoted')
  fs.rmSync(dir, { recursive: true, force: true })
}

// ── the agent block ───────────────────────────────────────────────────────────────────
{
  const b = agentInstructionsBlock()
  const flat = b.replace(/'?,?\n\s*/g, ' ').replace(/\s+/g, ' ')
  expect(flat.includes('prefer the nearest token it names') && flat.includes('dna allow <axis> <value> --why "<reason>"') && flat.includes('say so in the commit') && flat.includes('Never swap a semantic colour (error, success) for an unrelated one just to pass the check'), `[block] prefer the nearest, record a deliberate value, never swap a semantic colour (got ${flat.slice(0, 900)})`)
}

// ── MCP ───────────────────────────────────────────────────────────────────────────────
{
  const tools = {}
  resolveToolGroup.register({ tool: (name, _d, _s, h) => { tools[name] = h } }, async () => ({ root }))
  const p = JSON.parse((await tools.dna_resolve({ value: '#dc4a45', cwd: root })).content[0].text)
  const lib = await runResolve({ root, value: '#dc4a45' })
  expect(JSON.stringify(p.closest) === JSON.stringify(lib.closest) && JSON.stringify(p.allow) === JSON.stringify(lib.allow) && p.allow[0].command.startsWith('dna allow color'), `[mcp] dna_resolve carries "closest" and "allow", the same as dna resolve (got ${JSON.stringify(p.allow)})`)
  const e = JSON.parse((await tools.dna_resolve({ value: '#d32f2f', cwd: root })).content[0].text)
  expect(!('allow' in e) && !('closest' in e), '[mcp] an exact match carries neither')
}

fs.rmSync(root, { recursive: true, force: true })
console.log(failures ? `\n✗ spec-value-path: ${failures} failure(s)\n` : '\n✓ spec-value-path: all checks passed\n')
process.exit(failures ? 1 : 0)
