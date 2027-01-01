#!/usr/bin/env node
/**
 * Issue #263 — ghost-tokens reads the theme config's `var()` references ONCE.
 *
 * A token referenced only from a `*.config.*` token source (`colors: { primary:
 * "hsl(var(--primary))" }`) is consumed, not a ghost. That was asked per token, and every
 * ask re-scanned the whole config text: quadratic in (tokens × config size) — 0.3 s of a
 * 0.67 s audit on a 3,000-token project with a 1,500-line config. The references are now
 * collected into a set once.
 *
 *   1. the ANSWER is what it was, for every shape of reference and non-reference;
 *   2. the cost no longer grows with the config: the same audit against a config eight
 *      times as long takes about as long (it took several times longer before).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runLint } from '../core/index.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

async function quiet(fn) {
  const orig = console.log
  console.log = () => {}
  try { return await fn() } finally { console.log = orig }
}
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
console.log('\nghost-config-refs (issue #263) — config var() references are read once; the result is unchanged')

const IDENTITY = 'palette:\nscales:\n  type:\n  spacing: { value: "4", from: code, at: 2026-01-01 }\n'
function project(name, tokensCss, configJs) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-ghost-config-${name}-`))
  // the config is named as a token source but is not one dna loads as a theme (its name is
  // not tailwind's), so this exercises only the text scan under test
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['components'], tokenSources: ['styles/tokens.css', 'theme.config.txt'] }))
  fs.mkdirSync(path.join(tmp, 'styles')); fs.mkdirSync(path.join(tmp, 'components')); fs.mkdirSync(path.join(tmp, '.dna'))
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), tokensCss)
  fs.writeFileSync(path.join(tmp, 'theme.config.txt'), configJs)
  fs.writeFileSync(path.join(tmp, 'components/a.css'), '.a { color: var(--in-code); }\n')
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), IDENTITY)
  return tmp
}
const ghostsOf = (r) => r.warnings.filter((w) => w.rule === 'ghost-tokens').map((w) => w.value.slice(2))

// ── 1. the answer ──
{
  const names = ['in-code', 'plain', 'spaced', 'fallback', 'hsl-wrapped', 'Upper', 'héllo', '_priv', '9lives', 'twice', 'a', 'ab', 'upper', 'esc', 'only-declared', 'in-comment', 'constructor', 'toString']
  const tokens = `:root {\n${names.map((n, i) => `  --${n}: #${String(i + 10).padStart(2, '0')}0000;`).join('\n')}\n}\n`
  const config = [
    'export default { theme: { colors: {',
    '  plain: "var(--plain)",',
    '  spaced: "var( --spaced )",',
    '  fallback: "var(--fallback, #fff)",',
    '  wrapped: "hsl(var(--hsl-wrapped))",',
    '  upper: "var(--Upper)",',            // case-sensitive: this is not a use of --upper
    '  uni: "var(--héllo)", priv: "var(--_priv)", nine: "var(--9lives)",',
    '  twice: "var(--twice) var(--twice)",',
    '  ab: "var(--ab)",',                  // not a use of --a
    '  esc: "var(--esc\\\\:x)",',          // a reference to the escaped name `esc\\:x`, not to --esc
    '  // commented: "var(--in-comment)"', // a config is text, not parsed: a commented reference still counts, as it always did
    '  ctor: "var(--constructor)",',
    '} } }',
    '',
  ].join('\n')
  const tmp = project('answer', tokens, config)
  const r = await quiet(() => runLint({ root: tmp, audit: true }))
  const ghosts = ghostsOf(r)
  expect(same(ghosts, ['a', 'upper', 'esc', 'only-declared', 'toString']), `[answer] exactly the tokens with no reference in code or config are ghosts (got ${JSON.stringify(ghosts.sort())})`)
  for (const n of ['plain', 'spaced', 'fallback', 'hsl-wrapped', 'Upper', 'héllo', '_priv', '9lives', 'twice', 'ab', 'in-comment', 'constructor'])
    expect(!ghosts.includes(n), `[answer] --${n} is referenced from the config and is not a ghost`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 2. the cost does not grow with the config ──
{
  const N = 6000
  const tokens = `:root {\n${Array.from({ length: N }, (_, i) => `  --t${i}: #${(i + 0x100000).toString(16)};`).join('\n')}\n}\n`
  const configOf = (lines) => `export default { theme: { colors: {\n${Array.from({ length: lines }, (_, i) => `  c${i}: "hsl(var(--t${(i * 2) % N}))",`).join('\n')}\n} } }\n`
  const timeOf = async (lines) => {
    const tmp = project(`cost-${lines}`, tokens, configOf(lines))
    let best = Infinity, ghosts = null
    for (let i = 0; i < 2; i++) { // best of two: a first run also pays for warm-up
      const t0 = process.hrtime.bigint()
      const r = await quiet(() => runLint({ root: tmp, audit: true }))
      best = Math.min(best, Number(process.hrtime.bigint() - t0) / 1e6)
      ghosts = ghostsOf(r).length
      fs.rmSync(path.join(tmp, '.dna/log.jsonl'), { force: true }); fs.rmSync(path.join(tmp, '.dna/decisions.jsonl'), { force: true }); fs.rmSync(path.join(tmp, '.dna/state.json'), { force: true })
    }
    fs.rmSync(tmp, { recursive: true, force: true })
    return { ms: best, ghosts }
  }
  const short = await timeOf(1500), long = await timeOf(12000)
  expect(short.ghosts === N - 1500 && long.ghosts === N - 3000, `[cost] the result is right at both sizes: ${short.ghosts} and ${long.ghosts} ghosts of ${N} tokens (every even-numbered token is referenced from the long config)`)
  // Linear: the long config adds one scan of ~400 KB — milliseconds. Quadratic (one scan
  // per token): it added several times the whole short run. The bound is loose on purpose.
  const extra = long.ms - short.ms
  expect(extra < Math.max(1500, short.ms), `[cost] an 8× longer config does not multiply the audit time (${Math.round(short.ms)} ms with 1,500 lines, ${Math.round(long.ms)} ms with 12,000 — ${Math.round(extra)} ms more; a per-token rescan adds seconds)`)
}

console.log(failures ? `\n✗ ghost-config-refs: ${failures} failure(s)\n` : '\n✓ ghost-config-refs: all checks passed\n')
process.exit(failures ? 1 : 0)
