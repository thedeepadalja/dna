#!/usr/bin/env node
/**
 * Issue #258 — `theme.extend.X` is merged INTO `theme.X`, the way Tailwind merges it.
 *
 * The theme config was read as `{ ...theme, ...theme.extend }`, so a config holding both
 * `theme.spacing` and `theme.extend.spacing` was read as the extend block alone:
 * `spacing: { a: '8px', b: '16px' }` plus `extend.spacing: { c: '28px' }` recorded `[28]`.
 * The same spread dropped the base `fontSize` and the base `colors`. With the spacing
 * array now re-derived from the theme on `--force` (#258), a half-read theme would remove
 * the other half from the identity.
 *
 * Covers, for `spacing`, `fontSize` and `colors`:
 *   1. only `theme.X`, and only `theme.extend.X` — read exactly as before;
 *   2. both — the union; an `extend` entry overrides the same-named base entry; a
 *      `fontSize` tuple is replaced whole; a colour FAMILY merges shade by shade
 *      (`DEFAULT` included);
 *   3. end to end: an identity extracted from an extend-only theme, a base block added,
 *      `dna start --force` — every newly read spacing value and type step is named in
 *      the diff.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { buildModel, mergeThemeExtend } from '../core/model.mjs'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg.replace(/ \(got[\s\S]*$/, '')}`) }
console.log('\ntheme-extend-merge (issue #258) — theme.extend adds to theme.spacing / fontSize / colors instead of replacing them')

// One directory per config: the config is `import()`ed, and Node caches a module by path.
function mktmp(name, theme) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-258-merge-${name}-`)))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), ':root { --ink: #111111; }\n.a { color: var(--ink); }\n')
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/**/*.css', 'tailwind.config.*'] }))
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), `export default { theme: ${JSON.stringify(theme)} }\n`)
  return tmp
}
async function read(name, theme) {
  const tmp = mktmp(name, theme)
  const m = await buildModel({ tokenSources: ['tailwind.config.*'], includePaths: ['styles'] }, tmp, {})
  fs.rmSync(tmp, { recursive: true, force: true })
  return {
    loaded: m.tokenConfig?.loaded,
    spacing: m.spacingScale ? [...m.spacingScale].sort((a, b) => a - b) : null,
    fonts: Object.fromEntries([...m.fontTokens].sort(([a], [b]) => a.localeCompare(b))),
    has: (n) => m.colorTokens.has(n),
  }
}
const J = JSON.stringify

const BASE = { spacing: { a: '8px', b: '16px' }, fontSize: { body: '16px', h: ['30px', { lineHeight: '36px' }] }, colors: { ink: '#111111', brand: { DEFAULT: '#123456', 500: '#234567' } } }
const EXT = { spacing: { c: '28px', b: '20px' }, fontSize: { small: '12px', h: '32px' }, colors: { paper: '#ffffff', brand: { 600: '#345678' } } }

// ── 1. one side only: unchanged ─────────────────────────────────────────────────
{
  const base = await read('base-only', BASE)
  expect(base.loaded === true && J(base.spacing) === '[8,16]' && J(base.fonts) === '{"body":16,"h":30}', `[base-only] theme.spacing / theme.fontSize read as declared (got ${J(base.spacing)} ${J(base.fonts)})`)
  expect(base.has('ink') && base.has('brand') && base.has('brand-500') && !base.has('paper') && !base.has('brand-600'), '[base-only] theme.colors read as declared')

  const ext = await read('extend-only', { extend: EXT })
  expect(J(ext.spacing) === '[20,28]' && J(ext.fonts) === '{"h":32,"small":12}', `[extend-only] theme.extend.spacing / fontSize read as declared (got ${J(ext.spacing)} ${J(ext.fonts)})`)
  expect(ext.has('paper') && ext.has('brand-600') && !ext.has('ink') && !ext.has('brand') && !ext.has('brand-500'), '[extend-only] theme.extend.colors read as declared')

  const emptyExt = await read('empty-extend', { ...BASE, extend: {} })
  expect(J(emptyExt.spacing) === '[8,16]' && J(emptyExt.fonts) === '{"body":16,"h":30}' && emptyExt.has('brand-500'), '[base-only] an empty `extend` changes nothing')
}

// ── 2. both: the union, extend overriding entry by entry ────────────────────────
{
  const both = await read('both', { ...BASE, extend: EXT })
  expect(J(both.spacing) === '[8,20,28]', `[both] spacing is the union; extend's b (20px) overrides the base b (16px) (got ${J(both.spacing)})`)
  expect(J(both.fonts) === '{"body":16,"h":32,"small":12}', `[both] fontSize is the union; extend's h replaces the base tuple whole (got ${J(both.fonts)})`)
  expect(['ink', 'paper', 'brand', 'brand-500', 'brand-600'].every(both.has), '[both] colors are the union, and the brand family merges shade by shade (DEFAULT, 500 and 600)')

  // one key on both sides, the others on one side each
  const mixed = await read('mixed', { spacing: BASE.spacing, colors: BASE.colors, extend: { spacing: { c: '28px' }, fontSize: EXT.fontSize } })
  expect(J(mixed.spacing) === '[8,16,28]' && J(mixed.fonts) === '{"h":32,"small":12}' && mixed.has('ink') && mixed.has('brand-500'), `[both] the issue's own shape: { a: 8, b: 16 } + extend { c: 28 } is [8, 16, 28] (got ${J(mixed.spacing)})`)

  // a tuple over a tuple: the extend tuple replaces the base one whole — size AND options,
  // never an index-by-index blend of the two arrays
  const tuples = mergeThemeExtend({ fontSize: { h: ['30px', { lineHeight: '36px', letterSpacing: '-0.01em' }] }, extend: { fontSize: { h: ['32px', { lineHeight: '40px' }] } } })
  expect(J(tuples.fontSize.h) === '["32px",{"lineHeight":"40px"}]', `[both] a fontSize tuple over a tuple is replaced whole (got ${J(tuples.fontSize.h)})`)
  const tupleRead = await read('tuples', { fontSize: { h: ['30px', { lineHeight: '36px' }], body: ['16px', { lineHeight: '24px' }] }, extend: { fontSize: { h: ['32px', { lineHeight: '40px' }] } } })
  expect(J(tupleRead.fonts) === '{"body":16,"h":32}', `[both] ...and read as the extend size, beside the untouched base tuple (got ${J(tupleRead.fonts)})`)

  // a family on one side, a flat colour of the same name on the other: extend replaces
  const m = mergeThemeExtend({ colors: { brand: { 500: '#1' } }, spacing: () => ({}), extend: { colors: { brand: '#2' }, spacing: { a: '4px' } } })
  expect(m.colors.brand === '#2' && J(m.spacing) === '{"a":"4px"}', '[both] a non-object on either side is a leaf: the extend value replaces it')
  expect(J(mergeThemeExtend(undefined)) === '{}' && J(mergeThemeExtend({ extend: null, spacing: { a: '4px' } }).spacing) === '{"a":"4px"}', '[both] no theme, or a null `extend`, reads as before')
}

// ── 3. end to end: the newly read values are named by --force ───────────────────
{
  const tmp = mktmp('e2e', { extend: { spacing: { c: '28px' }, fontSize: { small: '12px' } } })
  const dna = (...args) => spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8' }).stdout
  const id = () => fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  dna('start')
  expect(/^ {2}spacingScale: \[28\]$/m.test(id()) && /^ {4}small: /m.test(id()), '[e2e] setup: the extend-only theme gives [28] and one type step')
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), `export default { theme: ${JSON.stringify({ spacing: { a: '8px', b: '16px' }, fontSize: { body: '16px' }, extend: { spacing: { c: '28px' }, fontSize: { small: '12px' } } })} }\n`)
  const out = dna('start', '--force')
  expect(/^ {2}spacingScale: \[8, 16, 28\]$/m.test(id()) && /\+ scale-8: 8/.test(out) && /\+ scale-16: 16/.test(out) && !/- scale-28/.test(out), `[e2e] a base spacing block beside extend: [8, 16, 28], each new value named (got:\n${out})`)
  expect(/^ {4}body: /m.test(id()) && /^ {4}small: /m.test(id()) && /\+ body: 16/.test(out) && !/- small/.test(out), '[e2e] a base fontSize block beside extend: both steps, the new one named')
  fs.rmSync(tmp, { recursive: true, force: true })
}

if (failures) { console.log(`\n✗ theme-extend-merge: ${failures} failure(s).`); process.exit(1) }
console.log('\n✓ theme-extend-merge: extend merges into the base per key for spacing, fontSize and colors; one-sided configs read as before.')
