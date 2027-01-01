#!/usr/bin/env node
/**
 * Tier fixture — the identity model meets real design systems, without imposing one:
 *   1. tiered project → tiers inferred from the resolution graph; primitives consumed
 *      only by aliases are NOT ghosts (the live defect)
 *   2. flat project → no tier anywhere, no message mentions tiers (the wedge user)
 *   3. prefer-semantic (opt-in) → flags direct primitive use, names the semantic token,
 *      silent when the semantic token is used
 *   4. observed-colour naming → readable (green-dark, grey-light), collisions suffixed
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runLint } from '../core/index.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const mk = (name, files) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `dna-${name}-`))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true })
    fs.writeFileSync(path.join(d, f), c)
  }
  return d
}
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
console.log('\ntier fixture — infer, never require')

// ── 1+3: tiered project ──────────────────────────────────────────────────────
const tiered = mk('tiered', {
  'styles/tokens.css': `:root {
  --green-700: #2e7d32;
  --grey-100: #f3f4f6;
  --text-primary: var(--green-700);
  --surface-default: var(--grey-100);
}
`,
  'styles/components.css': `.card { background: var(--surface-default); color: var(--text-primary); padding: 16px; }
.direct { color: var(--green-700); }
`,
})
await capture(() => runStart({ yes: true, root: tiered }))
const idy = fs.readFileSync(path.join(tiered, '.dna/identity.yaml'), 'utf8')
expect(/green-700:.*tier: primitive/.test(idy) && /grey-100:.*tier: primitive/.test(idy), 'tiered: aliased literals inferred as primitive')
expect(/text-primary:.*tier: semantic.*resolves: "#2e7d32"/.test(idy), 'tiered: alias inferred as semantic, resolved value carried')

const tieredLint = await capture(() => runLint({ root: tiered, audit: true }))
expect(!/ghost-tokens\s+--green-700|ghost-tokens\s+--grey-100/.test(tieredLint.out), 'tiered: primitives consumed only by aliases are NOT ghosts')
expect((tieredLint.out.match(/^ {2}ERROR/gm) || []).length === 0, 'tiered: clean baseline (0 errors)')

// 3 · prefer-semantic opt-in
const cfgPath = path.join(tiered, 'ds-lint.config.json')
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
cfg.rules['prefer-semantic'] = { severity: 'warn' }
fs.writeFileSync(cfgPath, JSON.stringify(cfg))
const ps = await capture(() => runLint({ root: tiered, audit: true }))
const hits = (ps.out.match(/warn\s+prefer-semantic\s/g) || []).length // violation lines only — the severity-change decision line also names the rule
expect(hits === 1 && /use text-primary/.test(ps.out), 'prefer-semantic: direct primitive use flagged once, names the semantic token')
expect(!/prefer-semantic.*surface-default|prefer-semantic.*text-primary\)/.test(ps.out), 'prefer-semantic: silent where the semantic token is used')
fs.rmSync(tiered, { recursive: true, force: true })

// ── 2: flat project — no tier anywhere, output identical in kind to today ────
const flat = mk('flat', {
  'styles/app.css': `:root { --ink: #14141a; --brand: #0a5c36; }
.page { color: var(--ink); padding: 16px; }
.cta { background: var(--brand); }
`,
})
const flatStart = await capture(() => runStart({ yes: true, root: flat }))
const flatIdy = fs.readFileSync(path.join(flat, '.dna/identity.yaml'), 'utf8')
const flatLint = await capture(() => runLint({ root: flat, audit: true }))
expect(!/tier/.test(flatIdy), 'flat: no tier field emitted anywhere')
expect(!/tier|semantic|primitive/i.test(flatStart.out + flatLint.out), 'flat: no output mentions tiers')
expect((flatLint.out.match(/^ {2}ERROR/gm) || []).length === 0, 'flat: behaviour unchanged, clean baseline')
fs.rmSync(flat, { recursive: true, force: true })

// ── 4: observed-colour naming — readable, collision-suffixed ─────────────────
const naming = mk('naming', {
  'styles/app.css': `:root { --ink: #14141a; }
.a { color: #0b5d1e; } .b { border-color: #0b5d1e; }
.c { color: #0c5e1f; }
.d { background: #d1d5db; }
`,
})
await capture(() => runStart({ yes: true, root: naming }))
const nIdy = fs.readFileSync(path.join(naming, '.dna/identity.yaml'), 'utf8')
expect(/green-dark:.*#0b5d1e.*seen 2×/.test(nIdy), 'naming: #0b5d1e → green-dark (readable, counted)')
expect(/green-dark-2:.*#0c5e1f/.test(nIdy), 'naming: similar hex gets a suffix, no collision')
expect(/grey-light:.*#d1d5db/.test(nIdy), 'naming: #d1d5db → grey-light')
expect(!/c-[0-9a-f]{6}/.test(nIdy), 'naming: no unreadable c-<hex> names remain')
fs.rmSync(naming, { recursive: true, force: true })

console.log(failures ? `\n✗ tier fixture — ${failures} failure(s)` : '\n✓ tier fixture — tiers inferred, flat projects untouched, prefer-semantic precise, names readable.')
process.exit(failures ? 1 : 0)
