#!/usr/bin/env node
/**
 * Issue #277 (items 2–4) — theme spacing sources that were read silently wrong.
 *
 *   2. A theme spacing (or fontSize) value that is not a length dna reads as px — `calc()`,
 *      `%`, `var()`, `vh`, `em` — never entered the scale and nothing said so. Each is now
 *      an `unclassified-value` skip named by its theme path; the convertible values are
 *      read exactly as before.
 *   3. Deleting a theme's whole `spacing` block left the previous `scales.spacingScale`
 *      under "identity unchanged" and a green tick. The array is still kept (Lead decision
 *      2 of #258), and `dna start --force` now says which of its values no loaded theme
 *      declares — with or without a theme config — and stops saying it for a value once it
 *      is adopted; `dna_start_preview` carries the same record.
 *   4. `dna allow radius <px>` on a value covered by an OBSERVED idiom (`radiusIdioms`,
 *      not one of the three seeded defaults) answered "already legal" and wrote nothing;
 *      the idiom then vanished on the next `--force` once source stopped using the value,
 *      and the value with it. It is now recorded as an adopted `scales.radius` entry. A
 *      seeded default idiom is still a no-op.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { computeIdentity } from '../core/start.mjs'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg.replace(/ \(got[\s\S]*$/, '')}`) }
const J = JSON.stringify
console.log('\ntheme-spacing-sources (issue #277) — non-length theme values, a deleted spacing block, an observed radius idiom')

function project(name, { config = null, css = ':root { --ink: #111111; }\n.a { color: var(--ink); padding: 8px; }\n' } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-277-${name}-`)))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'a.css'), css)
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/**/*.css', ...(config ? ['tailwind.config.*'] : [])] }))
  if (config) fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), config)
  return tmp
}
const run = (tmp, ...args) => { const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr } }
const idOf = (tmp) => fs.readFileSync(path.join(tmp, '.dna', 'identity.yaml'), 'utf8')
const tw = (theme) => `export default { theme: ${J(theme)} }\n`

// ── 2. values that are not lengths ──────────────────────────────────────────────
{
  const tmp = project('values', { config: tw({ spacing: { a: '8px', b: '1rem', c: 'calc(1rem + 2px)', d: '50%', e: 'var(--gap)', f: '10vh', g: '1.5em' }, fontSize: { body: '16px', fluid: 'clamp(1rem, 2vw, 2rem)', h: ['30px', { lineHeight: '36px' }] } }) })
  const s = run(tmp, 'start')
  const id = idOf(tmp)
  expect(/^ {2}spacingScale: \[8, 16\]$/m.test(id), `[2] the lengths are read as before: [8, 16] (got ${id.match(/spacingScale:.*/)?.[0]})`)
  for (const [key, value] of [['c', 'calc(1rem + 2px)'], ['d', '50%'], ['e', 'var(--gap)'], ['f', '10vh'], ['g', '1.5em']]) {
    expect(s.out.includes(`⚠ unclassified-value: theme.spacing.${key} — tailwind.config.mjs declares ${J(value)}, which is not a length dna reads as px (px, rem, pt or a bare number) — not a spacing scale step`), `[2] theme.spacing.${key} (${value}) is named (got:\n${s.out})`)
  }
  expect(s.out.includes('⚠ unclassified-value: theme.fontSize.fluid — tailwind.config.mjs declares "clamp(1rem, 2vw, 2rem)", which is not a length dna reads as px (px, rem, pt or a bare number) — not a type scale step') && /^ {4}body: /m.test(id) && /^ {4}h: /m.test(id), '[2] a fontSize value that is not a length is named the same way; the others are steps')
  expect(/6 token\(s\) skipped \(6 unclassified-value\)/.test(s.out) && /^⚠ identity created/m.test(s.out), `[2] counted on the summary line, and the headline is ⚠ (got:\n${s.out})`)
  const d = await computeIdentity({ root: tmp, force: true })
  const named = (d.skipped?.files ?? []).filter((f) => f.reason === 'unclassified-value').map((f) => f.file)
  expect(J(named) === J(['theme.fontSize.fluid', 'theme.spacing.c', 'theme.spacing.d', 'theme.spacing.e', 'theme.spacing.f', 'theme.spacing.g']), `[2] ...and in the structured skip list (got ${J(named)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // a theme of convertible values names nothing
  const tmp = project('values-clean', { config: tw({ spacing: { 0: '0', px: '1px', a: '0.5rem', b: 12 }, fontSize: { body: ['1rem', { lineHeight: '1.5' }] } }) })
  const s = run(tmp, 'start')
  expect(!/unclassified-value/.test(s.out) && /^✓ identity created/m.test(s.out), `[2] a theme whose values are all lengths names nothing (got:\n${s.out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 3. a spacing scale no loaded theme declares any longer ──────────────────────
const UNDECLARED = (values, source) => new RegExp(`⚠ spacing scale not declared by any loaded theme: scales\\.spacingScale values? ${values} — ${source}, so (it was|they were) kept as the previous identity recorded (it|them), and \`dna check\` still enforces (it|them)\\. dna cannot tell a value typed into the array from one a since-removed spacing block left behind: keep one with \`dna allow spacing <px> --why "<reason>"\`, and delete the others from the array by hand\\.`)
{
  const tmp = project('deleted', { config: tw({ spacing: { a: '12px', b: '28px' } }) })
  run(tmp, 'start')
  expect(/^ {2}spacingScale: \[12, 28\]$/m.test(idOf(tmp)), '[3] setup: the theme declares [12, 28]')
  const before = idOf(tmp)
  // the whole spacing block is deleted
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), tw({ colors: { ink: '#111111' } }))
  const f = run(tmp, 'start', '--force')
  expect(idOf(tmp) === before, '[3] the array is still kept (Lead decision 2 of #258): the identity is byte-identical')
  expect(UNDECLARED('12, 28', 'tailwind\\.config\\.mjs loaded and declares no spacing scale \\(theme\\.spacing / theme\\.extend\\.spacing\\)').test(f.out), `[3] ...and --force says so, naming the values and the way out (got:\n${f.out})`)
  const d = await computeIdentity({ root: tmp, force: true })
  expect(J(d.spacingScaleUndeclared) === J({ values: [12, 28], themeConfig: 'tailwind.config.mjs' }) && J(d.structured?.spacingScaleUndeclared) === J(d.spacingScaleUndeclared), `[3] the draft and its structured view carry it (got ${J(d.spacingScaleUndeclared)})`)
  // adopting one value removes it from the report; adopting both silences it
  run(tmp, 'allow', '--everywhere', 'spacing', '12', '--why', 'gutter we keep')
  const f2 = run(tmp, 'start', '--force')
  expect(UNDECLARED('28', 'tailwind\\.config\\.mjs loaded and declares no spacing scale \\(theme\\.spacing / theme\\.extend\\.spacing\\)').test(f2.out) && !/values 12, 28/.test(f2.out), `[3] an adopted value is a recorded decision, no longer listed (got:\n${f2.out})`)
  run(tmp, 'allow', '--everywhere', 'spacing', '28', '--why', 'section gap we keep')
  expect(!/spacing scale not declared/.test(run(tmp, 'start', '--force').out), '[3] with every value adopted there is nothing to say')
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // no theme config at all: a hand-written array is the same fact
  const tmp = project('handwritten')
  run(tmp, 'start')
  fs.writeFileSync(path.join(tmp, '.dna', 'identity.yaml'), idOf(tmp).replace(/^( {2}spacing: .*\n)/m, '$1  spacingScale: [8, 24]\n'))
  const f = run(tmp, 'start', '--force')
  expect(/^ {2}spacingScale: \[8, 24\]$/m.test(idOf(tmp)) && UNDECLARED('8, 24', 'no theme config is among the token sources').test(f.out), `[3] with no theme config, a typed-in array is kept and said (got:\n${f.out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // a theme that still declares spacing: nothing new is said
  const tmp = project('declared', { config: tw({ spacing: { a: '12px' } }) })
  run(tmp, 'start')
  const f = run(tmp, 'start', '--force')
  expect(!/spacing scale not declared/.test(f.out) && /identity unchanged/.test(f.out), '[3] a theme that declares its spacing scale gets no such line')
  // a config that does not load is #253's carry-forward, not this line
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), 'export default { theme: { spacing: { a: 12px } } }\n')
  const g = run(tmp, 'start', '--force')
  expect(!/spacing scale not declared/.test(g.out) && /carried forward, not re-verified/.test(g.out), `[3] a config that does not load is carried forward (#253), not reported as undeclared (got:\n${g.out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 4. an observed radius idiom ─────────────────────────────────────────────────
{
  const tmp = project('idiom', { css: '.a { border-radius: 120px; }\n.b { border-radius: 999px; }\n' })
  run(tmp, 'start')
  expect(/^ {4}- 120px {3}# seen once/m.test(idOf(tmp)), '[4] setup: 120px is an observed idiom')
  const a = run(tmp, 'allow', '--everywhere', 'radius', '120', '--as', 'pill', '--why', 'our pill shape')
  expect(a.code === 0 && /✓ recorded as adopted — scales\.radius\.pill = 120px/.test(a.out) && /120px was already a "120px" radius idiom in scales\.radiusIdioms, but without an adoption/.test(a.out) && /^ {4}pill: \{ value: "120", from: "dna allow"/m.test(idOf(tmp)), `[4] dna allow records the adoption instead of answering "already legal" (got:\n${a.out})`)
  const again = run(tmp, 'allow', '--everywhere', 'radius', '120', '--as', 'pill', '--why', 'x')
  expect(/already legal — present in scales\.radius/.test(again.out), '[4] a second allow is the no-op: an adopted entry holds it now')
  // source stops using the value; the next --force drops the idiom but keeps the adoption
  fs.writeFileSync(path.join(tmp, 'styles', 'a.css'), '.a { border-radius: 4px; }\n.b { border-radius: 999px; }\n')
  run(tmp, 'start', '--force')
  expect(!/^ {4}- 120px/m.test(idOf(tmp)) && /^ {4}pill: \{ value: "120", from: "dna allow"/m.test(idOf(tmp)), '[4] --force drops the idiom source no longer uses, and keeps the adopted value')
  fs.writeFileSync(path.join(tmp, 'styles', 'a.css'), '.a { border-radius: 120px; }\n')
  const c = run(tmp, 'check', '--audit')
  expect(c.code === 0 && !/arbitrary-values/.test(c.out), `[4] ...so 120px is still legal to dna check (got:\n${c.out})`)
  // a seeded default idiom is still the no-op
  const seeded = run(tmp, 'allow', '--everywhere', 'radius', '999', '--as', 'round', '--why', 'x')
  expect(/✓ 999px is already legal — covered by the "999px" radius idiom\. No entry written\./.test(seeded.out) && !/round:/.test(idOf(tmp)), `[4] a seeded default idiom (written on every run) is still "already legal" (got:\n${seeded.out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

if (failures) { console.log(`\n✗ theme-spacing-sources: ${failures} failure(s).`); process.exit(1) }
console.log('\n✓ theme-spacing-sources: non-length theme values are named, an undeclared spacing array is said, and an observed idiom can be adopted.')
