#!/usr/bin/env node
/**
 * Issue #258 — `dna allow` records an adoption for a value that is on the scale WITHOUT
 * one.
 *
 * `dna allow` used to answer "already legal — no entry written" whenever the value was
 * anywhere on its axis. Every extracted value is re-derived on `dna start --force` (the
 * palette and radius always were; type since #240; the spacing-scale array, from a loaded
 * theme, since #258), so a value that is on the scale only because source declares or uses
 * it today — or because someone typed it into `scales.spacingScale` — is removed the day
 * source stops. The command documented as "make this value durable" refused to do it.
 *
 * The no-op is now kept for one case: a PRESERVED entry (`adoptedEntriesOf`) already holds
 * the value. Covered, per axis:
 *   spacing  1. a hand-typed array value → `dna allow spacing` → `--force` keeps it;
 *            2. a theme-declared value → `dna allow spacing` → the theme drops it →
 *               `--force` keeps it;
 *            3. the array line is not rewritten, `--as` is honoured, the ledger gains the
 *               decision, a second call is the no-op, a taken name is refused.
 *   type     4. a usage-scan step (`step-16`) → `dna allow type 16` re-attributes THAT
 *               entry (one key, never two) → CSS drops the size → `--force` keeps it;
 *            5. a theme step → `dna allow type --as` → the theme drops it → kept.
 *   radius   6. an observed step → `dna allow radius --as` → source drops it → kept.
 *   color    7. a declared colour → `dna allow color --as` (a new name, and the
 *               declared name itself) → the declaration is deleted → kept.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg.replace(/ \(got[\s\S]*$/, '')}`) }
console.log('\nallow-adopts-unadopted (issue #258) — a value on the scale without an adoption is recorded, not answered "already legal"')

// Every command is its own process (the CLI), so a rewritten tailwind.config.mjs is
// imported fresh each time — in one process Node would hand back the cached module.
function mktmp(name, { css, theme } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-258-allow-${name}-`)))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), css ?? ':root { --ink: #111111; }\n.a { color: var(--ink); }\n')
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/**/*.css', 'tailwind.config.*'] }))
  if (theme) setTheme(tmp, theme)
  return tmp
}
function setTheme(tmp, extend) {
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), `export default { theme: { extend: ${JSON.stringify(extend)} } }\n`)
}
const setCss = (tmp, css) => fs.writeFileSync(path.join(tmp, 'styles/a.css'), css)
const idOf = (tmp) => path.join(tmp, '.dna/identity.yaml')
const read = (tmp) => fs.readFileSync(idOf(tmp), 'utf8')
const edit = (tmp, fn) => fs.writeFileSync(idOf(tmp), fn(read(tmp)))
const ledger = (tmp) => { const p = path.join(tmp, '.dna/decisions.jsonl'); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [] }
const dna = (tmp, ...args) => spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8' })
const start = (tmp) => dna(tmp, 'start')
const force = (tmp) => dna(tmp, 'start', '--force').stdout
// `{ code, message, status }` — status read off the message: the CLI prints it, exit 0 either way.
const allow = (tmp, axis, valueArg, as, why = 'deliberate') => {
  const r = dna(tmp, 'allow', '--everywhere', axis, valueArg, ...(as ? ['--as', as] : []), '--why', why)
  const message = (r.stdout + r.stderr).trim()
  return { code: r.status, message, status: r.status !== 0 ? 'error' : /already legal/.test(message) ? 'no-op' : 'pass' }
}
const lineOf = (text, name) => text.split('\n').find((l) => l.trim().startsWith(name + ':')) ?? ''
const countOf = (text, name) => text.split('\n').filter((l) => l.trim().startsWith(name + ':')).length
const arrayLine = (text) => text.split('\n').find((l) => l.startsWith('  spacingScale:')) ?? null
const RECORDED = /^✓ recorded as adopted — /
const WITHOUT = /without an adoption/

// ── spacing 1 + 3: a value typed into the array ─────────────────────────────────
{
  const tmp = mktmp('spacing-hand', { theme: { spacing: { a: '12px', b: '28px' } } })
  await start(tmp)
  edit(tmp, (t) => t.replace('  spacingScale: [12, 28]', '  spacingScale: [12,28,  52]   # hero gap lives here'))
  const typed = arrayLine(read(tmp))
  const r = await allow(tmp, 'spacing', '52', 'hero', 'hero gap')
  expect(r.code === 0 && r.status === 'pass' && RECORDED.test(r.message) && WITHOUT.test(r.message), `[spacing:hand] a hand-typed array value is recorded as adopted, and the message says why (got ${r.message})`)
  expect(/scales\.spacingScaleAdopted\.hero = 52px/.test(r.message) && /scales\.spacingScale is unchanged/.test(r.message), '[spacing:hand] ...naming the entry it wrote and that the array was left alone')
  expect(arrayLine(read(tmp)) === typed, `[spacing:hand] the array line is not rewritten — spelling and comment intact (got ${arrayLine(read(tmp))})`)
  expect(/^ {4}hero: \{ value: "52", from: "dna allow", at: \d{4}-\d{2}-\d{2}, reason: "hero gap", in: "\*" \}$/.test(lineOf(read(tmp), 'hero')), `[spacing:hand] --as is honoured: scales.spacingScaleAdopted.hero (got ${lineOf(read(tmp), 'hero')})`)
  expect(read(tmp).split('\n').indexOf(lineOf(read(tmp), 'hero')) === read(tmp).split('\n').findIndex((l) => l.startsWith('  spacingScaleAdopted:')) + 1 && read(tmp).split('\n').findIndex((l) => l.startsWith('  spacingScaleAdopted:')) === read(tmp).split('\n').findIndex((l) => l.startsWith('  spacingScale:')) + 1,
    '[spacing:hand] the adopted block sits directly under the array, where `dna start` writes it')
  expect(ledger(tmp).some((d) => d.type === 'allow' && d.rule === 'scales.spacingScale' && d.scope === '52' && d.reason === 'hero gap'), '[spacing:hand] decisions.jsonl gains the allow entry')

  const before = read(tmp), n = ledger(tmp).length
  const again = await allow(tmp, 'spacing', '52', 'other', 'hero gap')
  expect(again.status === 'no-op' && /already legal/.test(again.message) && /--as "other" was not applied/.test(again.message) && /"hero"/.test(again.message) && read(tmp) === before && ledger(tmp).length === n,
    `[spacing:hand] once adopted, the same value is the "already legal" no-op, naming the holder (got ${again.message})`)
  const clash = await allow(tmp, 'spacing', '12', 'hero', 'x')
  expect(clash.code === 1 && /already has an entry named "hero" with a different value/.test(clash.message) && read(tmp) === before, `[spacing:hand] a name that holds a different value is still refused, nothing written (got ${clash.message})`)

  const out = await force(tmp)
  // #259 — the hand comment on the array line is written back with it (it was dropped here)
  expect(arrayLine(read(tmp)) === '  spacingScale: [12, 28, 52]   # hero gap lives here' && /value: "52", from: "dna allow"/.test(lineOf(read(tmp), 'hero')) && !/- scale-52/.test(out),
    `[spacing:hand] --force keeps 52 in the array, its adopted entry, and the comment on the array line (got ${arrayLine(read(tmp))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── spacing 2: a theme-declared value, adopted, then dropped by the theme ───────
{
  const tmp = mktmp('spacing-theme', { theme: { spacing: { a: '12px', b: '28px' } } })
  await start(tmp)
  const arr = arrayLine(read(tmp))
  const r = await allow(tmp, 'spacing', '28', undefined, 'rail width')
  expect(r.status === 'pass' && RECORDED.test(r.message) && arrayLine(read(tmp)) === arr && /value: "28", from: "dna allow"/.test(lineOf(read(tmp), 'step-28')),
    `[spacing:theme] a theme-declared value is recorded as adopted (default name step-28), array untouched (got ${r.message})`)
  setTheme(tmp, { spacing: { a: '12px' } })
  const out = await force(tmp)
  expect(arrayLine(read(tmp)) === '  spacingScale: [12, 28]' && /value: "28", from: "dna allow"/.test(lineOf(read(tmp), 'step-28')) && !/- scale-28/.test(out),
    `[spacing:theme] the theme drops it, --force keeps it (got ${arrayLine(read(tmp))})`)
  // the control: an un-adopted theme value does go
  setTheme(tmp, {})
  await force(tmp) // no theme scale now → the array is left as it is
  setTheme(tmp, { spacing: { z: '40px' } })
  const out2 = await force(tmp)
  expect(arrayLine(read(tmp)) === '  spacingScale: [28, 40]' && /- scale-12: 12/.test(out2), `[spacing:theme] control: the un-adopted 12 is removed and named once a theme scale no longer holds it (got ${arrayLine(read(tmp))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── type 4: a usage-scan step is re-attributed in place ─────────────────────────
{
  const tmp = mktmp('type-usage', { css: '.a { font-size: 16px; }\n.b { font-size: 16px; }\n.c { font-size: 20px; }\n' })
  await start(tmp)
  expect(/from: code/.test(lineOf(read(tmp), 'step-16')), `[type:usage] setup: step-16 is an extracted step (got ${lineOf(read(tmp), 'step-16')})`)
  const r = await allow(tmp, 'type', '16', undefined, 'body size')
  expect(r.status === 'pass' && RECORDED.test(r.message) && WITHOUT.test(r.message) && /"step-16"/.test(r.message), `[type:usage] 16px, only observed, is recorded as adopted (got ${r.message})`)
  expect(countOf(read(tmp), 'step-16') === 1 && /^ {4}step-16: \{ value: "16", from: "dna allow", at: \d{4}-\d{2}-\d{2}, reason: "body size", in: "\*" \}$/.test(lineOf(read(tmp), 'step-16')),
    `[type:usage] the existing step-16 entry is re-attributed — one key, not two; its generated count note is gone (got ${lineOf(read(tmp), 'step-16')})`)
  expect(ledger(tmp).some((d) => d.type === 'allow' && d.rule === 'scales.type.step-16' && d.scope === '16'), '[type:usage] decisions.jsonl gains the allow entry')
  expect(/re-attributed in place/.test(r.message) && !/recorded provenance/.test(r.message), '[type:usage] the output says the entry was re-attributed in place; a reason-less extracted step has no provenance to name')
  const again = await allow(tmp, 'type', '16', 'body', 'x')
  expect(again.status === 'no-op' && /--as "body" was not applied/.test(again.message), '[type:usage] a second call is the no-op')

  setCss(tmp, '.c { font-size: 20px; }\n')
  const out = await force(tmp)
  expect(/value: "16", from: "dna allow"/.test(lineOf(read(tmp), 'step-16')) && !/- step-16/.test(out) && !/key written/.test(out), `[type:usage] CSS drops 16px, --force keeps the adopted step (got ${lineOf(read(tmp), 'step-16')})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── type 5: a theme step ────────────────────────────────────────────────────────
{
  const tmp = mktmp('type-theme', { theme: { fontSize: { body: '16px', display: '40px' } } })
  await start(tmp)
  const r = await allow(tmp, 'type', '16', 'reading', 'body size')
  expect(r.status === 'pass' && RECORDED.test(r.message) && /"body"/.test(r.message) && /from: code/.test(lineOf(read(tmp), 'body')) && /value: "16", from: "dna allow"/.test(lineOf(read(tmp), 'reading')),
    `[type:theme] a theme-declared size is recorded under --as; the theme's own step is left as it is (got ${r.message})`)
  setTheme(tmp, { fontSize: { display: '40px' } })
  const out = await force(tmp)
  expect(/value: "16", from: "dna allow"/.test(lineOf(read(tmp), 'reading')) && lineOf(read(tmp), 'body') === '' && /- body/.test(out), `[type:theme] the theme drops body: the extracted step goes, the adopted one stays (got ${lineOf(read(tmp), 'reading')})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── radius 6: an observed step ──────────────────────────────────────────────────
{
  const tmp = mktmp('radius', { css: '.a { border-radius: 7px; }\n.b { border-radius: 7px; }\n.c { border-radius: 4px; }\n' })
  await start(tmp)
  expect(/from: code/.test(lineOf(read(tmp), 'radius-7')), `[radius] setup: radius-7 is an observed step (got ${lineOf(read(tmp), 'radius-7')})`)
  const r = await allow(tmp, 'radius', '7', 'card', 'card corner')
  expect(r.status === 'pass' && RECORDED.test(r.message) && /"radius-7"/.test(r.message) && /value: "7", from: "dna allow"/.test(lineOf(read(tmp), 'card')), `[radius] 7px, only observed, is recorded as scales.radius.card (got ${r.message})`)
  const again = await allow(tmp, 'radius', '7', 'card', 'x')
  expect(again.status === 'no-op', '[radius] a second call is the no-op')
  setCss(tmp, '.c { border-radius: 4px; }\n')
  const out = await force(tmp)
  expect(/value: "7", from: "dna allow"/.test(lineOf(read(tmp), 'card')) && lineOf(read(tmp), 'radius-7') === '' && !/key written/.test(out), `[radius] source drops 7px, --force keeps the adopted entry (got ${lineOf(read(tmp), 'card')})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── color 7: a declared colour ──────────────────────────────────────────────────
{
  const CSS = ':root { --brand: #123456; --ink: #111111; }\n.a { color: var(--brand); background: var(--ink); }\n'
  const tmp = mktmp('color', { css: CSS })
  await start(tmp)
  const r = await allow(tmp, 'color', '#123456', 'brand-keep', 'the brand')
  expect(r.status === 'pass' && RECORDED.test(r.message) && /"brand"/.test(r.message) && /value: "#123456", from: "dna allow"/.test(lineOf(read(tmp), 'brand-keep')) && /from: code/.test(lineOf(read(tmp), 'brand')),
    `[color] a declared colour is recorded under a new name; the declared entry is left as it is (got ${r.message})`)
  // …and under the declared name itself: that entry is re-attributed, never written twice.
  const r2 = await allow(tmp, 'color', '#111111', 'ink', 'text colour')
  expect(r2.status === 'pass' && RECORDED.test(r2.message) && countOf(read(tmp), 'ink') === 1 && /value: "#111111", from: "dna allow", at: \d{4}-\d{2}-\d{2}, reason: "text colour", in: "\*" \}$/.test(lineOf(read(tmp), 'ink')),
    `[color] adopting under the declared name re-attributes that entry — one key (got ${lineOf(read(tmp), 'ink')})`)
  const again = await allow(tmp, 'color', '#123456', 'brand-keep', 'x')
  expect(again.status === 'no-op', '[color] a second call is the no-op')
  setCss(tmp, '.a { color: red; }\n')
  const out = await force(tmp)
  expect(/value: "#123456", from: "dna allow"/.test(lineOf(read(tmp), 'brand-keep')) && /value: "#111111", from: "dna allow"/.test(lineOf(read(tmp), 'ink')) && !/key written/.test(out),
    `[color] both declarations are deleted, --force keeps both adopted entries (got ${lineOf(read(tmp), 'brand-keep')} / ${lineOf(read(tmp), 'ink')})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── in place 8: what the re-attributed line keeps, and what it replaces ─────────
// An extracted entry that already carries the requested name and value is rewritten, so
// everything about that rewrite is pinned: tier/resolves and a hand-written comment are
// kept, the generated half of the comment goes, `at` is re-stamped, and provenance the
// entry recorded (a reason, a `from` other than `code`) is NAMED in the output and kept
// in the ledger entry — never replaced silently.
{
  const today = new Date().toISOString().slice(0, 10)
  const CSS = ':root { --ink: #111111; --blue: #0000ff; --sem: #00ff00; --plain: #ff00ff; }\n.a { color: var(--ink); background: var(--blue); border-color: var(--sem); outline-color: var(--plain); }\n'
  const tmp = mktmp('in-place', { css: CSS })
  start(tmp)
  const setLine = (name, line) => edit(tmp, (t) => t.split('\n').map((l) => (l.startsWith(`  ${name}: `) ? line : l)).join('\n'))
  setLine('ink', '  ink: { value: "#111111", from: code, at: 2025-01-01, reason: "body text" }   # my hand note · declared')
  setLine('blue', '  blue: { value: "#0000ff", tier: primitive, from: code, at: 2025-01-01 }   # declared')
  setLine('sem', '  sem: { value: "#00ff00", tier: semantic, resolves: "#00ff00", from: code, at: 2025-01-01 }   # declared')

  // the reviewer's repro: a recorded reason and date on a `from: code` entry
  const r = allow(tmp, 'color', '#111111', 'ink', 'keep ink')
  expect(r.code === 0 && RECORDED.test(r.message), `[in-place] the adoption succeeds (got ${r.message})`)
  expect(lineOf(read(tmp), 'ink') === `  ink: { value: "#111111", from: "dna allow", at: ${today}, reason: "keep ink", in: "*" }   # my hand note`,
    `[in-place] the hand-written half of the comment is kept, the generated half ("declared") is dropped, and \`at\` is re-stamped to today (got ${lineOf(read(tmp), 'ink')})`)
  expect(r.message.includes(`! palette.ink: recorded provenance { from: code, at: 2025-01-01, reason: "body text" } replaced by this adoption → { from: "dna allow", at: ${today}, reason: "keep ink" }`),
    `[in-place] the replaced from / at / reason are named in the output, both sides (got ${r.message})`)
  const led = ledger(tmp).find((d) => d.type === 'allow' && d.rule === 'palette.ink')
  expect(JSON.stringify(led?.replaced) === '{"from":"code","at":"2025-01-01","reason":"body text"}' && led.scope === '#111111' && led.reason === 'keep ink',
    `[in-place] ...and recorded in the decisions-ledger entry under \`replaced\`, beside the usual fields (got ${JSON.stringify(led)})`)
  expect(/palette\.ink already held this value: that entry was re-attributed in place/.test(r.message) && /no longer follows that declaration/.test(r.message) && /declared name shadowed by an adopted entry/.test(r.message) && /different `--as` name/.test(r.message),
    '[in-place] the output says the entry was re-attributed, that it no longer follows the declaration, and how to keep both')

  // tier and resolves ride along
  const rb = allow(tmp, 'color', '#0000ff', 'blue', 'keep blue')
  expect(lineOf(read(tmp), 'blue') === `  blue: { value: "#0000ff", tier: primitive, from: "dna allow", at: ${today}, reason: "keep blue", in: "*" }`, `[in-place] a tiered entry keeps \`tier: primitive\` (got ${lineOf(read(tmp), 'blue')})`)
  expect(!/recorded provenance/.test(rb.message) && /re-attributed in place/.test(rb.message), '[in-place] a plain `from: code` entry with no reason has nothing to name as replaced — and says only that it was re-attributed')
  expect(JSON.stringify(ledger(tmp).find((d) => d.rule === 'palette.blue')?.replaced) === '{"from":"code","at":"2025-01-01","reason":null}', '[in-place] ...its ledger entry still records what it was (from: code, the old date)')
  allow(tmp, 'color', '#00ff00', 'sem', 'keep sem')
  expect(lineOf(read(tmp), 'sem') === `  sem: { value: "#00ff00", tier: semantic, resolves: "#00ff00", from: "dna allow", at: ${today}, reason: "keep sem", in: "*" }`, `[in-place] ...and \`resolves\` where present (got ${lineOf(read(tmp), 'sem')})`)

  // a NEW name is an ordinary insert: none of the in-place text, no `replaced`
  const rn = allow(tmp, 'color', '#ff00ff', 'plain-keep', 'keep')
  expect(!/re-attributed in place/.test(rn.message) && !/no longer follows/.test(rn.message) && !('replaced' in ledger(tmp).find((d) => d.rule === 'palette.plain-keep')), '[in-place] control: adopting under a different name prints none of this and records no `replaced`')
  // (last: --force re-derives the tier of the entries above from the alias graph)
  const forced = force(tmp)
  expect(/declared name shadowed by an adopted entry: palette\.ink/.test(forced), '[in-place] ...and the next --force does report the declared name as shadowed, as the message said')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── in place 9: a seed-governed entry ───────────────────────────────────────────
{
  const today = new Date().toISOString().slice(0, 10)
  const tmp = mktmp('in-place-seed', { css: ':root { --ink: #111111; }\n.a { color: var(--ink); }\n' })
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/**/*.css'], provenanceSeed: 'seed.jsonl' }))
  fs.writeFileSync(path.join(tmp, 'seed.jsonl'), JSON.stringify({ rule: 'palette.ink', from: 'design', at: '2024-01-01', reason: 'seed ink' }) + '\n')
  start(tmp)
  expect(/from: "?design"?, at: 2024-01-01, reason: "seed ink"/.test(lineOf(read(tmp), 'ink')), `[in-place:seed] setup: the seed rule stamps palette.ink (got ${lineOf(read(tmp), 'ink')})`)
  const r = allow(tmp, 'color', '#111111', 'ink', 'keep ink')
  expect(RECORDED.test(r.message) && r.message.includes(`! palette.ink: recorded provenance { from: design, at: 2024-01-01, reason: "seed ink" } replaced by this adoption → { from: "dna allow", at: ${today}, reason: "keep ink" }`),
    `[in-place:seed] a seed-governed entry's from / at / reason are named when the adoption replaces them (got ${r.message})`)
  expect(JSON.stringify(ledger(tmp).find((d) => d.type === 'allow' && d.rule === 'palette.ink')?.replaced) === '{"from":"design","at":"2024-01-01","reason":"seed ink"}', '[in-place:seed] ...and kept in the ledger entry')
  expect(new RegExp(`from: "dna allow", at: ${today}, reason: "keep ink"`).test(lineOf(read(tmp), 'ink')), `[in-place:seed] the entry is the adopted one now (got ${lineOf(read(tmp), 'ink')})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

if (failures) { console.log(`\n✗ allow-adopts-unadopted: ${failures} failure(s).`); process.exit(1) }
console.log('\n✓ allow-adopts-unadopted: on every axis a value held without an adoption is recorded, and survives --force once source drops it.')
