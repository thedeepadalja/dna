#!/usr/bin/env node
/**
 * Issue #663 — the Tailwind theme (colours, radius, font sizes) reaches the identity.
 *
 * Root cause: the Tailwind 3 config source read the theme's colours by NAME only and never read
 * `borderRadius`, so `dna start` had no colour value to record and no radius step; and bind read a
 * class of a stock family name (`text-white`, `bg-gray-700`) as the stock family even when the
 * project's own theme declares that name, so the old engine flagged it and `dna start` listed the
 * family for review. A Tailwind 4 `@theme` `--radius-*` was counted as a usage-observed `radius-<px>`
 * and a `--text-*` as a `declaredScale` value, not as declared steps.
 *
 * Covers:
 *   1. Tailwind 3 override (`theme.colors`, `theme.borderRadius`): the palette and radius scale are
 *      the theme's, named by their keys; a declared stock name is not flagged, an undeclared shade is;
 *   2. Tailwind 3 extend (`theme.extend`): extend adds to the base and overrides a same-named entry;
 *      a stock name only the default theme has is still a family (the old engine reads no default);
 *      a function-valued `borderRadius` is evaluated as Tailwind evaluates it; a non-length is named;
 *   3. Tailwind 4 `@theme`: `--radius-lg` and `--text-sm` are declared steps under their keys, and
 *      `text-white` with `--color-white` is the theme's colour;
 *   4. a starter-ds-like project: no `text-white` / `gray-*` finding, no family to review, and the
 *      `var()` theme colours named as not recorded;
 *   5. `--no-exec-config`: the config never runs and is named; a re-extraction carries the theme's
 *      entries forward, flagged, and `dna check` still reads `text-white` as the theme's colour;
 *   6. the theme note is one of dna's generated annotations (so `--force` never pins it as a hand note).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { isGeneratedAnnotation } from '../core/identity.mjs'
import { themeTokenNote, themeKeyOfNote } from '../core/theme-tokens.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, got) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${got !== undefined ? ` (got ${typeof got === 'string' ? got : JSON.stringify(got)})` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ntailwind-theme-identity (issue #663) — the Tailwind theme\'s colours, radius and font sizes become declared identity entries')

const dirs = []
function project(name, files, config = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-663-${name}-`)))
  dirs.push(root)
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['web'], tokenSources: ['web/index.css', 'tailwind.config.*'], ...config }))
  return root
}
const dna = (root, ...args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } })
  return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout }
}
const identity = (root) => fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8')
const block = (text, head) => { const i = text.indexOf(`\n${head}`); if (i === -1) return ''; const rest = text.slice(i + 1); const end = rest.slice(1).search(/\n\S/); return end === -1 ? rest : rest.slice(0, end + 1) }
const findings = (root, ...extra) => {
  const r = dna(root, 'check', '--only=lint', '--audit', '--json', ...extra)
  try { return JSON.parse(r.stdout).findings ?? [] } catch { return [{ unparsed: r.out.slice(0, 400) }] }
}
const famFindings = (list) => list.filter((f) => f.rule === 'color-family-allowlist').map((f) => f.value)
const tw = (theme) => `export default { content: ['./web/**/*.tsx'], theme: ${JSON.stringify(theme)} }\n`

// ── 1. Tailwind 3 override ───────────────────────────────────────────────────────────────────
{
  const root = project('override', {
    'tailwind.config.mjs': tw({ colors: { transparent: 'transparent', white: '#ffffff', gray: { 50: '#f8f9fb', 700: '#363c4a' }, brand: { DEFAULT: '#4f6ef7', 600: '#3a56e4' } }, borderRadius: { none: '0px', lg: '0.5rem', full: '9999px' } }),
    'web/index.css': '.x { color: #111111; }\n',
    'web/A.tsx': 'export const A = () => <div className="rounded-lg">a</div>\n',
  })
  const s = dna(root, 'start', '--yes')
  const id = identity(root)
  const pal = block(id, 'palette:')
  expect(/\n {2}white: \{ value: "#ffffff", from: code, at: [\d-]+ \} {3}# declared in the Tailwind theme: theme\.colors\.white \(tailwind\.config\.mjs\)\n/.test(pal), '[tw3 override] theme.colors.white is a declared palette entry named by its key, with the theme note', pal)
  expect(/\n {2}gray-50: \{ value: "#f8f9fb"/.test(pal) && /\n {2}gray-700: \{ value: "#363c4a"/.test(pal) && /\n {2}brand: \{ value: "#4f6ef7"/.test(pal) && /\n {2}brand-600: \{ value: "#3a56e4"/.test(pal), '[tw3 override] nested shades are joined with `-`, `DEFAULT` names its parent', pal)
  expect(!/transparent/.test(pal), '[tw3 override] a colour keyword is not recorded', pal)
  const radius = block(id, '  radius:')
  expect(/\n {4}none: \{ value: "0"/.test(radius) && /\n {4}lg: \{ value: "8".*theme\.borderRadius\.lg/.test(radius) && /\n {4}full: \{ value: "9999"/.test(radius), '[tw3 override] theme.borderRadius is the radius scale, named by its keys (0.5rem read as 8)', radius)
  expect(/palette: 5 declared \(0 from CSS custom properties, 5 from the Tailwind theme\)/.test(s.out) && /radius tokens: 3 declared \(3 in the Tailwind theme\)/.test(s.out), '[tw3 override] the summary line counts the theme\'s entries apart', s.out.split('\n').find((l) => /palette:/.test(l)))
  fs.writeFileSync(path.join(root, 'web/B.tsx'), 'export const B = () => <div className="text-white bg-gray-700 hover:bg-gray-50 border-brand bg-gray-300 text-black">b</div>\n')
  const fam = famFindings(findings(root))
  expect(!fam.some((v) => /white|gray-700|gray-50/.test(v)), '[tw3 override] a stock name the theme declares (text-white, bg-gray-700, hover:bg-gray-50) is not flagged', fam)
  expect(fam.includes('bg-gray-300') && fam.includes('text-black'), '[tw3 override] a stock shade the replaced theme does not declare is still flagged', fam)
}

// ── 2. Tailwind 3 extend ─────────────────────────────────────────────────────────────────────
{
  const root = project('extend', {
    'tailwind.config.mjs': `export default { theme: { borderRadius: { lg: '8px', md: '6px' }, extend: { colors: { brand: { 500: '#4f6ef7' } }, borderRadius: { lg: '10px', card: '14px', pill: '50%' } } } }\n`,
    'web/index.css': '.x { color: #111111; }\n',
    'web/A.tsx': 'export const A = () => <div className="text-white bg-brand-500">a</div>\n',
  })
  const s = dna(root, 'start', '--yes')
  const id = identity(root)
  expect(/\n {2}brand-500: \{ value: "#4f6ef7".*theme\.colors\.brand\.500/.test(id), '[tw3 extend] theme.extend.colors adds a declared palette entry', block(id, 'palette:'))
  const radius = block(id, '  radius:')
  expect(/\n {4}lg: \{ value: "10"/.test(radius) && /\n {4}md: \{ value: "6"/.test(radius) && /\n {4}card: \{ value: "14"/.test(radius), '[tw3 extend] extend.borderRadius adds to the base and overrides a same-named step (lg 8 → 10)', radius)
  expect(/unclassified-value: theme\.borderRadius\.pill — tailwind\.config\.mjs declares "50%", which is not a length dna reads as px .* — not a radius step/.test(s.out), '[tw3 extend] a borderRadius value that is not a length is named, as a radius step', s.out.split('\n').filter((l) => /pill/.test(l)).join('\n'))
  expect(/\n {4}- white {3}# seen 1× in usage/.test(block(id, 'families:')), '[tw3 extend] `white` only the default theme declares is still a stock family (no default theme is read)', block(id, 'families:'))
  const fn = project('fn-radius', {
    'tailwind.config.mjs': `export default { theme: { spacing: { 2: '8px' }, borderRadius: ({ theme }) => ({ box: theme('spacing.2') }) } }\n`,
    'web/index.css': '.x { color: #111111; }\n',
    'web/A.tsx': 'export const A = () => <div>a</div>\n',
  })
  dna(fn, 'start', '--yes')
  expect(/\n {4}box: \{ value: "8"/.test(block(identity(fn), '  radius:')), '[tw3 extend] a function-valued borderRadius is evaluated as Tailwind evaluates it', block(identity(fn), '  radius:'))
}

// ── 3. Tailwind 4 @theme ─────────────────────────────────────────────────────────────────────
{
  const root = project('tw4', {
    'package.json': JSON.stringify({ name: 'x', devDependencies: { tailwindcss: '4.1.0' } }),
    'web/index.css': '@import "tailwindcss";\n@theme {\n  --color-white: #ffffff;\n  --color-gray-100: #eef0f4;\n  --radius-lg: 0.5rem;\n  --radius-xl: 12px;\n  --text-sm: 14px;\n  --text-sm--line-height: 20px;\n}\n',
    'web/A.tsx': 'export const A = () => <div className="text-white bg-gray-100 rounded-lg text-sm">a</div>\n',
  }, { tokenSources: ['web/index.css'] })
  dna(root, 'start', '--yes')
  const id = identity(root)
  const radius = block(id, '  radius:')
  expect(/\n {4}lg: \{ value: "8".*# declared in the Tailwind theme: @theme --radius-lg \(web\/index\.css\)/.test(radius) && /\n {4}xl: \{ value: "12"/.test(radius) && !/radius-8/.test(radius), '[tw4] @theme --radius-lg / --radius-xl are declared radius steps named lg / xl', radius)
  expect(/\n {4}sm: \{ value: "14"/.test(block(id, '  type:')), '[tw4] @theme --text-sm is a type step named sm', block(id, '  type:'))
  expect(!/\n {4}text-sm:/.test(block(id, '  declaredScale:')), '[tw4] --text-sm is not a declaredScale value any more', block(id, '  declaredScale:'))
  expect(/allowed: \[\]/.test(block(id, 'families:')), '[tw4] text-white / bg-gray-100 with @theme --color-white / --color-gray-100 are no stock family to review', block(id, 'families:'))
  fs.writeFileSync(path.join(root, 'web/B.tsx'), 'export const B = () => <div className="text-white bg-gray-100 bg-gray-300">b</div>\n')
  const fam = famFindings(findings(root))
  expect(fam.length === 1 && fam[0] === 'bg-gray-300', '[tw4] only the shade @theme does not declare is flagged', fam)
}

// ── 4. a starter-ds-like project ─────────────────────────────────────────────────────────────
const STARTER_THEME = {
  colors: { transparent: 'transparent', current: 'currentColor', white: '#ffffff', black: '#0b0d12', surface: 'var(--color-surface)', primary: { 500: '#4f6ef7', 600: '#3a56e4', 700: '#2d43b8' }, gray: { 50: '#f8f9fb', 100: '#eef0f4', 200: '#dde1e8', 700: '#363c4a', 900: '#151821' }, danger: { 600: '#dc2626' } },
  spacing: { 0: '0px', 1: '4px', 2: '8px', 3: '12px', 4: '16px' },
  borderRadius: { none: '0px', sm: '4px', md: '6px', lg: '8px', full: '9999px' },
  fontSize: { xs: ['12px', { lineHeight: '16px' }], sm: ['14px', { lineHeight: '20px' }] },
  extend: { fontFamily: { sans: ['Inter', 'system-ui', 'sans-serif'] } },
}
const STARTER_FILES = {
  'web/index.css': '@tailwind base;\n@tailwind utilities;\n:root {\n  --color-surface: #ffffff;\n}\nbody { color: #151821; }\n',
  'web/components/Button.tsx': "export const Button = ({ tone }: { tone: string }) => <button className={tone === 'danger' ? 'bg-danger-600 text-white rounded-md' : 'bg-primary-600 text-white hover:bg-primary-700 rounded-md px-4 py-2'}>b</button>\n",
  'web/components/Card.tsx': 'export const Card = () => <div className="bg-surface border border-gray-200 rounded-lg p-4 text-gray-700">c</div>\n',
  'web/components/Table.tsx': 'export const Table = () => <table className="text-gray-900 bg-gray-50 divide-gray-100"><tbody><tr><td className="text-black">t</td></tr></tbody></table>\n',
}
{
  const root = project('starter', { 'tailwind.config.mjs': tw(STARTER_THEME), ...STARTER_FILES })
  const s = dna(root, 'start', '--yes')
  const id = identity(root)
  expect(/allowed: \[\]/.test(block(id, 'families:')), '[starter] gray / white / black are no stock family to review', block(id, 'families:'))
  expect(/\n {2}primary-500: \{ value: "#4f6ef7"/.test(id) && /\n {2}gray-900: \{ value: "#151821"/.test(id) && /\n {4}md: \{ value: "6"/.test(id), '[starter] the theme palette and radius scale are in the identity', block(id, 'palette:'))
  expect(!/blue-dark/.test(id), '[starter] #151821 in body is the theme\'s gray-900, not an observed colour to name', block(id, 'palette:'))
  expect(/ℹ 1 Tailwind theme value is a var\(\) reference \(surface\): recorded through the custom properties they name/.test(s.out), '[starter] a var() theme colour is named as not recorded', s.out.split('\n').filter((l) => /Tailwind theme value/.test(l)).join('\n'))
  const f = findings(root)
  expect(!famFindings(f).length, '[starter] dna check: no color-family-allowlist finding (text-white, gray-*, text-black)', famFindings(f))
  fs.writeFileSync(path.join(root, 'web/components/Hex.tsx'), 'export const Hex = () => <div className="bg-[#4f6ef7]">h</div>\n')
  const hex = findings(root).filter((x) => x.file === 'web/components/Hex.tsx')
  expect(hex.length === 1 && hex[0].rule === 'prefer-token-class' && /primary-500/.test(JSON.stringify(hex[0])), '[starter] an arbitrary theme hex is the theme colour (prefer-token-class naming primary-500), not an off-palette error', hex)
}

// ── 4b. stock shadcn Tailwind 3: var() colours and radii are references, not warnings ─────────
{
  const colours = ['border', 'input', 'ring', 'background', 'foreground']
  const pair = ['primary', 'secondary', 'destructive', 'muted', 'accent', 'popover', 'card']
  const theme = `{ extend: { colors: { ${colours.map((c) => `${c}: 'hsl(var(--${c}))'`).join(', ')}, ${pair.map((c) => `${c}: { DEFAULT: 'hsl(var(--${c}))', foreground: 'hsl(var(--${c}-foreground))' }`).join(', ')} }, borderRadius: { lg: 'var(--radius)', md: 'calc(var(--radius) - 2px)', sm: 'calc(var(--radius) - 4px)' } } }`
  const css = `@tailwind base;\n@tailwind utilities;\n:root {\n${[...colours, ...pair.flatMap((c) => [c, `${c}-foreground`])].map((c) => `  --${c}: 222 47% 11%;`).join('\n')}\n  --radius: 0.5rem;\n}\n`
  const root = project('shadcn', {
    'tailwind.config.mjs': `export default { darkMode: ['class'], theme: ${theme} }\n`,
    'web/index.css': css,
    'web/A.tsx': 'export const A = () => <div className="bg-primary text-primary-foreground border-border rounded-lg">a</div>\n',
  })
  const s = dna(root, 'start', '--yes')
  expect(!/^\s*⚠/m.test(s.out) && /^✓ identity created/m.test(s.out), '[shadcn] no ⚠ line, and the headline stays ✓', s.out.split('\n').filter((l) => /⚠|identity created/.test(l)).join('\n'))
  const info = s.out.split('\n').filter((l) => /Tailwind theme value/.test(l))
  expect(info.length === 1 && /ℹ 22 Tailwind theme values are var\(\) references \(border, input, ring, …\): recorded through the custom properties they name/.test(info[0]) && info[0].length < 200, '[shadcn] one grouped ℹ line under 200 characters', info)
  // (the draft `dna_start_preview` returns; computed in a child so the config import cache is its own)
  const pre = spawnSync(process.execPath, ['--input-type=module', '-e', `const { computeIdentity } = await import(${JSON.stringify(new URL('../core/index.mjs', import.meta.url).href)}); const log = console.log; console.log = () => {}; const d = await computeIdentity({ root: process.cwd(), force: true }); log(JSON.stringify(d.themeTokensNotRecorded ?? null))`], { cwd: root, encoding: 'utf8' })
  let nr = null
  try { nr = JSON.parse(pre.stdout.trim().split('\n').at(-1)) } catch { /* named below */ }
  const radii = (nr ?? []).filter((t) => t.axis === 'radius')
  expect(radii.length === 3 && radii.every((t) => t.reason === 'var-reference' && /reference to a custom property/.test(t.why)) && radii.map((t) => t.name).join() === 'lg,md,sm', '[shadcn] the three radii are named in themeTokensNotRecorded as var() references', nr ?? `${pre.stdout}${pre.stderr}`.slice(0, 300))
}

// ── 5. --no-exec-config ──────────────────────────────────────────────────────────────────────
{
  // never executed: the config writes a file when it runs
  const RUNS = `import fs from 'node:fs'\nfs.writeFileSync(new URL('./RAN', import.meta.url), 'ran')\n`
  const root = project('noexec', { 'tailwind.config.mjs': RUNS + tw(STARTER_THEME), ...STARTER_FILES })
  const s = dna(root, 'start', '--yes', '--no-exec-config')
  expect(!fs.existsSync(path.join(root, 'RAN')), '[no-exec] dna start --no-exec-config never runs the config', s.out.slice(0, 300))
  expect(/config-load-error: tailwind\.config\.mjs — not loaded \(exec disabled\).*--no-exec-config.*its theme \(colours, radius, type scale, spacing scale\) was not read/.test(s.out), '[no-exec] the config is named, with what was not read', s.out.split('\n').filter((l) => /config-load-error/.test(l)).join('\n'))
  expect(!/primary-500/.test(identity(root)), '[no-exec] nothing the unread theme declares is recorded', block(identity(root), 'palette:'))
  // carried forward: an identity extracted with the config loaded, then re-extracted without it
  const r2 = project('noexec-carry', { 'tailwind.config.mjs': tw(STARTER_THEME), ...STARTER_FILES })
  dna(r2, 'start', '--yes')
  const before = identity(r2)
  const f = dna(r2, 'start', '--force', '--yes', '--no-exec-config')
  const id = identity(r2)
  expect(/\n {2}primary-500: \{ value: "#4f6ef7", from: code, at: [\d-]+ \} {3}# declared in the Tailwind theme: theme\.colors\.primary\.500 \(tailwind\.config\.mjs\)\n/.test(id) && /\n {4}md: \{ value: "6".*theme\.borderRadius\.md/.test(id) && id === before, '[no-exec] the theme\'s palette and radius entries are carried forward byte for byte, not removed', block(id, 'palette:'))
  expect(/⚠ carried forward, not re-verified: .*palette entr(y|ies) \(.*primary-500.*\) and 5 scales\.radius steps \(none, sm, md, lg, full\) — tailwind\.config\.mjs could not be loaded/.test(f.out), '[no-exec] the carried entries are named on the ⚠ line', f.out.split('\n').filter((l) => /carried forward, not re-verified:/.test(l)).join('\n'))
  expect(/allowed: \[\]/.test(block(id, 'families:')), '[no-exec] the carried theme colours are no stock family either', block(id, 'families:'))
  expect(!famFindings(findings(r2, '--no-exec-config')).length, '[no-exec] dna check --no-exec-config reads text-white / gray-* as the carried theme colours', famFindings(findings(r2, '--no-exec-config')))
  const back = dna(r2, 'start', '--force', '--yes')
  expect(identity(r2) === before && !/carried forward, not re-verified:/.test(back.out), '[no-exec] once the config loads again the entries are re-derived as they were, and nothing is carried', back.out.split('\n').filter((l) => /carried|palette:/.test(l)).join('\n'))
}

// ── 6. the note is generated ─────────────────────────────────────────────────────────────────
{
  const notes = [themeTokenNote({ key: 'theme.colors.primary.500', file: 'theme.config.mjs' }), themeTokenNote({ key: '@theme --radius-lg', file: 'web/a (b).css' })]
  expect(notes.every((n) => isGeneratedAnnotation(n)), '[registry] both forms of the theme note are generated annotations', notes)
  expect(themeKeyOfNote(notes[0]) === 'theme.colors.primary.500' && themeKeyOfNote(notes[1]) === '@theme --radius-lg' && themeKeyOfNote('declared in the Tailwind theme: (x)') === null, '[registry] the theme key is read back from the note')
  const long = `declared in the Tailwind theme: theme.${'a'.repeat(50000)} (${'('.repeat(50000)}`
  const t0 = Date.now(); themeKeyOfNote(long); expect(Date.now() - t0 < 200, '[registry] the note pattern is linear on a long hostile line')
}

for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n✗ tailwind-theme-identity: ${failures} failure(s).`); process.exit(1) }
console.log('\n✓ tailwind-theme-identity: the Tailwind 3 / 4 theme\'s colours, radius and font sizes are declared identity entries; declared stock names are the theme\'s; --no-exec-config never runs the config.')
