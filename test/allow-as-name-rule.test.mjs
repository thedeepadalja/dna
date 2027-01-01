#!/usr/bin/env node
/**
 * Issue #263 — `dna allow --as <name>` uses the ONE token-name rule.
 *
 * `dna allow` had its own (`/^[a-z][a-z0-9-]*$/i`), so `--as my_token` was refused although
 * `dna start` writes `my_token:` for a declared `--my_token` (#262) — a name the identity
 * already held could not be adopted under itself. The rule is now core/custom-props.mjs's,
 * plus one refusal of its own (a leading `-`, which is a mistyped flag far more often than
 * a name), and the text about to be written is read back through the identity's own
 * parser before it is written.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runAllow, runLint, parseIdentityText } from '../core/index.mjs'
import { customPropName } from '../core/custom-props.mjs'
import { unreadableKey } from '../core/allow.mjs'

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
console.log('\nallow-as-name-rule (issue #263) — --as takes the names dna start writes, and nothing the reader cannot read back')

function project() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-allow-as-'))
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['components'], tokenSources: ['styles/*.css'] }))
  fs.mkdirSync(path.join(tmp, 'styles')); fs.mkdirSync(path.join(tmp, 'components'))
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), ':root { --my_token: #123456; --9lives: #234567; --Upper: #345678; --héllo: #456789; }\n')
  fs.writeFileSync(path.join(tmp, 'components/a.css'), '.a { color: var(--my_token); background: var(--9lives); fill: var(--Upper); stroke: var(--héllo); }\n')
  return tmp
}
const idText = (tmp) => fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
const AXES = [['color', (i) => `#a0b0c${i}`, 'palette', 'palette.'], ['type', (i) => String(31 + i), 'typeEntries', 'scales.type.'], ['radius', (i) => String(21 + i), 'radiusEntries', 'scales.radius.'], ['spacing', (i) => String(104 + 4 * i), 'spacingScaleAdopted', 'scales.spacingScaleAdopted.']]

// ── names dna start writes are names --as takes, on every axis ──
const ACCEPTED = ['my_token2', 'x_y', '_priv', '9lives2', '0', 'Upper2', 'héllo2', '日本', 'a-b', 'constructor']
{
  const tmp = project()
  await capture(() => runStart({ root: tmp }))
  // the premise: dna start wrote these keys itself
  const started = parseIdentityText(idText(tmp))
  expect(['my_token', '9lives', 'Upper', 'héllo'].every((n) => started.palette[n]), `[premise] dna start writes my_token / 9lives / Upper / héllo as palette keys (got ${JSON.stringify(Object.keys(started.palette))})`)
  // the reported case: re-adopting a declared name under itself
  const own = await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: '#123456', as: 'my_token', why: 'brand ink' })
  expect(own.code === 0 && parseIdentityText(idText(tmp)).palette.my_token?.from === 'dna allow', `[repro] \`dna allow color #123456 --as my_token\` adopts the entry dna start wrote under that name (got ${own.message.split('\n')[0]})`)
  let i = 0
  for (const name of ACCEPTED) {
    expect(customPropName(`--${name}`) === name, `[accepted] "${name}" is a token name under the shared rule`)
    for (const [axis, valueOf, block, prefix] of AXES) {
      const value = valueOf(i % 10)
      const r = await runAllow({ everywhere: true, root: tmp, axis, valueArg: axis === 'color' ? `${value}${Math.floor(i / 10)}${i % 10}`.slice(0, 7) : String(Number(value) + 40 * Math.floor(i / 10)), as: name, why: 'because' })
      const idy = parseIdentityText(idText(tmp))
      expect(r.code === 0 && idy[block][name]?.from === 'dna allow' && Object.hasOwn(idy.entriesByRule, prefix + name), `[accepted] ${axis} --as ${name}: written, and read back under that key (got ${r.message.split('\n')[0]})`)
    }
    i++
  }
  // …and they are still there, under the same keys, after a re-extraction; nothing is flagged
  const before = parseIdentityText(idText(tmp))
  await capture(() => runStart({ root: tmp, force: true }))
  const after = parseIdentityText(idText(tmp))
  for (const [, , block] of AXES) expect(ACCEPTED.every((n) => after[block][n]?.from === 'dna allow' && String(after[block][n].value) === String(before[block][n].value)), `[accepted] every --as name survives \`dna start --force\` in ${block}`)
  const { ret: lint } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(lint.errors.length === 0 && !lint.identityDuplicateKeys, '[accepted] dna check reads the resulting identity without error or duplicate keys')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── names the reader could not read back are refused, before anything is written ──
{
  const tmp = project()
  await capture(() => runStart({ root: tmp }))
  const before = idText(tmp)
  const ledger = path.join(tmp, '.dna/decisions.jsonl')
  const ledgerBefore = fs.existsSync(ledger) ? fs.readFileSync(ledger, 'utf8') : null
  const REFUSED = ['a:b', 'a b', 'a.b', 'a#b', 'a\\:b', 'a{b', 'a"b', "a'b", 'a,b', 'a b', '', '-lead', '--why', '-']
  for (const name of REFUSED) for (const [axis, valueOf] of AXES) {
    const r = await runAllow({ everywhere: true, root: tmp, axis, valueArg: valueOf(7), as: name, why: 'because' })
    expect(r.code === 1 && idText(tmp) === before, `[refused] ${axis} --as ${JSON.stringify(name)}: exit 1, identity.yaml byte-unchanged (got ${r.message.split('\n')[0].slice(0, 110)})`)
  }
  const msg = (await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: '#a0b0c0', as: 'a:b', why: 'because' })).message
  expect(/--as "a:b" is not a valid name/.test(msg) && /letters, digits, `_` and `-`/.test(msg), `[refused] the message states the rule (got ${msg})`)
  expect((fs.existsSync(ledger) ? fs.readFileSync(ledger, 'utf8') : null) === ledgerBefore, '[refused] …and no decision was recorded for any of them')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── the read-back guard itself (the last check before the write) ──
{
  const good = ['palette:', '  my_token: { value: "#123456", from: "dna allow", at: 2026-01-01, reason: "x" }', 'scales:', '  type:', '']
  expect(unreadableKey(good, 'palette.my_token', 'my_token') === null, '[guard] a key the reader reads back is let through')
  const bad = ['palette:', '  a:b: { value: "#123456", from: "dna allow", at: 2026-01-01, reason: "x" }', 'scales:', '  type:', '']
  const r = unreadableKey(bad, 'palette.a:b', 'a:b')
  expect(r?.code === 1 && /does not read "a:b" back/.test(r.message) && /nothing was written/.test(r.message), `[guard] a line whose key the reader would cut short is refused, by name (got ${JSON.stringify(r)})`)
  expect(unreadableKey(['palette:', 'scales:', '  type:', ''], 'palette.gone', 'gone')?.code === 1, '[guard] …as is an entry that is simply not in the text')
}

console.log(failures ? `\n✗ allow-as-name-rule: ${failures} failure(s)\n` : '\n✓ allow-as-name-rule: all checks passed\n')
process.exit(failures ? 1 : 0)
