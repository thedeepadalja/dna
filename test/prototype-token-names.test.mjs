#!/usr/bin/env node
/**
 * Issue #263 — a token may be NAMED like a member of Object.prototype.
 *
 * `--constructor`, `--toString`, `--hasOwnProperty` and `--__proto__` are valid custom
 * properties. Wherever dna used a plain `{}` as a map from token names, the first three
 * read back Object.prototype's own members for a name that was never stored — `dna start`
 * wrote `tier: undefined` into the identity for each of them — and assigning the fourth
 * set the object's prototype instead of a key: `--__proto__` lost its value and was
 * reported as an `unclassified-value` skip "with value {}".
 *
 * Every name-keyed map in core/ is now prototype-less (`nameKeyed`, core/custom-props.mjs)
 * or a `Map`. This runs the four names end to end: start → identity → parse → --force →
 * check → resolve → allow, and through the MCP preview.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runLint, runAllow, runResolve, computeIdentity, parseIdentityText, buildModel, loadConfig } from '../core/index.mjs'
import { nameKeyed } from '../core/custom-props.mjs'
import { identityDiff } from '../core/start.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
console.log('\nprototype-token-names (issue #263) — --constructor / --toString / --hasOwnProperty / --__proto__ are ordinary tokens')

const NAMES = ['constructor', 'toString', 'hasOwnProperty', '__proto__']
// (a computed key: written as a plain `__proto__:` in an object literal it would set the
// literal's prototype — the very trap this test is about)
const VALUE = { constructor: '#112233', toString: '#223344', hasOwnProperty: '#334455', ['__proto__']: '#445566' }
const TOKENS = [
  ':root {',
  ...NAMES.map((n) => `  --${n}: ${VALUE[n]};`),
  '  --text-constructor: var(--constructor);',  // an alias through one of the names
  '  --valueOf: 12px;',                         // a LENGTH token with such a name
  '  --isPrototypeOf: #667788;',                // declared, never used: a real ghost
  '  --plain: #778899;',
  '}',
  '.alt { --__proto__: #000000; --toString: #223344; }', // a redefinition, and a non-redefinition
  '',
].join('\n')
const USAGE = '.a { color: var(--text-constructor); background: var(--__proto__); border-color: var(--toString); outline-color: var(--hasOwnProperty); padding: var(--valueOf); fill: var(--plain); }\n'

function project(config = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-proto-names-'))
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['components'], tokenSources: ['styles/*.css'], ...config }))
  fs.mkdirSync(path.join(tmp, 'styles')); fs.mkdirSync(path.join(tmp, 'components'))
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), TOKENS)
  fs.writeFileSync(path.join(tmp, 'components/a.css'), USAGE)
  return tmp
}
const idText = (tmp) => fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')

// ── the map itself ──
{
  const m = nameKeyed()
  expect(NAMES.every((n) => m[n] === undefined && !(n in m)), '[map] a fresh name-keyed map holds none of the four names')
  for (const n of NAMES) m[n] = VALUE[n]
  expect(same(Object.keys(m), NAMES) && NAMES.every((n) => m[n] === VALUE[n]) && Object.getPrototypeOf(m) === null, '[map] all four are ordinary own keys with their values — __proto__ included')
  expect(same(Object.keys(JSON.parse(JSON.stringify(m))), NAMES), '[map] …and survive JSON')
}

const tmp = project()
// ── start ──
const { out: startOut, ret: started } = await capture(() => runStart({ root: tmp }))
const text = idText(tmp)
{
  expect(!/undefined/.test(text), `[start] the identity holds no "undefined" anywhere (got: ${JSON.stringify(text.split('\n').filter((l) => /undefined/.test(l)))})`)
  for (const n of NAMES) expect(new RegExp(`^  ${n}: \\{ value: "${n === '__proto__' ? '#000000' : VALUE[n]}"`, 'm').test(text), `[start] palette.${n} is written with its own declared value`)
  expect(/^  constructor: \{ value: "#112233", tier: primitive, /m.test(text), '[start] --constructor is a primitive because an alias points at it — a real tier, not "undefined"')
  expect(/^  text-constructor: \{ value: "var\(--constructor\)", tier: semantic, resolves: "#112233"/m.test(text), '[start] the alias resolves through --constructor')
  for (const n of ['toString', 'hasOwnProperty', '__proto__']) expect(!new RegExp(`^  ${n}: \\{[^}]*tier:`, 'm').test(text), `[start] palette.${n} carries no tier field`)
  expect(/^    valueOf: \{ value: "12px"/m.test(text), '[start] a length token named like a prototype member is a declaredScale entry')
  expect(started.skipped == null && !/unclassified-value|skipped/.test(startOut), `[start] nothing is skipped — --__proto__ is not an unclassified value "{}" (got ${JSON.stringify(started.skipped)})`)
  expect(/palette: 7 declared \+ 0 observed/.test(startOut), '[start] the summary counts all seven declared colours')
  // the redefinition report sees the name too
  expect(same((started.redefinedTokens || []).map((t) => t.name), ['__proto__']) && started.redefinedTokens[0].value === '#000000' && started.redefinedTokens[0].others[0].value === '#445566', `[start] --__proto__ declared twice is reported as redefined, with both values (got ${JSON.stringify(started.redefinedTokens)})`)
}
// ── identity → parse ──
{
  const idy = parseIdentityText(text)
  expect(same(Object.keys(idy.palette), [...NAMES, 'text-constructor', 'isPrototypeOf', 'plain']), `[parse] the reader returns exactly the written palette names (got ${JSON.stringify(Object.keys(idy.palette))})`)
  expect(NAMES.every((n) => idy.palette[n]?.value === (n === '__proto__' ? '#000000' : VALUE[n])), '[parse] each with its value')
  expect(idy.palette.valueOf === undefined && idy.palette.propertyIsEnumerable === undefined && !('toLocaleString' in idy.palette), '[parse] a name that is NOT in the file is absent, whatever Object.prototype has')
  expect(idy.duplicateKeys.length === 0, '[parse] none is mistaken for a duplicate key')
  const draft = await computeIdentity({ root: tmp, force: true })
  const structured = Object.fromEntries(draft.structured.palette.map((p) => [p.name, p]))
  expect(NAMES.every((n) => draft.structured.palette.some((p) => p.name === n && p.declared)) && draft.structured.palette.find((p) => p.name === 'toString').tier === undefined && draft.structured.palette.find((p) => p.name === 'constructor').tier === 'primitive', `[parse] the structured draft carries real tiers only (got ${JSON.stringify(draft.structured.palette.map((p) => [p.name, p.tier ?? null]))})`)
  void structured
}
// ── --force ──
{
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  expect(idText(tmp) === text && /identity unchanged/.test(out), '[force] a re-extraction reproduces the file byte for byte')
  // a real change to one of the names is diffed by name
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), TOKENS.replace('--hasOwnProperty: #334455', '--hasOwnProperty: #aa4455').replace('  --plain: #778899;\n', ''))
  const { out: changed } = await capture(() => runStart({ root: tmp, force: true }))
  expect(/~ hasOwnProperty: value #334455 → #aa4455/.test(changed) && /- plain: #778899/.test(changed), `[force] a changed and a removed entry are named (got ${JSON.stringify(changed.split('\n').filter((l) => /^\s+[~+-] /.test(l)))})`)
  expect(!/[~+-] (constructor|toString|__proto__):/.test(changed), '[force] the untouched names are not reported as added, removed or changed')
  // the differ on its own: an entry appearing/disappearing under each name
  for (const n of NAMES) {
    const withIt = `palette:\n  ${n}: { value: "#010203", from: code, at: 2026-01-01 }\nscales:\n  type:\n`
    const without = 'palette:\nscales:\n  type:\n'
    const add = identityDiff(without, withIt).axes.palette, del = identityDiff(withIt, without).axes.palette, none = identityDiff(without, without).axes.palette
    expect(add.added.length === 1 && add.added[0].name === n && del.removed.length === 1 && del.removed[0].name === n && none.added.length + none.removed.length === 0, `[force] the diff sees palette.${n} added and removed (and nothing when it is in neither file)`)
  }
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), TOKENS)
  await capture(() => runStart({ root: tmp, force: true }))
}
// ── check ──
{
  const model = await buildModel(loadConfig(tmp), tmp)
  expect(NAMES.every((n) => model.varDefs.has(n) && model.colorTokens.has(n)), '[check] the model knows all four as custom properties and colour tokens')
  const { ret } = await capture(() => runLint({ root: tmp, audit: true }))
  const ghosts = ret.warnings.filter((w) => w.rule === 'ghost-tokens').map((w) => w.value)
  expect(ret.errors.length === 0 && same(ghosts, ['--isPrototypeOf']), `[check] no error; ghost-tokens reports exactly the one unused token (got errors ${JSON.stringify(ret.errors.map((e) => e.value))}, ghosts ${JSON.stringify(ghosts)})`)
  // an OBJECT-form ghost-tokens allow list does not "allow" a name it does not list
  const tmp2 = project({ rules: { 'ghost-tokens': { severity: 'warn', allow: { plain: 'kept for the next release' } } } })
  fs.writeFileSync(path.join(tmp2, 'components/a.css'), '.a { color: var(--plain); }\n') // nothing uses the four names here
  await capture(() => runStart({ root: tmp2 }))
  const { ret: lint2 } = await capture(() => runLint({ root: tmp2, audit: true }))
  const ghosts2 = lint2.warnings.filter((w) => w.rule === 'ghost-tokens').map((w) => w.value)
  for (const n of ['toString', 'hasOwnProperty', '__proto__', 'valueOf', 'isPrototypeOf']) expect(ghosts2.includes(`--${n}`), `[check] an unused --${n} is a ghost token — an allow list that does not name it does not hide it`)
  fs.rmSync(tmp2, { recursive: true, force: true })
  // prefer-semantic: the suggestion is looked up by name in the identity palette
  const tmp3 = project({ rules: { 'prefer-semantic': { severity: 'warn' } } })
  fs.writeFileSync(path.join(tmp3, 'components/a.css'), '.a { color: var(--constructor); background: var(--toString); }\n.b { color: var(--text-constructor); }\n')
  await capture(() => runStart({ root: tmp3 }))
  const { ret: lint3 } = await capture(() => runLint({ root: tmp3, audit: true }))
  const ps = lint3.warnings.filter((w) => w.rule === 'prefer-semantic').map((w) => w.value)
  expect(same(ps, ['color: var(--constructor) → use text-constructor']), `[check] prefer-semantic fires for the primitive --constructor (with its semantic), not for the untiered --toString (got ${JSON.stringify(ps)})`)
  fs.rmSync(tmp3, { recursive: true, force: true })
}
// ── resolve ──
for (const n of NAMES) {
  const r = await runResolve({ root: tmp, value: n === '__proto__' ? '#000000' : VALUE[n] })
  expect(r.status === 'resolved' && r.matches.some((m) => m.axis === 'color' && m.token === n), `[resolve] ${n === '__proto__' ? '#000000' : VALUE[n]} resolves to ${n} (got ${JSON.stringify(r.matches)})`)
}
// ── allow: the names as --as keys on every axis, and the clash test is by own key ──
{
  const before = idText(tmp)
  const clash = await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: '#abcdef', as: 'constructor', why: 't' })
  expect(clash.code === 1 && /palette already has an entry named "constructor" with a different value \(#112233\)/.test(clash.message) && idText(tmp) === before, '[allow] --as constructor is refused because the palette HAS that entry, naming its value')
  const fresh = await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: '#abcdef', as: 'propertyIsEnumerable', why: 't' })
  expect(fresh.code === 0 && parseIdentityText(idText(tmp)).palette.propertyIsEnumerable?.value === '#abcdef', `[allow] a prototype-member name the palette does not hold is free to use (got ${fresh.message.split('\n')[0]})`)
  for (const [axis, valueArg, block, n] of [['type', '18', 'typeEntries', '__proto__'], ['radius', '6', 'radiusEntries', 'constructor'], ['spacing', '20', 'spacingScaleAdopted', 'toString'], ['type', '19', 'typeEntries', 'hasOwnProperty'], ['radius', '7', 'radiusEntries', '__proto__'], ['spacing', '24', 'spacingScaleAdopted', '__proto__']]) {
    const r = await runAllow({ everywhere: true, root: tmp, axis, valueArg, as: n, why: 't' })
    const idy = parseIdentityText(idText(tmp))
    expect(r.code === 0 && Number(idy[block][n]?.value) === Number(valueArg) && idy[block][n].from === 'dna allow', `[allow] ${axis} --as ${n}: written and read back (got ${r.message.split('\n')[0]})`)
  }
  {
    const idy = parseIdentityText(idText(tmp))
    expect(idy.radius.__proto__ === 7 && idy.radius.constructor === 6 && idy.type.__proto__ === 18 && idy.radius.toString === undefined && idy.type.valueOf === undefined, `[allow] the px maps hold exactly the adopted names (got radius ${JSON.stringify(idy.radius)}, type ${JSON.stringify(idy.type)})`)
  }
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  const idy = parseIdentityText(idText(tmp))
  expect(idy.typeEntries.__proto__?.from === 'dna allow' && idy.radiusEntries.constructor?.from === 'dna allow' && idy.spacingScaleAdopted.toString?.from === 'dna allow' && idy.palette.propertyIsEnumerable?.from === 'dna allow', '[allow] every adopted entry survives --force under its name')
  expect(!/[-] (__proto__|constructor|toString|hasOwnProperty|propertyIsEnumerable):/.test(out), '[allow] …and --force reports none of them removed')
  const model = await buildModel(loadConfig(tmp), tmp)
  expect(model.fontNameByPx.get(18) === '__proto__' && model.radiusNameByPx.get(6) === 'constructor' && model.radiusNameByPx.get(7) === '__proto__' && model.spacingNameByPx.get(20) === 'toString', '[allow] the model names the adopted steps')
}
// ── MCP preview ──
{
  const tools = {}
  startToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root: tmp }))
  const payload = JSON.parse((await tools.dna_start_preview({ force: true, cwd: tmp })).content[0].text)
  expect(NAMES.every((n) => payload.palette.some((p) => p.name === n)) && !JSON.stringify(payload).includes('"tier":"undefined"') && !/tier: undefined/.test(payload.identityContent), '[mcp] dna_start_preview carries all four names, with no invented tier')
}
fs.rmSync(tmp, { recursive: true, force: true })

console.log(failures ? `\n✗ prototype-token-names: ${failures} failure(s)\n` : '\n✓ prototype-token-names: all checks passed\n')
process.exit(failures ? 1 : 0)
