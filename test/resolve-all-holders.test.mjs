#!/usr/bin/env node
/**
 * Issue #408 — `dna resolve <px>` (and MCP `dna_resolve`) named only the FIRST token holding a
 * size on the type and radius axes (`fontNameByPx` / `radiusNameByPx` are one-name maps), while
 * a colour has named every holder since #314. Now every holder of a size is named, sorted by
 * name (code unit, as the colour holders are), one line each under its axis, with the same "N
 * tokens hold this value" note. The same gap on the other name lookups is closed the same way:
 * spacing (two adopted steps, or two DTCG spacing tokens, at one size), a font family held by
 * two `fonts` entries, and the `prefer-token-class` / `builtin-type-size` messages that print
 * "use <token>" (they used the same one-name maps).
 *
 * A size held by one token per axis is answered exactly as before (byte for byte).
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runLint, runResolve, runStart, formatResolve } from '../core/index.mjs'
import { resolveToolGroup } from '../mcp/tools/resolve-tools.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const BIN = fileURLToPath(new URL('../bin/dna.mjs', import.meta.url))
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = JSON.stringify
async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
function bin(root, value) {
  try { return execFileSync('node', [BIN, 'resolve', value], { cwd: root, encoding: 'utf8' }) } catch (e) { return (e.stdout || '') + (e.stderr || '') }
}

console.log('\n#408 — dna resolve names every token holding a size, on every axis')

// The entries are listed OUT of name order, with an uppercase name among lowercase ones, so the
// expected order is only reached by a real code-unit sort (not by the file's order).
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-408-'))
w(root, '.dna/identity.yaml', `palette:
  primary: { value: "#0F172A", from: code }
scales:
  type:
    zeta: { value: "16", from: code }
    lead: { value: "16", from: code }
    Alpha: { value: "16", from: code }
    caption: { value: "12", from: code }
    sm-b: { value: "14", from: code }
    sm-a: { value: "14", from: code }
    t6: { value: "20", from: code }
    t5: { value: "20", from: code }
    t4: { value: "20", from: code }
    t3: { value: "20", from: code }
    t2: { value: "20", from: code }
    t1: { value: "20", from: code }
  radius:
    zz: { value: "8", from: code }
    aa: { value: "8", from: code }
    Ab: { value: "8", from: code }
    solo: { value: "4", from: code }
  spacingScale: [4, 8, 14, 20, 24, 30]
  spacingScaleAdopted:
    pad: { value: "14", from: code }
    gutter: { value: "14", from: code }
    edge: { value: "20", from: code }
    step-24: { value: "24", from: code }
fonts:
  zeta-sans: { value: "Alpha Sans", from: code }
  alpha-sans: { value: "Alpha Sans", from: code }
  beta-mono: { value: "Beta Mono", from: code }
families:
  allowed: []
`)
const SCREEN_PATH = 'src/App.tsx' // generic-ok: test fixture path, matches DEFAULT_CONFIG.includePaths' 'src'
w(root, SCREEN_PATH, `export const A = () => (
  <div className="text-[16px] text-[20px] text-[12px] text-[14px] text-sm rounded-[8px] rounded-[4px] p-[14px] p-[20px]" />
)
`)

const tokens = (r, axis) => r.matches.filter((m) => m.axis === axis).map((m) => m.token)

// ── type ─────────────────────────────────────────────────────────────────────────
{
  const r = await runResolve({ root, value: '16px' })
  expect(J(tokens(r, 'type')) === J(['Alpha', 'lead', 'zeta']), `[type] 16px names all three type holders, sorted by code unit, not the file's order (got ${J(tokens(r, 'type'))})`)
  expect(r.matches.every((m) => m.axis === 'type'), '[type] 16px is on no other axis here')
  const text = formatResolve(r)
  expect(text === `✓ '16px' resolves to:\n    type     Alpha\n    type     lead\n    type     zeta\n  (3 tokens hold this value — use the one that fits the role you're setting)`, `[type] the printed answer is one line per holder and the colour answer's note (got ${J(text)})`)
  expect(bin(root, '16px').trimEnd() === text, '[type] the dna resolve binary prints that same answer')
}

// ── radius, with the spacing step it shares the size with ───────────────────────
{
  const r = await runResolve({ root, value: '8px' })
  expect(J(tokens(r, 'radius')) === J(['Ab', 'aa', 'zz']), `[radius] 8px names all three radius holders, sorted (uppercase first) (got ${J(tokens(r, 'radius'))})`)
  expect(J(r.matches.filter((m) => m.axis === 'spacing')) === J([{ axis: 'spacing', token: null }]), '[radius] the unnamed spacing step is still one unnamed match')
  const text = formatResolve(r)
  expect(text.includes('    radius   Ab\n    radius   aa\n    radius   zz\n    spacing  (on the spacing scale — 8px)\n') && text.includes('(3 tokens and the spacing scale, across 2 axes, hold this value'), `[radius] the note counts tokens, and the unnamed step as the scale (got ${J(text)})`)
}

// ── a size held by ONE token per axis: byte for byte as before ──────────────────
{
  expect(formatResolve(await runResolve({ root, value: '12px' })) === `✓ '12px' resolves to:\n    type     caption`, '[single] one type holder: the answer is what it always was')
  expect(formatResolve(await runResolve({ root, value: '4px' })) === `✓ '4px' resolves to:\n    radius   solo\n    spacing  (on the spacing scale — 4px)\n  (matches 2 axes — use the one for the property you're setting)`, '[single] one radius holder plus the scale: "matches 2 axes", as before')
  expect(formatResolve(await runResolve({ root, value: '20px' })).startsWith(`✓ '20px' resolves to:\n    type     t1`), '[single] 20px type holders are listed t1.. in order')
  expect(formatResolve(await runResolve({ root, value: '30px' })) === `✓ '30px' resolves to:\n    spacing  (on the spacing scale — 30px)`, '[single] an unnamed spacing step alone: unchanged')
}

// ── spacing: every name a step has ──────────────────────────────────────────────
{
  const r = await runResolve({ root, value: '14px' })
  expect(J(tokens(r, 'spacing')) === J(['gutter', 'pad']), `[spacing] two adopted steps at 14px are both named, sorted (got ${J(tokens(r, 'spacing'))})`)
  expect(J(tokens(r, 'type')) === J(['sm-a', 'sm-b']), '[spacing] and the type holders at the same size too')
  const one = await runResolve({ root, value: '24px' })
  expect(J(one.matches) === J([{ axis: 'spacing', token: null }]), '[spacing] the generated step-<px> label is still not a name (24px stays unnamed)')
  expect(J((await runResolve({ root, value: '-14px' })).matches.filter((m) => m.axis === 'spacing').map((m) => m.token)) === J(['gutter', 'pad']), '[spacing] a negative length reads the step by magnitude, every name')
  expect(J((await runResolve({ root, value: '20px' })).matches.filter((m) => m.axis === 'spacing').map((m) => m.token)) === J(['edge']), '[spacing] one adopted name: just that name')
}

// ── a font family held by two entries ───────────────────────────────────────────
{
  const r = await runResolve({ root, value: 'Alpha Sans' })
  expect(J(tokens(r, 'font')) === J(['alpha-sans', 'zeta-sans']), `[font] both entries holding the family are named, sorted (got ${J(tokens(r, 'font'))})`)
  expect(J(tokens(await runResolve({ root, value: '"beta MONO"' }), 'font')) === J(['beta-mono']), '[font] one holder: that entry')
}

// ── MCP: the same answer ────────────────────────────────────────────────────────
{
  const srv = { tools: {}, tool(n, _d, _s, h) { this.tools[n] = h } }
  resolveToolGroup.register(srv, async () => ({ root }))
  let same = true
  for (const v of ['16px', '8px', '14px', '12px', '4px', '24px', '-14px', 'Alpha Sans']) {
    const payload = JSON.parse((await srv.tools.dna_resolve({ value: v, cwd: root })).content[0].text)
    const lib = await runResolve({ root, value: v })
    if (J(payload.matches) !== J(lib.matches)) { same = false; console.log(`  ✗ ${v}: MCP ${J(payload.matches)} vs library ${J(lib.matches)}`) }
  }
  expect(same, '[mcp] dna_resolve returns exactly the matches dna resolve builds, every holder, same order, on every axis')
  const sixteen = JSON.parse((await srv.tools.dna_resolve({ value: '16px', cwd: root })).content[0].text)
  expect(J(sixteen.matches.map((m) => m.token)) === J(['Alpha', 'lead', 'zeta']), '[mcp] 16px lists Alpha, lead and zeta')
}

// ── prefer-token-class / builtin-type-size name the same holders ────────────────
{
  const { ret } = await capture(() => runLint({ root, audit: true }))
  const msgs = [...ret.errors, ...ret.warnings].filter((f) => f.rule === 'prefer-token-class' || f.rule === 'builtin-type-size').map((f) => f.value)
  const find = (p) => msgs.find((m) => m.startsWith(p))
  expect(find('text-[16px]') === 'text-[16px] → use one of your type tokens ("Alpha", "lead", "zeta") instead of the arbitrary class', `[message] type: several holders listed in resolve's order (got ${J(find('text-[16px]'))})`)
  expect(find('text-[20px]') === 'text-[20px] → use one of your type tokens ("t1", "t2", "t3", "t4", "t5" … and 1 more) instead of the arbitrary class', `[message] type: the list is capped at five and counts the rest (got ${J(find('text-[20px]'))})`)
  expect(find('text-[12px]') === 'text-[12px] → use the "caption" type token instead of the arbitrary class', '[message] type: one holder keeps the original wording byte for byte')
  expect(find('rounded-[8px]') === 'rounded-[8px] → use one of your radius tokens ("Ab", "aa", "zz") instead of the arbitrary class', `[message] radius: several holders listed (got ${J(find('rounded-[8px]'))})`)
  expect(find('rounded-[4px]') === 'rounded-[4px] → use the "solo" radius token instead of the arbitrary class', '[message] radius: one holder keeps the original wording')
  expect(find('p-[14px]') === 'p-[14px] → use one of your 14px spacing steps ("gutter", "pad") instead of the arbitrary class', `[message] spacing: several names listed (got ${J(find('p-[14px]'))})`)
  expect(find('p-[20px]') === 'p-[20px] → use your "edge" spacing step (20px) instead of the arbitrary class', '[message] spacing: one name keeps the original wording')
  expect(find('text-sm') === 'text-sm (Tailwind default 14px) bypasses your type scale — use one of your type tokens ("sm-a", "sm-b") instead', `[message] builtin-type-size: several holders listed (got ${J(find('text-sm'))})`)
}

// ── spacing tokens from a W3C design token file (#328): two tokens at one size ───
{
  const dt = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-408-dtcg-'))
  w(dt, 'ds-lint.config.json', J({ includePaths: ['web'], tokenSources: ['tokens.json'] }))
  w(dt, 'web/ok.css', '.ok { padding: 16px; }\n')
  // listed out of name order again: `md` first, `base` after it
  w(dt, 'tokens.json', J({ spacing: { $type: 'dimension', md: { $value: '16px' }, base: { $value: '16px' }, lg: { $value: '24px' } } }))
  const orig = console.log; console.log = () => {}
  try { await runStart({ root: dt, yes: true }) } finally { console.log = orig }
  const r = await runResolve({ root: dt, value: '16px' })
  expect(J(tokens(r, 'spacing')) === J(['spacing-base', 'spacing-md']), `[dtcg] two spacing tokens at 16px are both named, sorted (got ${J(tokens(r, 'spacing'))})`)
  expect(J(tokens(await runResolve({ root: dt, value: '24px' }), 'spacing')) === J(['spacing-lg']), '[dtcg] one spacing token: that name')
  fs.rmSync(dt, { recursive: true, force: true })
}

// ── #425: an adopted step and a DTCG spacing token with the SAME name at one size: named once ───
{
  const dt = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-425-dup-'))
  w(dt, 'ds-lint.config.json', J({ includePaths: ['web'], tokenSources: ['tokens.json'] }))
  w(dt, 'web/ok.css', '.ok { padding: 16px; }\n')
  w(dt, 'tokens.json', J({ spacing: { $type: 'dimension', base: { $value: '16px' }, md: { $value: '16px' } } }))
  const orig = console.log; console.log = () => {}
  try { await runStart({ root: dt, yes: true }) } finally { console.log = orig }
  // a hand-adopted step named like the DTCG token (`spacing-base`) at the same size
  const idPath = path.join(dt, '.dna', 'identity.yaml')
  const yaml = fs.readFileSync(idPath, 'utf8')
  const adopted = '  spacingScaleAdopted:\n    spacing-base: { value: "16", from: code }\n'
  fs.writeFileSync(idPath, /^ {2}spacingScaleAdopted:\n/m.test(yaml) ? yaml.replace(/^ {2}spacingScaleAdopted:\n/m, adopted) : yaml.replace(/^ {2}spacingScale:.*\n/m, (m) => m + adopted))
  expect(/spacingScaleAdopted:\n {4}spacing-base:/.test(fs.readFileSync(idPath, 'utf8')), '[dedupe] the fixture holds an adopted step named spacing-base')
  const r = await runResolve({ root: dt, value: '16px' })
  expect(J(tokens(r, 'spacing')) === J(['spacing-base', 'spacing-md']), `[dedupe] the same name from an adopted step and a DTCG token at 16px is listed once (got ${J(tokens(r, 'spacing'))})`)
  fs.rmSync(dt, { recursive: true, force: true })
}

fs.rmSync(root, { recursive: true, force: true })
console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
