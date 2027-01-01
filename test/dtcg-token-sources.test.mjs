#!/usr/bin/env node
/**
 * Issue #328 — W3C design token (DTCG) JSON files as a token source, and a token file dna
 * cannot read named, never silently ignored.
 *
 *   [spec]      both value spellings of colour and dimension (string, and the Format/Color
 *               Module 2025.10 objects), validated before they are recorded
 *   [fixture]   nested groups, inherited $type, an alias chain, an alias cycle, a typography
 *               composite, an unsupported shadow, a malformed $value: the entries `dna start`
 *               builds, by name, and every token it did not use named by reason — none lost
 *   [axes]      the name rule shared with CSS custom properties, `tokenAxes` overriding it, an
 *               unmapped dimension named, the key itself validated
 *   [tiers]     aliases feed tier inference; a flat file has no tier wording
 *   [resolve]   `dna resolve` and `dna_resolve` answer with DTCG names
 *   [check]     `dna check`'s spacing / radius / type rules use DTCG-declared scales
 *   [agreement] every token `dna start` records, `dna check` treats as declared (#247); none is
 *               a CSS custom property (`varDefs`, #130)
 *   [starter]   starter-config discovery adds DTCG files and says so; a non-DTCG tokens.json is
 *               named `not-dtcg`
 *   [mixed]     CSS + DTCG, one value under two names: both kept, no duplicate key, `--force`
 *               byte-stable on a second run
 *   [doctor]    the `token-sources` line
 *   [baseline]  projects with no JSON token file: `dna start`, `dna start --force`,
 *               `dna check --audit` and `dna doctor` byte-identical to `dev` before #328
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runStart, runLint, runResolve, runDoctor, loadConfig, buildModel, computeIdentity, parseIdentityText } from '../core/index.mjs'
import { dtcgColor, dtcgDimension, readDtcgSources } from '../core/dtcg.mjs'
import { routeLengthByName, readTokenAxes } from '../core/token-axes.mjs'
import { resolveToolGroup } from '../mcp/tools/resolve-tools.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { capture as captureNoJson } from './fixtures/no-json-token-projects.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ndtcg-token-sources (issue #328) — W3C design token files are read as token sources, and a token file dna cannot read is named')

async function quiet(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  try { return { ret: await fn(), out } } finally { console.log = orig }
}
function project(name, files) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-dtcg-${name}-`))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
    fs.writeFileSync(path.join(tmp, f), typeof c === 'string' ? c : JSON.stringify(c, null, 2))
  }
  return tmp
}
const read = (root, f) => fs.readFileSync(path.join(root, f), 'utf8')
const entryLine = (text, name) => text.split('\n').find((l) => l.trimStart().startsWith(`${name}:`)) ?? ''
const config = (tokenSources, extra = {}) => ({ includePaths: ['web'], tokenSources, ...extra })

// ── [spec] value parsing ──────────────────────────────────────────────────────────────────
{
  expect(dtcgColor('#FF8800').value === '#FF8800', '[spec] a colour string is read as written (hex)')
  expect(dtcgColor({ colorSpace: 'srgb', components: [1, 0.5333333333, 0], hex: '#ff8800' }).value === '#ff8800', '[spec] an srgb object with a hex fallback that matches its components is that hex')
  expect(dtcgColor({ colorSpace: 'srgb', components: [0, 0.4, 0.8] }).value === '#0066cc', '[spec] an srgb object whose components are whole bytes is their hex')
  expect(dtcgColor({ colorSpace: 'srgb', components: [0, 0.4, 0.8], alpha: 0.5 }).value === 'rgb(0 102 204 / 0.5)', `[spec] alpha below 1 is kept, never rounded into a hex byte (got ${dtcgColor({ colorSpace: 'srgb', components: [0, 0.4, 0.8], alpha: 0.5 }).value})`)
  expect(dtcgColor({ colorSpace: 'srgb', components: [0.1234, 0.5, 0.5] }).value === 'color(srgb 0.1234 0.5 0.5)', '[spec] srgb components that are not whole bytes stay exact (color(srgb …)), no rounding')
  expect(dtcgColor({ colorSpace: 'oklch', components: [0.7, 0.1, 150] }).value === 'oklch(0.7 0.1 150)', '[spec] another colour space is written as its CSS function')
  expect(dtcgColor({ colorSpace: 'hsl', components: [120, 50, 50] }).value === 'hsl(120 50% 50%)', '[spec] hsl components are written with their percentages')
  expect(!!dtcgColor({ colorSpace: 'srgb', components: [1, 0, 0], hex: '#00ff00' }).error, '[spec] a hex fallback that contradicts the components is refused, not chosen')
  expect(!!dtcgColor({ colorSpace: 'srgb', components: [1.5, 0, 0] }).error, '[spec] an srgb component outside [0, 1] is refused')
  expect(!!dtcgColor({ colorSpace: 'cmyk', components: [0, 0, 0] }).error, '[spec] a colour space the Color Module does not list is refused')
  expect(!!dtcgColor({ colorSpace: 'srgb', components: [1, 0, 0], alpha: 2 }).error, '[spec] an alpha outside [0, 1] is refused')
  expect(!!dtcgColor('rgb(from #123456 r g b)').error, '[spec] relative colour syntax is refused')
  expect(dtcgDimension('16px').px === 16 && dtcgDimension('1rem').px === 16 && dtcgDimension('0.5rem').px === 8, '[spec] the string dimension forms (px, rem)')
  expect(dtcgDimension({ value: 1.5, unit: 'rem' }).px === 24 && dtcgDimension({ value: 4, unit: 'px' }).px === 4, '[spec] the object dimension form { value, unit }')
  expect(!!dtcgDimension('1.5em').error && !!dtcgDimension({ value: 2, unit: 'em' }).error && !!dtcgDimension('16').error && !!dtcgDimension({ value: '16', unit: 'px' }).error, '[spec] em, a bare number and a string value are refused (px and rem only)')
}

// ── [fixture] the issue's DTCG file ───────────────────────────────────────────────────────
const FIXTURE = {
  color: {
    $type: 'color',
    base: {
      orange: { $value: '#ff8800' },
      blue: { $value: { colorSpace: 'srgb', components: [0, 0.4, 0.8], alpha: 1, hex: '#0066cc' } },
    },
    brand: {
      primary: { $value: '{color.base.orange}' },
      accent: { $value: '{color.brand.primary}' },
    },
    loop: { a: { $value: '{color.loop.b}' }, b: { $value: '{color.loop.a}' } },
    broken: { $value: 'not-a-colour' },
  },
  spacing: { $type: 'dimension', md: { $value: '16px' }, lg: { $value: { value: 1.5, unit: 'rem' } } },
  radius: { $type: 'dimension', sm: { $value: { value: 4, unit: 'px' } } },
  font: {
    size: { $type: 'dimension', lg: { $value: '20px' } },
    family: { body: { $type: 'fontFamily', $value: ['Alpha Sans', 'sans-serif'] } },
  },
  typography: { body: { $type: 'typography', $value: { fontFamily: '{font.family.body}', fontSize: { value: 1, unit: 'rem' }, fontWeight: 400, lineHeight: 1.5, letterSpacing: { value: 0, unit: 'px' } } } },
  shadow: { card: { $type: 'shadow', $value: { color: '#000000', offsetX: '0px', offsetY: '1px', blur: '2px', spread: '0px' } } },
  meta: { $extensions: { 'org.example': { note: 'tool data' } } },
}
// How many tokens the file holds (an object with $value, plus the $extensions-only node): what
// "every token is recorded or named" is counted against.
const FIXTURE_NODES = 15
{
  const root = project('fixture', {
    'ds-lint.config.json': config(['tokens/design.tokens.json']),
    'web/app.css': '.a { color: #ff8800; padding: 16px; border-radius: 4px; font-size: 20px; }\n',
    'tokens/design.tokens.json': FIXTURE,
  })
  const { ret, out } = await quiet(() => runStart({ root, yes: true }))
  const id = read(root, '.dna/identity.yaml')
  expect(ret.code === 0 && /⚠ identity created/.test(out), '[fixture] dna start writes the identity, with ⚠ (some tokens were not used)')
  expect(/^\s+color-base-orange: \{ value: "#ff8800"/.test(entryLine(id, 'color-base-orange')), '[fixture] palette: color.base.orange → color-base-orange (string form)')
  expect(/^\s+color-base-blue: \{ value: "#0066cc"/.test(entryLine(id, 'color-base-blue')), '[fixture] palette: the srgb object form → its hex')
  expect(/value: "\{color\.base\.orange\}", tier: semantic, resolves: "#ff8800"/.test(entryLine(id, 'color-brand-primary')), `[fixture] an alias keeps the relation and resolves to the colour (${entryLine(id, 'color-brand-primary').trim()})`)
  expect(/resolves: "#ff8800"/.test(entryLine(id, 'color-brand-accent')), '[fixture] an alias chain resolves to its end')
  expect(/# declared as DTCG token color\.base\.orange in tokens\/design\.tokens\.json$/.test(entryLine(id, 'color-base-orange')), '[fixture] provenance names the source file and the token path')
  expect(!/--color|var\(--/.test(id.split('\n').filter((l) => /DTCG/.test(l)).join('\n')), '[fixture] no generated CSS variable name is recorded')
  expect(/spacingScale: \[16, 24\]/.test(id), `[fixture] spacing tokens are the declared spacing scale (${id.split('\n').find((l) => /spacingScale/.test(l))})`)
  expect(/^\s+radius-sm: \{ value: "4"/.test(entryLine(id, 'radius-sm')), '[fixture] radius: radius.sm → radius-sm, 4px')
  expect(/^\s+font-size-lg: \{ value: "20".*# declared as DTCG token font\.size\.lg in tokens\/design\.tokens\.json$/.test(entryLine(id, 'font-size-lg')), '[fixture] type: font.size.lg → font-size-lg, 20px, with its provenance')
  expect(!/^\s+radius-4:/m.test(id) && /already covered by radius entries — 1 declared/.test(out), '[fixture] a radius used in CSS that a DTCG radius token holds is covered, not listed a second time')
  expect(/# declared as DTCG token radius\.sm in /.test(entryLine(id, 'radius-sm')) && /# declared as DTCG token font\.family\.body in /.test(entryLine(id, 'font-family-body')), '[fixture] radius and font entries carry their provenance too')
  expect(/^\s+typography-body-fontSize: \{ value: "16"/.test(entryLine(id, 'typography-body-fontSize')), '[fixture] type: the typography composite\'s fontSize part')
  expect(/^\s+font-family-body: \{ value: "Alpha Sans"/.test(entryLine(id, 'font-family-body')), '[fixture] fonts: the font family token (its primary family)')
  const s = ret.skipped?.files ?? []
  const named = (reason, tokPath) => s.some((x) => x.reason === reason && x.file === `tokens/design.tokens.json ${tokPath}`)
  expect(named('unresolved-alias', 'color.loop.a') && named('unresolved-alias', 'color.loop.b') && /alias cycle: color\.loop\.a → color\.loop\.b → color\.loop\.a/.test(out), '[fixture] the alias cycle is named, every token in it, with the cycle')
  expect(named('invalid-token-value', 'color.broken'), '[fixture] a malformed $value is an invalid-token-value skip, never recorded')
  expect(named('unsupported-token-type', 'shadow.card') && /\$type "shadow"/.test(out), '[fixture] the shadow token is named unsupported-token-type, with its type')
  expect(named('unsupported-token-type', 'meta'), '[fixture] an $extensions-only node is named')
  expect(named('unread-token-part', 'typography.body') && /fontWeight, lineHeight, letterSpacing/.test(out), '[fixture] the typography parts dna does not read are named')
  expect(!/color-loop|color-broken|shadow-card/.test(id), '[fixture] nothing that failed is in the identity')
  const parsedId = parseIdentityText(id)
  expect(!parsedId.unreadLines.length && !parsedId.fragments.length && !parsedId.duplicateKeys.length && parsedId.palette['color-brand-primary']?.resolves === '#ff8800', '[fixture] the identity reads back whole: no unread text, no duplicate key, the alias entry intact')
  // no silent loss: every token in the file is recorded or named (a typography part counts
  // for its token, which may also be named for its unread parts)
  const draft = await computeIdentity({ root, force: true })
  const accounted = new Set([
    ...draft.structured.dtcg.recorded.map((r) => r.path.replace(/\.(?:fontSize|fontFamily)$/, '')),
    ...draft.skipped.files.filter((x) => x.file.startsWith('tokens/design.tokens.json ')).map((x) => x.file.slice('tokens/design.tokens.json '.length)),
  ])
  expect(accounted.size === FIXTURE_NODES, `[fixture] every token is recorded or named (${accounted.size} of ${FIXTURE_NODES}: ${[...accounted].join(', ')})`)
  expect(/· DTCG tokens: \d+ recorded from 1 of 1 token file\(s\)/.test(out), '[fixture] the summary line says what the token files gave')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [spec] JSON Pointer references, a pointer cycle never followed forever ──────────────────
{
  const root = project('pointer', { 'tokens.json': {
    color: { $type: 'color', base: { $value: '#ff8800' }, viaRef: { $value: { $ref: '#/color/base' } }, part: { $value: { $ref: '#/color/base/$value' } } },
    loop: { $type: 'color', a: { $value: { $ref: '#/loop/a/$value' } } },
  } })
  const r = readDtcgSources([path.join(root, 'tokens.json')], root, {})
  const t = new Map(r.tokens.map((x) => [x.path, x]))
  expect(t.get('color.viaRef')?.resolves === '#ff8800' && t.get('color.viaRef').aliasOf === 'color-base' && t.get('color.part')?.resolves === '#ff8800', '[spec] a $ref JSON Pointer to a token, or into its $value, is followed')
  expect(r.skips.some((x) => x.reason === 'unresolved-alias' && x.file === 'tokens.json loop.a' && /reference cycle/.test(x.detail)), '[spec] a pointer that points back at itself is named, never followed forever')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [axes] the shared name rule, tokenAxes, unmapped ──────────────────────────────────────
{
  expect(routeLengthByName('spacing-4') === 'spacing' && routeLengthByName('radius-sm') === 'radius' && routeLengthByName('font-size-lg') === 'type' && routeLengthByName('border-radius-md') === 'radius', '[axes] the CSS custom-property rule, unchanged (it is the one rule)')
  const tokens = {
    spacing: { $type: 'dimension', 4: { $value: '16px' } },
    space: { $type: 'dimension', md: { $value: '12px' } },
    radius: { $type: 'dimension', sm: { $value: '4px' } },
    radii: { $type: 'dimension', full: { $value: '9999px' } },
    font: { size: { $type: 'dimension', lg: { $value: '20px' } } },
    typography: { body: { $type: 'typography', $value: { fontSize: '18px' } } },
    opacity: { $type: 'number', half: { $value: 0.5 } },
    brand: { $type: 'color', $value: '#ff8800' },
  }
  const root = project('axes', { 'tokens.json': tokens })
  const axisOf = (cfg) => {
    const r = readDtcgSources([path.join(root, 'tokens.json')], root, cfg)
    const m = new Map(r.tokens.map((t) => [t.path, t.axis]))
    for (const x of r.skips) m.set(x.file.slice('tokens.json '.length), x.reason)
    return { m, r }
  }
  const { m: def } = axisOf({})
  expect(def.get('spacing.4') === 'spacing' && def.get('radius.sm') === 'radius' && def.get('font.size.lg') === 'type', '[axes] default: spacing.4 → spacing, radius.sm → radius, font.size.lg → type')
  expect(def.get('typography.body.fontSize') === 'type', '[axes] default: typography.body.fontSize → type (by the composite, not the name)')
  expect(def.get('space.md') === 'unmapped-dimension' && def.get('radii.full') === 'unmapped-dimension', '[axes] default: space.md and radii.full are not guessed — named unmapped-dimension (the shared rule reads spacing-/radius-/border-radius-/font-size- only)')
  expect(def.get('opacity.half') === 'unmapped-number', '[axes] a number token on no axis is named unmapped-number')
  const { m: over, r: overR } = axisOf({ tokenAxes: [{ path: 'space.*', axis: 'spacing' }, { path: 'radii.**', axis: 'radius' }, { path: 'spacing.*', axis: 'radius' }] })
  expect(over.get('space.md') === 'spacing' && over.get('radii.full') === 'radius', '[axes] tokenAxes places a token the name rule does not')
  expect(over.get('spacing.4') === 'radius', '[axes] tokenAxes overrides the name rule (first matching entry decides)')
  expect(!overR.tokenAxes.problems.length && !overR.tokenAxes.unmatched.length, '[axes] a sound tokenAxes key has no problems and no unmatched entry')
  const { m: mis, r: misR } = axisOf({ tokenAxes: [{ path: 'brand', axis: 'spacing' }, { path: 'font.size.*', axis: 'palette' }, { path: 'nothing.*', axis: 'type' }] })
  expect(mis.get('brand') === 'axis-mismatch' && mis.get('font.size.lg') === 'axis-mismatch', '[axes] a colour put on a size axis, or a size on palette, is named axis-mismatch, not recorded')
  expect(misR.tokenAxes.unmatched.length === 1 && /nothing\.\*/.test(misR.tokenAxes.unmatched[0]), '[axes] an entry that matches no token is reported')
  const bad = readTokenAxes({ tokenAxes: [{ path: 'a.*', axis: 'colour' }, { axis: 'type' }, 'x', { path: 'a..b', axis: 'type' }, { path: 'ok.*', axis: 'type', why: 1 }] })
  expect(bad.problems.length === 5 && bad.entries.length === 1, `[axes] each bad tokenAxes entry is named, never silently ignored (${bad.problems.length} problems)`)
  expect(readTokenAxes({ tokenAxes: { path: 'a', axis: 'type' } }).problems.length === 1, '[axes] a tokenAxes that is not a list is named')
  // and through dna start: the problems and unmatched entries are printed
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify(config(['tokens.json'], { tokenAxes: [{ path: 'a.*', axis: 'colour' }, { path: 'nothing.*', axis: 'type' }] })))
  fs.mkdirSync(path.join(root, 'web'))
  fs.writeFileSync(path.join(root, 'web/a.css'), '.a { color: #ff8800; }\n')
  const { out } = await quiet(() => runStart({ root, yes: true }))
  expect(/⚠ tokenAxes: "tokenAxes" entry 1 \("a\.\*"\) has "axis" "colour"/.test(out) && /⚠ tokenAxes: entry "nothing\.\* → type" matches no/.test(out), '[axes] dna start prints each tokenAxes problem and unmatched entry')
  expect(/⚠ unmapped-dimension: tokens\.json space\.md — "12px" — its name space-md/.test(out), '[axes] dna start names the unmapped dimension with its path and value')
  expect(/space\.md — .*to place it, add to ds-lint\.config\.json "tokenAxes": \[\{ "path": "space\.\*", "axis": "spacing" \}\]/.test(out) && /radii\.full — .*"tokenAxes": \[\{ "path": "radii\.\*", "axis": "radius" \}\]/.test(out), '[axes] the message prints the exact tokenAxes entry, the axis suggested by the path (space → spacing, radii → radius)')
  expect(/opacity\.half — .*"tokenAxes": \[\{ "path": "opacity\.\*", "axis": "<spacing\|radius\|type>" \}\]/.test(out), '[axes] with nothing in the path to suggest an axis, the entry says "<spacing|radius|type>"')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [tiers] ──────────────────────────────────────────────────────────────────────────────
{
  const tiered = project('tiers', {
    'ds-lint.config.json': config(['tokens.json']),
    'web/a.css': '.a { color: #ff8800; }\n',
    'tokens.json': { color: { $type: 'color', orange: { $value: '#ff8800' }, plain: { $value: '#123456' }, brand: { $value: '{color.orange}' } } },
  })
  await quiet(() => runStart({ root: tiered, yes: true }))
  const id = read(tiered, '.dna/identity.yaml')
  expect(/tier: primitive/.test(entryLine(id, 'color-orange')), '[tiers] a token another refers to is a primitive (as a CSS var() target is)')
  expect(/tier: semantic, resolves: "#ff8800"/.test(entryLine(id, 'color-brand')), '[tiers] an alias is semantic and resolves to its colour')
  expect(!/tier/.test(entryLine(id, 'color-plain')), '[tiers] a literal nothing refers to has no tier (never guessed)')
  const model = await buildModel(loadConfig(tiered), tiered)
  expect(model.primitives.has('color-orange') && model.semanticByValue.size === 1, '[tiers] dna check reads the tiers (prefer-semantic can act on them)')
  fs.rmSync(tiered, { recursive: true, force: true })
  const flat = project('flat', {
    'ds-lint.config.json': config(['tokens.json']),
    'web/a.css': '.a { color: #ff8800; }\n',
    'tokens.json': { color: { $type: 'color', orange: { $value: '#ff8800' }, blue: { $value: '#0066cc' } } },
  })
  const { out } = await quiet(() => runStart({ root: flat, yes: true }))
  expect(!/tier/.test(read(flat, '.dna/identity.yaml')) && !/tier/.test(out), '[tiers] a flat DTCG file has no tier wording anywhere (flat-project silence)')
  fs.rmSync(flat, { recursive: true, force: true })
}

// ── [resolve] [check] [agreement] on one project ─────────────────────────────────────────
{
  const root = project('enforce', {
    'ds-lint.config.json': config(['tokens.json'], { rules: { 'off-grid-spacing': { severity: 'error', mode: 'scale' } } }),
    'web/ok.css': '.ok { padding: 16px; border-radius: 4px; font-size: 20px; color: #ff8800; }\n',
    'tokens.json': {
      color: { $type: 'color', brand: { primary: { $value: '#ff8800' } } },
      spacing: { $type: 'dimension', md: { $value: '16px' }, lg: { $value: '24px' } },
      radius: { $type: 'dimension', sm: { $value: '4px' } },
      font: { size: { $type: 'dimension', lg: { $value: '20px' } }, family: { body: { $type: 'fontFamily', $value: 'Alpha Sans' } } },
    },
  })
  const { ret: started } = await quiet(() => runStart({ root, yes: true }))
  expect(started.code === 0, '[enforce] dna start')
  const r16 = await runResolve({ root, value: '16px' })
  expect(r16.status === 'resolved' && r16.matches.some((m) => m.axis === 'spacing' && m.token === 'spacing-md'), `[resolve] dna resolve 16px → spacing-md (got ${JSON.stringify(r16.matches)})`)
  const rc = await runResolve({ root, value: 'rgb(255, 136, 0)' })
  expect(rc.matches.some((m) => m.axis === 'color' && m.token === 'color-brand-primary'), '[resolve] a colour resolves to the DTCG name')
  const r4 = await runResolve({ root, value: '4px' }), r20 = await runResolve({ root, value: '20px' })
  expect(r4.matches.some((m) => m.token === 'radius-sm') && r20.matches.some((m) => m.token === 'font-size-lg'), '[resolve] radius and type resolve to DTCG names')
  const server = { tools: {}, tool(name, _d, _s, h) { this.tools[name] = h } }
  resolveToolGroup.register(server, async () => ({ root }))
  const viaMcp = JSON.parse((await server.tools.dna_resolve({ value: '16px', cwd: root })).content[0].text)
  expect(viaMcp.matches?.some((m) => m.token === 'spacing-md'), '[resolve] dna_resolve answers the same DTCG name')
  // check: the DTCG scales are the scales
  const clean = await quiet(() => runLint({ root, audit: true }))
  expect(clean.ret.errors.length === 0 && clean.ret.warnings.length === 0, `[check] values the DTCG tokens declare are legal on every axis (got ${JSON.stringify([...clean.ret.errors, ...clean.ret.warnings].map((f) => f.rule + ' ' + f.value))})`)
  fs.writeFileSync(path.join(root, 'web/bad.css'), '.bad { padding: 20px; border-radius: 6px; font-size: 18px; }\n')
  const dirty = await quiet(() => runLint({ root, audit: true }))
  const rules = [...dirty.ret.errors, ...dirty.ret.warnings].map((f) => `${f.rule} ${f.value}`)
  expect(rules.some((r) => /^prefer-scale-step padding: 20px/.test(r)), `[check] off-grid-spacing (scale mode) uses the DTCG spacing scale: 20px is on the grid, not a declared step (${JSON.stringify(rules)})`)
  expect(rules.some((r) => /^arbitrary-values border-radius: 6px/.test(r)) && rules.some((r) => /^arbitrary-values font-size: 18px/.test(r)), '[check] radius and type use the DTCG-declared scales')
  fs.rmSync(path.join(root, 'web/bad.css'))
  // agreement (#247): every token start records is declared to check
  const draft = await computeIdentity({ root, force: true })
  const recorded = draft.structured.dtcg.recorded
  const model = await buildModel(loadConfig(root), root)
  const declared = (t) => {
    const tok = model.dtcgTokens.get(t.name)
    if (!tok) return false
    if (t.axis === 'palette') return model.colorTokens.has(t.name) && model.paletteValues.has(tok.resolves)
    if (t.axis === 'spacing') return model.spacingScale?.has(tok.px) && model.spacingNameByPx.get(tok.px) === t.name
    if (t.axis === 'radius') return model.radiusScale?.has(tok.px) && model.radiusNameByPx.get(tok.px) === t.name
    if (t.axis === 'type') return model.fontPx.has(tok.px) && model.fontTokens.get(t.name) === tok.px
    if (t.axis === 'fonts') return model.fontFamilies?.size > 0
    return false
  }
  expect(recorded.length === 6 && recorded.every(declared), `[agreement] every token dna start records (${recorded.length}) is one dna check treats as declared (${JSON.stringify(recorded.filter((t) => !declared(t)).map((t) => t.name))})`)
  expect(![...model.varDefs].some((n) => model.dtcgTokens.has(n)), '[agreement] no DTCG token is a CSS custom property (varDefs stays CSS-only, #130)')
  // the token files declare their names on their own, as the CSS custom properties do — not
  // only through the identity `dna start` wrote
  const fromSources = await buildModel({ ...loadConfig(root), identity: null }, root)
  expect(recorded.filter((t) => t.axis === 'palette').every((t) => fromSources.colorTokens.has(t.name)) && recorded.filter((t) => t.axis === 'spacing').every((t) => fromSources.spacingScale?.has(fromSources.dtcgTokens.get(t.name).px)) && recorded.filter((t) => t.axis === 'type').every((t) => fromSources.fontTokens.has(t.name)), '[agreement] the model built from the token sources alone declares every recorded colour name, spacing step and type step')
  const audit = await quiet(() => runLint({ root, audit: true }))
  expect(!audit.ret.warnings.some((w) => w.rule === 'ghost-tokens'), '[agreement] ghost-tokens never reports a DTCG token')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [starter] discovery ──────────────────────────────────────────────────────────────────
{
  const root = project('starter', {
    'web/a.css': '.a { color: #ff8800; padding: 8px; }\n',
    'design/brand.tokens.json': { color: { $type: 'color', brand: { $value: '#ff8800' } } },
    'tokens/spacing.json': { spacing: { $type: 'dimension', sm: { $value: '8px' } } },
    'packages/ui/tokens.json': { color: { brand: { value: '#ff8800' } } },
    'tokens/broken.json': '{ "spacing": ',
    'web/data/settings.json': { color: { $value: '#000000' } }, // not a token-file name: not looked at
  })
  const { ret, out } = await quiet(() => runStart({ root, yes: true }))
  const written = JSON.parse(read(root, 'ds-lint.config.json'))
  expect(written.tokenSources.includes('design/brand.tokens.json') && written.tokenSources.includes('tokens/spacing.json'), `[starter] DTCG files are added to tokenSources (${JSON.stringify(written.tokenSources)})`)
  expect(!written.tokenSources.includes('packages/ui/tokens.json') && !written.tokenSources.includes('tokens/broken.json') && !written.tokenSources.includes('web/data/settings.json'), '[starter] a file that is not DTCG is not added')
  expect(/starter config written — ds-lint\.config\.json \(.*DTCG token files in tokenSources: \[design\/brand\.tokens\.json, tokens\/spacing\.json\]\)/.test(out), '[starter] the "starter config written" line lists them')
  expect(/⚠ not-dtcg: packages\/ui\/tokens\.json — no "\$value" anywhere, but objects with "value" — the Style Dictionary 3/.test(out), '[starter] a non-DTCG tokens.json is named not-dtcg with a one-line hint')
  expect(/⚠ parse-error: tokens\/broken\.json — not valid JSON/.test(out), '[starter] a candidate that is not JSON is named')
  expect(/color-brand: \{ value: "#ff8800"/.test(read(root, '.dna/identity.yaml')) && /spacingScale: \[8\]/.test(read(root, '.dna/identity.yaml')), '[starter] and the discovered tokens are in the identity')
  expect(ret.code === 0, '[starter] exit 0')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [mixed] CSS and DTCG: never a token repeated ───────────────────────────────────────
// Different names, same value: both kept. Same name, same value: one entry (the CSS one),
// said. Same name, different values: one entry (the CSS value), named conflicting-token-value
// by start, check and doctor. Two DTCG files, same path: the same rule, first file kept.
{
  const root = project('mixed', {
    'ds-lint.config.json': config(['web/tokens.css', 'tokens/*.json']),
    'web/tokens.css': ':root { --brand: #ff8800; --color-base-blue: #0066cc; --font-size-lg: 22px; }\n',
    'web/app.css': '.a { color: #ff8800; background: var(--brand); font-size: 22px; }\n',
    'tokens/a.json': { color: { $type: 'color', brand: { primary: { $value: '#ff8800' } }, base: { blue: { $value: { colorSpace: 'srgb', components: [0, 0.4, 0.8], hex: '#0066cc' } } } }, font: { size: { $type: 'dimension', lg: { $value: '20px' } } } },
    'tokens/b.json': { color: { $type: 'color', link: { $value: '{color.brand.primary}' }, brand: { primary: { $value: '#FF8800' } } } },
    'tokens/c.json': { color: { $type: 'color', brand: { primary: { $value: '#000000' } } } },
  })
  const first = await quiet(() => runStart({ root, yes: true }))
  const id1 = read(root, '.dna/identity.yaml')
  const parsed = parseIdentityText(id1)
  const keys = (block) => id1.split('\n').filter((l) => new RegExp(`^\\s+${block}:`).test(l)).length
  const skipped = first.ret.skipped?.files ?? []
  expect(!parsed.duplicateKeys.length, '[mixed] no duplicate key in identity.yaml')
  expect(/value: "#ff8800"/.test(entryLine(id1, 'brand')) && /value: "#ff8800"/.test(entryLine(id1, 'color-brand-primary')), '[mixed] the same colour under a CSS name and a DTCG name: both kept')
  expect(/resolves: "#ff8800"/.test(entryLine(id1, 'color-link')), '[mixed] an alias across two DTCG files resolves')
  expect(keys('color-base-blue') === 1 && /# declared$/.test(entryLine(id1, 'color-base-blue')) && !skipped.some((x) => /color\.base\.blue/.test(x.file)), '[mixed] one name, one value in CSS and DTCG: ONE entry, the CSS one, and no skip')
  expect(/ℹ 2 token name\(s\) declared by more than one source — one entry each, never two:/.test(first.out) && /color-base-blue: recorded from the CSS custom property --color-base-blue \(web\/tokens\.css:1\); DTCG token color\.base\.blue in tokens\/a\.json declares the same value/.test(first.out) && /· 2 token name\(s\) declared by more than one source — one entry each/.test(first.out), '[mixed] …and it is said: a line per token, saying which is recorded, and a count on the summary line')
  expect(/color-brand-primary: recorded from DTCG token color\.brand\.primary in tokens\/a\.json; DTCG token color\.brand\.primary in tokens\/b\.json declares the same value/.test(first.out), '[mixed] two DTCG files, one path, one value (#ff8800 / #FF8800): one entry, said')
  const typeConflict = skipped.find((x) => x.reason === 'conflicting-token-value' && x.file === 'tokens/a.json font.size.lg')
  expect(typeConflict && /--font-size-lg: "22px" \(web\/tokens\.css:1\), and as DTCG token font\.size\.lg in tokens\/a\.json: 20px — the CSS value is the one recorded/.test(typeConflict.detail) && /⚠ conflicting-token-value: 2 tokens:\n(?:      .*\n)*      tokens\/a\.json font\.size\.lg — font-size-lg is declared/.test(first.out), '[mixed] one name, two values: named conflicting-token-value with both values and both files')
  expect(keys('font-size-lg') === 1 && /value: "22"/.test(entryLine(id1, 'font-size-lg')) && !/"20"/.test(entryLine(id1, 'font-size-lg')), '[mixed] …and ONE entry holding the CSS value, never the DTCG one, never both')
  const pathConflict = skipped.find((x) => x.reason === 'conflicting-token-value' && x.file === 'tokens/c.json color.brand.primary')
  expect(pathConflict && /declared in tokens\/a\.json as "#ff8800" and here as "#000000" — the first \(in tokenSources order\) is recorded/.test(pathConflict.detail) && keys('color-brand-primary') === 1, '[mixed] two DTCG files, one path, two values: conflicting-token-value, the first file kept')
  expect(!/#000000/.test(id1), '[mixed] the conflicting value is not in the identity')
  // dna check and dna doctor name the conflicts too; check treats each name as declared once
  const checked = await quiet(() => runLint({ root, audit: true }))
  expect(checked.ret.skipped?.tokenConflictCount === 2 && /2 token\(s\) declared with conflicting values/.test(checked.out) && /⚠ conflicting-token-value: tokens\/a\.json font\.size\.lg/.test(checked.out) && !/^✓/m.test(checked.out.split('\n').find((l) => /ds-lint/.test(l)) ?? ''), `[mixed] dna check names each conflict and its headline is not a ✓ (${JSON.stringify(checked.out.split('\n').find((l) => /ds-lint/.test(l)))})`)
  const m = await buildModel(loadConfig(root), root)
  expect(!m.dtcgTokens.has('color-base-blue') && !m.dtcgTokens.has('font-size-lg') && m.fontTokens.get('font-size-lg') === 22 && m.varDefs.has('color-base-blue'), '[mixed] dna check reads each repeated name once: the CSS declaration')
  const doc = (await runDoctor({ root })).checks.find((c) => c.id === 'token-sources')
  expect(doc?.status === 'warn' && doc.tokenSources.conflicts.length === 2 && /2 conflicting-token-value: .*tokens\/a\.json font\.size\.lg/.test(doc.detail) && doc.tokenSources.alsoDeclared.length === 2, '[mixed] dna doctor lists the conflicts and the also-declared names')
  // byte-stable
  const second = await quiet(() => runStart({ root, force: true, yes: true }))
  const id2 = read(root, '.dna/identity.yaml')
  expect(second.ret.code === 0 && id2 === id1 && /identity unchanged/.test(second.out), '[mixed] dna start --force re-extracts byte-identically')
  await quiet(() => runStart({ root, force: true, yes: true }))
  expect(read(root, '.dna/identity.yaml') === id1, '[mixed] …and again on a second --force run')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [mixed] the theme's fontSize and DTCG, and two DTCG paths making one name ───────────────
{
  const root = project('mixed-theme', {
    'ds-lint.config.json': config(['tailwind.config.mjs', 'tokens.json'], { tokenAxes: [{ path: 'lg', axis: 'type' }, { path: 'xl', axis: 'type' }] }),
    'tailwind.config.mjs': "export default { theme: { fontSize: { lg: '20px', xl: '24px' } } }\n",
    'web/a.css': '.a { font-size: 20px; }\n',
    'tokens.json': {
      lg: { $type: 'dimension', $value: '20px' }, xl: { $type: 'dimension', $value: '30px' },
      'a-b': { $type: 'color', c: { $value: '#111111' } }, a: { $type: 'color', 'b-c': { $value: '#111111' } },
      'd-e': { $type: 'color', f: { $value: '#222222' } }, d: { $type: 'color', 'e-f': { $value: '#333333' } },
    },
  })
  const { ret, out } = await quiet(() => runStart({ root, yes: true }))
  const id = read(root, '.dna/identity.yaml')
  const skipped = ret.skipped?.files ?? []
  expect(/lg: recorded from theme\.fontSize\.lg in tailwind\.config\.mjs; DTCG token lg in tokens\.json declares the same value/.test(out) && id.split('\n').filter((l) => /^\s+lg:/.test(l)).length === 1, '[mixed] theme fontSize and DTCG, same size: one entry, said')
  expect(skipped.some((x) => x.reason === 'conflicting-token-value' && x.file === 'tokens.json xl' && /24px in tailwind\.config\.mjs's theme\.fontSize, and 30px as DTCG token xl/.test(x.detail)) && /^\s+xl: \{ value: "24"/m.test(id), '[mixed] theme fontSize and DTCG, two sizes: conflicting-token-value, the theme size kept')
  expect(id.split('\n').filter((l) => /^\s+a-b-c:/.test(l)).length === 1 && /a-b-c: recorded from DTCG token a-b\.c in tokens\.json; DTCG token a\.b-c in tokens\.json declares the same value/.test(out), '[mixed] two paths making one name, same value: one entry, said')
  expect(id.split('\n').filter((l) => /^\s+d-e-f:/.test(l)).length === 1 && skipped.some((x) => x.reason === 'conflicting-token-value' && x.file === 'tokens.json d.e-f'), '[mixed] two paths making one name, two values: one entry, conflicting-token-value')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [mixed] review round 1: CSS gives way only when CSS records the name itself ──────────
// The CSS Style Dictionary 4 emits for a DTCG file, both in tokenSources: dna records no NAMED
// entry for a radius or spacing custom property, or for a font stack, so the DTCG token is the
// one entry, and the CSS property is said to declare it too.
{
  const root = project('sd4', {
    'ds-lint.config.json': config(['web/tokens.css', 'tokens/design.tokens.json']),
    'web/tokens.css': ':root { --radius-sm: 4px; --radius-lg: 12px; --spacing-3: 12px; --spacing-5: 10px; --font-body: Inter, sans-serif; --color-x: 123 46% 34%; --color-y: 10 20% 30%; }\n',
    'web/a.css': '.a { color: hsl(var(--color-y)); }\n',
    'tokens/design.tokens.json': { radius: { $type: 'dimension', sm: { $value: '4px' }, lg: { $value: '12px' } }, spacing: { $type: 'dimension', 3: { $value: '12px' }, 5: { $value: '10px' } }, font: { $type: 'fontFamily', body: { $value: ['Inter', 'sans-serif'] } }, color: { $type: 'color', x: { $value: '#334455' }, y: { $value: '#445566' } } },
  })
  const { ret, out } = await quiet(() => runStart({ root, yes: true }))
  const id = read(root, '.dna/identity.yaml')
  const count = (name) => id.split('\n').filter((l) => new RegExp(`^\\s+${name}:`).test(l)).length
  expect(count('radius-sm') === 1 && count('radius-lg') === 1 && /spacingScale: \[10, 12\]/.test(id) && count('font-body') === 1, `[sd4] the DTCG radius, spacing and font tokens are recorded although CSS declares the same names (${id.split('\n').filter((l) => /radius-|spacingScale|font-body/.test(l)).map((l) => l.trim()).join(' | ')})`)
  expect((await runResolve({ root, value: '10px' })).matches.some((m) => m.token === 'spacing-5'), '[sd4] dna resolve 10px → spacing-5')
  expect(/radius-sm: recorded from DTCG token radius\.sm in tokens\/design\.tokens\.json; the CSS custom property --radius-sm \(web\/tokens\.css:1\) also declares it \("4px"\), and a radius custom property is counted as a radius value under no name/.test(out), '[sd4] the message says truthfully that the DTCG token is the one recorded, and why the CSS one is not')
  expect(count('color-x') === 1 && /value: "#334455"/.test(entryLine(id, 'color-x')) && /color-x: recorded from DTCG token color\.x .* also declares it \("123 46% 34%"\), and its value "123 46% 34%" is not a colour or a length dna reads/.test(out) && !(ret.skipped?.files ?? []).some((x) => x.reason === 'conflicting-token-value'), '[sd4] an unreadable CSS value is no conflict: the DTCG token is recorded, the CSS property named with its unread value')
  expect(count('color-y') === 1 && !parseIdentityText(id).duplicateKeys.length, '[sd4] a CSS value only start composes (corroborated HSL channels) still leaves one entry')
  const m = await buildModel(loadConfig(root), root)
  expect(['radius-sm', 'spacing-5', 'font-body', 'color-x', 'color-y'].every((n) => m.dtcgTokens.has(n)), '[sd4] dna check declares each of them once, as the DTCG token')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [mixed] review round 2: a READABLE different CSS value is a conflict, even unrecorded ────
{
  const root = project('readable-conflict', {
    'ds-lint.config.json': config(['web/styles/tokens.css', 'tokens/design.tokens.json']),
    'web/styles/tokens.css': ':root { --radius-md: 6px; --spacing-6: 20px; --font-body: Roboto, sans-serif; }\n',
    'web/app.css': '.a { border-radius: var(--radius-md); padding: var(--spacing-6); font-family: var(--font-body); }\n',
    'tokens/design.tokens.json': { radius: { $type: 'dimension', md: { $value: '8px' } }, spacing: { $type: 'dimension', 6: { $value: '24px' } }, font: { $type: 'fontFamily', body: { $value: ['Inter', 'sans-serif'] } } },
  })
  const { ret, out } = await quiet(() => runStart({ root, yes: true }))
  const conflicts = (ret.skipped?.files ?? []).filter((x) => x.reason === 'conflicting-token-value')
  const id = read(root, '.dna/identity.yaml')
  expect(conflicts.length === 3 && conflicts.every((x) => /the DTCG value is recorded, because dna records no named entry for this CSS property/.test(x.detail)) && /--radius-md: "6px" \(web\/styles\/tokens\.css:1\), and as DTCG token radius\.md in tokens\/design\.tokens\.json: 8px/.test(conflicts.map((x) => x.detail).join('\n')), `[readable] dna start names the 3 conflicts, both values and files, saying the DTCG value is recorded (${conflicts.length})`)
  expect(/^\s+radius-md: \{ value: "8"/m.test(id) && /spacingScale: \[24\]/.test(id) && /^\s+font-body: \{ value: "Inter"/m.test(id) && !/declared by more than one source/.test(out), '[readable] the DTCG tokens are still the recorded entries, and no "also declared" line for them')
  const checked = await quiet(() => runLint({ root, audit: true }))
  expect(checked.ret.skipped?.tokenConflictCount === 3 && /3 token\(s\) declared with conflicting values/.test(checked.out), '[readable] dna check counts the 3 conflicts on its ⚠ headline')
  const doc = (await runDoctor({ root })).checks.find((c) => c.id === 'token-sources')
  expect(doc?.status === 'warn' && doc.tokenSources.conflicts.length === 3, '[readable] dna doctor warns with the 3 conflicts')
  fs.rmSync(root, { recursive: true, force: true })
}
// doctor's conflict list is capped (the full list only in --json)
{
  const n = 12
  const tok = (v) => ({ c: { $type: 'color', ...Object.fromEntries(Array.from({ length: n }, (_, i) => [String(i + 1), { $value: v(i) }])) } })
  const root = project('doctor-cap', {
    'ds-lint.config.json': config(['tokens/a.json', 'tokens/b.json']),
    'web/a.css': '.a { color: #000000; }\n',
    'tokens/a.json': tok((i) => `#0000${String(i + 10)}`),
    'tokens/b.json': { c: { $type: 'color', ...Object.fromEntries(Array.from({ length: n }, (_, i) => [String(i + 1), { $value: `#ff00${String(i + 10)}` }])), extra: { $value: '#123456' } } },
  })
  await quiet(() => runStart({ root, yes: true }))
  const doc = (await runDoctor({ root })).checks.find((c) => c.id === 'token-sources')
  expect(doc.tokenSources.conflicts.length === n && /12 conflicting-token-value: (?:[^,]+, ){7}[^,]+, … and 4 more \(`--json` lists all 12\)/.test(doc.detail), `[doctor] the conflict list names the first 8 and how many more; --json holds all ${n}`)
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [noise] a large export: grouped, each hint once, capped, nothing lost ────────────────────
{
  const space = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [String(i + 1), { $value: `${(i + 1) * 2}px` }]))
  const root = project('noise', {
    'ds-lint.config.json': config(['tokens.json']),
    'web/a.css': '.a { color: #000000; }\n',
    'tokens.json': { size: { space: { $type: 'dimension', ...space }, other: { $type: 'dimension', a: { $value: '1px' } } }, color: { $type: 'color', brand: { $value: '#000000' } } },
  })
  const { ret, out } = await quiet(() => runStart({ root, yes: true }))
  const hint = 'add to ds-lint.config.json "tokenAxes": [{ "path": "size.space.*", "axis": "spacing" }]'
  expect(out.split(hint).length - 1 === 1 && /⚠ unmapped-dimension: 20 tokens — to place them, add to ds-lint\.config\.json "tokenAxes": \[\{ "path": "size\.space\.\*", "axis": "spacing" \}\]:/.test(out), '[noise] the 20 unmapped tokens of one glob are one group, its hint printed once')
  expect(out.split('\n').filter((l) => /^      tokens\.json size\.space\./.test(l)).length === 8 && /… and 12 more \(`dna start --force --all` lists them all/.test(out), '[noise] the group lists the first 8 and how many more')
  expect(/⚠ unmapped-dimension: tokens\.json size\.other\.a — "1px"/.test(out), '[noise] a group of one is the single line it always was')
  expect(/21 token\(s\) skipped \(21 unmapped-dimension\)/.test(out) && ret.skipped.files.filter((x) => x.reason === 'unmapped-dimension').length === 21, '[noise] nothing is dropped: the summary counts all 21, the result lists all 21')
  const allRun = await quiet(() => runStart({ root, force: true, all: true, yes: true }))
  expect(allRun.out.split('\n').filter((l) => /^      tokens\.json size\.space\./.test(l)).length === 20, '[noise] --all lists every one')
  const doc = (await runDoctor({ root })).checks.find((c) => c.id === 'token-sources')
  expect(doc.detail.length < 1500 && /21 unmapped-dimension \(tokens\.json size\.space\.1, tokens\.json size\.space\.2, tokens\.json size\.space\.3, … and 18 more \(`--json` lists all 21\)\)/.test(doc.detail) && doc.tokenSources.notRecorded.length === 21, `[noise] doctor: counts per reason, the first few, the full list only in --json (${doc.detail.length} chars)`)
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [review] declared, not observed; first-wins among accepted ones; $ref; negatives; font names ─
{
  const root = project('declared', { 'ds-lint.config.json': config(['tokens.json']), 'web/a.css': '.a { color: #000000; }\n', 'tokens.json': { radius: { $type: 'dimension', md: { $value: '6px' } } } })
  await quiet(() => runStart({ root, yes: true }))
  const doc = await runDoctor({ root })
  const checked = await quiet(() => runLint({ root, audit: true }))
  // (#359 — the observed colour #000000 is unreviewed; the radius token is not)
  const unreviewed = doc.checks.find((c) => c.id === 'unreviewed-values')?.unreviewedValues
  expect(unreviewed?.values.every((v) => v.axis !== 'radius') && !checked.ret.unreviewedValues?.counts.radius && JSON.stringify(unreviewed.counts) === JSON.stringify({ palette: 1 }), '[declared] a DTCG radius token is a declared value: not "unreviewed", not "dropped by --force"')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  const root = project('first-accepted', {
    'a.tokens.json': { x: { $value: '#ff0000' }, s: { $type: 'shadow', $value: { color: '#000000', offsetX: '0px', offsetY: '1px', blur: '2px', spread: '0px' } } },
    'b.tokens.json': { x: { $type: 'color', $value: '#ff0000' }, s: { $type: 'shadow', $value: { color: '#000000', offsetX: '0px', offsetY: '1px', blur: '2px', spread: '0px' } } },
  })
  const r = readDtcgSources([path.join(root, 'a.tokens.json'), path.join(root, 'b.tokens.json')], root, {})
  expect(r.tokens.some((t) => t.name === 'x' && t.file === 'b.tokens.json') && r.skips.some((x) => x.file === 'a.tokens.json x' && x.reason === 'invalid-token-value') && !r.skips.some((x) => x.reason === 'conflicting-token-value'), '[first-accepted] a rejected first declaration leaves the next valid one recorded, and is no conflict')
  // an alias resolves through the declaration that is recorded, not the rejected one
  fs.writeFileSync(path.join(root, 'a.tokens.json'), JSON.stringify({ x: { $value: '#00ff00' }, y: { $type: 'color', $value: '{x}' } }))
  const r2 = readDtcgSources([path.join(root, 'a.tokens.json'), path.join(root, 'b.tokens.json')], root, {})
  expect(r2.tokens.find((t) => t.name === 'y')?.resolves === '#ff0000', `[first-accepted] an alias to the path resolves through the recorded declaration (got ${r2.tokens.find((t) => t.name === 'y')?.resolves})`)
  const shadow = r.skips.filter((x) => / s$/.test(x.file))
  expect(shadow.length === 1 && shadow[0].reason === 'unsupported-token-type' && /declared again, with the same value, in b\.tokens\.json/.test(shadow[0].detail), '[first-accepted] two identical unsupported tokens are one skip naming both files, never "conflicting"')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  const root = project('ref-deep', { 'tokens.json': { base: { spacing: { $type: 'dimension', $value: { value: 16, unit: 'px' } } }, spacing: { $type: 'dimension', md: { $value: { value: { $ref: '#/base/spacing/$value/value' }, unit: 'px' } } }, loop: { $type: 'dimension', a: { $value: { value: { $ref: '#/loop/a/$value/value' }, unit: 'px' } } } } })
  const r = readDtcgSources([path.join(root, 'tokens.json')], root, {})
  expect(r.tokens.find((t) => t.name === 'spacing-md')?.px === 16, '[$ref] a $ref inside a value object (the spec\'s example) is followed')
  expect(r.skips.some((x) => x.file === 'tokens.json loop.a' && x.reason === 'unresolved-alias' && /reference cycle/.test(x.detail)), '[$ref] …with the same cycle guard')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  const root = project('negative', { 'ds-lint.config.json': config(['tokens.json']), 'web/a.css': '.a { color: #000000; }\n', 'tokens.json': { spacing: { $type: 'dimension', neg: { $value: '-4px' }, md: { $value: '8px' } } } })
  const { ret } = await quiet(() => runStart({ root, yes: true }))
  const id = read(root, '.dna/identity.yaml')
  expect(/spacingScale: \[8\]/.test(id) && ret.skipped.files.some((x) => x.file === 'tokens.json spacing.neg' && x.reason === 'negative-dimension'), '[negative] a negative size is named negative-dimension, never put in the scale')
  expect(!(await runResolve({ root, value: '4px' })).matches.some((m) => m.token === 'spacing-neg'), '[negative] …and never answers for the positive step')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  const root = project('font-name', {
    'ds-lint.config.json': config(['tokens.json']), 'web/a.css': '.a { color: #000000; }\n',
    'tokens.json': { typography: { code: { small: { $type: 'typography', $value: { fontFamily: 'Mono X', fontSize: '12px' } } }, family: { mono: { $type: 'fontFamily', $value: 'Mono X' } } } },
  })
  await quiet(() => runStart({ root, yes: true }))
  const id = read(root, '.dna/identity.yaml')
  expect(/^\s+typography-family-mono: \{ value: "Mono X"/m.test(id) && !/typography-code-small-fontFamily:/.test(id), '[font-name] the fonts entry takes the fontFamily token\'s name, not a typography part\'s')
  fs.rmSync(root, { recursive: true, force: true })
}
// ── [check] a run with no findings but one conflict: ⚠, never ✓ ───────────────────────────
{
  const root = project('clean-conflict', {
    'ds-lint.config.json': config(['web/tokens.css', 'tokens.json']),
    'web/tokens.css': ':root { --font-size-lg: 22px; }\n',
    'web/a.css': '.a { font-size: var(--font-size-lg); }\n.b { font-size: 22px; }\n',
    'tokens.json': { font: { size: { $type: 'dimension', lg: { $value: '20px' } } } },
  })
  await quiet(() => runStart({ root, yes: true }))
  const { ret, out } = await quiet(() => runLint({ root, audit: true }))
  const headline = out.split('\n').find((l) => /ds-lint/.test(l)) ?? ''
  expect(!ret.errors.length && !ret.warnings.length && /^⚠ ds-lint clean/.test(headline) && /1 token\(s\) declared with conflicting values/.test(headline), `[check] a clean run with one conflict has a ⚠ headline (${JSON.stringify(headline)})`)
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [modes] one token set exported once per mode ─────────────────────────────────────────
{
  const mode = (bg, fg, extra = {}) => ({ color: { $type: 'color', bg: { $value: bg }, fg: { $value: fg }, line: { $value: '#888888' }, ...extra } })
  const files = {
    'web/a.css': '.a { color: #111111; background: #fafafa; border-color: #888888; }\n',
    'tokens/one.tokens.json': mode('#fafafa', '#111111'),
    'tokens/two.tokens.json': mode('#111111', '#fafafa'),
  }
  // base chosen by listing order: `two` listed first is the base
  const root = project('modes', { ...files, 'ds-lint.config.json': config(['tokens/two.tokens.json', 'tokens/*.json']) })
  const first = await quiet(() => runStart({ root, yes: true }))
  const id1 = read(root, '.dna/identity.yaml')
  const skipped = first.ret.skipped?.files ?? []
  expect(/value: "#111111"/.test(entryLine(id1, 'color-bg')) && /declared as DTCG token color\.bg in tokens\/two\.tokens\.json/.test(entryLine(id1, 'color-bg')), '[modes] the shared paths are recorded from the base, the file listed first in tokenSources')
  expect(!skipped.some((x) => x.reason === 'conflicting-token-value') && !/declared by more than one source/.test(first.out), '[modes] a mode pair gives no conflicting-token-value and no also-declared line per token')
  expect(/ℹ token modes: tokens\/one\.tokens\.json declares the same 3 tokens as tokens\/two\.tokens\.json, 2 with different values \(another mode\?\): recorded from tokens\/two\.tokens\.json, the first in tokenSources; to use the other as the base, list it first in tokenSources/.test(first.out) && first.out.split('ℹ token modes').length === 2, '[modes] one ℹ line for the pair, with the files, the counts and the base')
  const again = await quiet(() => runStart({ root, force: true, yes: true }))
  expect(read(root, '.dna/identity.yaml') === id1 && /identity unchanged/.test(again.out), '[modes] --force is byte-stable on a second run')
  // check: the headline stays ✓, the pair rides on skipped.tokenModes; the other mode's values are in no entry
  const checked = await quiet(() => runLint({ root, audit: true }))
  const headline = checked.out.split('\n').find((l) => /ds-lint/.test(l)) ?? ''
  expect(/^✓ ds-lint clean/.test(headline) && checked.ret.skipped == null && checked.ret.tokenModes?.[0]?.base === 'tokens/two.tokens.json' && checked.ret.tokenModes[0].differing === 2, `[modes] dna check: a clean run with a mode pair keeps ✓ and \`skipped\` absent; the result carries a top-level tokenModes (${JSON.stringify(headline)})`)
  const mcp = { tools: {}, tool(name, _d, _s, h) { this.tools[name] = h } }
  checkToolGroup.register(mcp, async () => ({ root }))
  const payload = JSON.parse((await mcp.tools.dna_check({ audit: true, cwd: root })).content[0].text)
  expect(!('skipped' in payload) && payload.tokenModes?.[0]?.other === 'tokens/one.tokens.json', '[modes] dna_check carries the pair as top-level tokenModes, and no skipped')
  const model = await buildModel(loadConfig(root), root)
  expect(model.dtcgTokens.get('color-bg')?.resolves === '#111111' && model.dtcgTokens.get('color-bg').file === 'tokens/two.tokens.json', '[modes] dna check reads each shared name once, from the base')
  const doc = (await runDoctor({ root })).checks.find((c) => c.id === 'token-sources')
  expect(doc?.status === 'ok' && /token modes: tokens\/one\.tokens\.json declares the same 3 tokens/.test(doc.detail), '[modes] dna doctor mentions the pair at info level (ok, not warn)')
  // swapped by reordering
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify(config(['tokens/one.tokens.json', 'tokens/*.json'])))
  const swapped = await quiet(() => runStart({ root, force: true, yes: true }))
  expect(/value: "#fafafa"/.test(entryLine(read(root, '.dna/identity.yaml'), 'color-bg')) && /recorded from tokens\/one\.tokens\.json, the first in tokenSources/.test(swapped.out), '[modes] listing the other file first makes it the base')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // a mode file with ONE extra path is not a pair (the path sets must be equal), and a brand
  // override (core c.1..c.10, override c.1..c.3) is not a mode: per-token conflicts, loud
  const root = project('modes-not-equal', {
    'ds-lint.config.json': config(['tokens/*.json']),
    'web/a.css': '.a { color: #111111; }\n',
    'tokens/a.json': { color: { $type: 'color', bg: { $value: '#fafafa' }, fg: { $value: '#111111' } } },
    'tokens/b.json': { color: { $type: 'color', bg: { $value: '#111111' }, fg: { $value: '#fafafa' }, accent: { $value: '#ff0000' } } },
  })
  const { ret, out } = await quiet(() => runStart({ root, yes: true }))
  expect(!/token modes/.test(out) && (ret.skipped?.files ?? []).filter((x) => x.reason === 'conflicting-token-value').length === 2, '[modes] one extra path in one file: not a pair — a conflict per differing token')
  const core = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i + 1), { $value: `#0000${String(i + 10)}` }]))
  const override = Object.fromEntries(Array.from({ length: 3 }, (_, i) => [String(i + 1), { $value: `#ff00${String(i + 10)}` }]))
  const brand = project('modes-override', {
    'ds-lint.config.json': config(['tokens/core.json', 'tokens/brand.json']),
    'web/a.css': '.a { color: #000010; }\n',
    'tokens/core.json': { c: { $type: 'color', ...core } },
    'tokens/brand.json': { c: { $type: 'color', ...override } },
  })
  const b = await quiet(() => runStart({ root: brand, yes: true }))
  const checked = await quiet(() => runLint({ root: brand, audit: true }))
  expect(!/token modes/.test(b.out) && (b.ret.skipped?.files ?? []).filter((x) => x.reason === 'conflicting-token-value').length === 3 && checked.ret.skipped?.tokenConflictCount === 3 && !checked.ret.tokenModes, '[modes] core + brand override: not a pair — three ⚠ conflicts in start and check')
  fs.rmSync(brand, { recursive: true, force: true })
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // a near overlap is not a pair: each file has a path the other lacks → per-token conflicts as before
  const root = project('modes-near', {
    'ds-lint.config.json': config(['tokens/*.json']),
    'web/a.css': '.a { color: #111111; }\n',
    'tokens/a.json': { color: { $type: 'color', bg: { $value: '#fafafa' }, fg: { $value: '#111111' }, x: { $value: '#000001' } } },
    'tokens/b.json': { color: { $type: 'color', bg: { $value: '#111111' }, fg: { $value: '#fafafa' }, y: { $value: '#000002' } } },
  })
  const { ret, out } = await quiet(() => runStart({ root, yes: true }))
  expect((ret.skipped?.files ?? []).filter((x) => x.reason === 'conflicting-token-value').length === 2 && !/token modes/.test(out), '[modes] a near overlap that is not a pair still names a conflict per token')
  const one = project('modes-one', { 'tokens/a.json': { color: { $type: 'color', bg: { $value: '#fafafa' } } }, 'tokens/b.json': { color: { $type: 'color', bg: { $value: '#111111' } } } })
  expect(!readDtcgSources([path.join(one, 'tokens/a.json'), path.join(one, 'tokens/b.json')], one, {}).modes.length, '[modes] one shared path is not a pair (at least 2)')
  const same = project('modes-same', { 'tokens/a.json': { color: { $type: 'color', bg: { $value: '#fafafa' }, fg: { $value: '#111111' } } }, 'tokens/b.json': { color: { $type: 'color', bg: { $value: '#fafafa' }, fg: { $value: '#111111' } } } })
  expect(!readDtcgSources([path.join(same, 'tokens/a.json'), path.join(same, 'tokens/b.json')], same, {}).modes.length, '[modes] two files with every value the same are not a pair (no value differs)')
  for (const d of [root, one, same]) fs.rmSync(d, { recursive: true, force: true })
}
{
  // starter discovery: the pair's files are listed by path, in path order, and the pair is said once
  const root = project('modes-starter', {
    'web/a.css': '.a { color: #111111; }\n',
    'tokens/b.tokens.json': { color: { $type: 'color', bg: { $value: '#111111' }, fg: { $value: '#fafafa' } } },
    'tokens/a.tokens.json': { color: { $type: 'color', bg: { $value: '#fafafa' }, fg: { $value: '#111111' } } },
  })
  const { out } = await quiet(() => runStart({ root, yes: true }))
  const written = JSON.parse(read(root, 'ds-lint.config.json'))
  expect(JSON.stringify(written.tokenSources.filter((f) => /tokens\//.test(f))) === JSON.stringify(['tokens/a.tokens.json', 'tokens/b.tokens.json']), `[modes] the starter config lists each file of the pair by path, in path order (${JSON.stringify(written.tokenSources)})`)
  // (#407: said once — the ℹ line names the pair, the base and how to swap; the starter-config line counts it)
  expect(/ℹ token modes: tokens\/b\.tokens\.json declares the same 2 tokens as tokens\/a\.tokens\.json, 2 with different values \(another mode\?\): recorded from tokens\/a\.tokens\.json, the first in tokenSources; to use the other as the base, list it first in tokenSources/.test(out) && /; token modes: 1 pair, see above\)\. /.test(out) && !/declare the same tokens with different values/.test(out), '[modes] the ℹ line names the pair, the base and how to swap; the starter-config line says "1 pair, see above"')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [unsupported] a token source of a type no reader takes is named ──────────────────────
{
  const root = project('unsupported', {
    'ds-lint.config.json': config(['web/tokens.css', 'tokens.yaml']),
    'web/tokens.css': ':root { --brand: #ff8800; }\n',
    'web/a.css': '.a { color: var(--brand); }\n',
    'tokens.yaml': 'color:\n  brand: "#ff8800"\n',
  })
  const started = await quiet(() => runStart({ root, yes: true }))
  expect(/⚠ unsupported-token-source: tokens\.yaml — a \.yaml file/.test(started.out) && /⚠ identity created/.test(started.out), '[unsupported] dna start names it (and does not print a ✓)')
  const checked = await quiet(() => runLint({ root, audit: true }))
  expect(/⚠ unsupported-token-source: tokens\.yaml/.test(checked.out) && checked.ret.skipped?.tokenFiles?.some((x) => x.reason === 'unsupported-token-source'), '[unsupported] dna check names it')
  const doc = (await runDoctor({ root })).checks.find((c) => c.id === 'token-sources')
  expect(doc?.status === 'warn' && /unsupported-token-source: tokens\.yaml/.test(doc.detail), '[unsupported] dna doctor names it')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [doctor] ─────────────────────────────────────────────────────────────────────────────
{
  const root = project('doctor', {
    'ds-lint.config.json': config(['tokens/*.json', 'tokens/*.tokens'], { tokenAxes: [{ path: 'space.*', axis: 'spacing' }] }),
    'web/a.css': '.a { color: #ff8800; }\n',
    'tokens/good.json': { color: { $type: 'color', brand: { $value: '#ff8800' } }, space: { $type: 'dimension', md: { $value: '12px' } } },
    'tokens/legacy.tokens': { color: { brand: { value: '#ff8800' } } },
  })
  await quiet(() => runStart({ root, yes: true }))
  const doc = await runDoctor({ root })
  const line = doc.checks.find((c) => c.id === 'token-sources')
  expect(line?.status === 'warn' && /1 of 2 DTCG token file\(s\) read/.test(line.detail) && /not-dtcg: tokens\/legacy\.tokens/.test(line.detail), `[doctor] token-sources names the token file it did not read (${line?.detail})`)
  expect(line.tokenSources.byAxis.palette === 1 && line.tokenSources.byAxis.spacing === 1, '[doctor] and counts what it read per axis (tokenAxes applied)')
  fs.unlinkSync(path.join(root, 'tokens/legacy.tokens'))
  const ok = (await runDoctor({ root })).checks.find((c) => c.id === 'token-sources')
  expect(ok?.status === 'ok' && !ok.fix, '[doctor] ok, with no fix, when every token file and token is read')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [baseline] projects with no JSON token file: byte-identical to dev before #328 ─────────
{
  const baseline = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/no-json-token-baseline.json'), 'utf8'))
  const now = captureNoJson(BIN, { oldEngine: true }) // #694: the baseline is the old engine's (dev before #328)
  for (const [name, runs] of Object.entries(baseline)) {
    for (const [what, text] of Object.entries(runs)) {
      // #666 — the closing `or dna allow …` option on an off-system line is asserted in test/spec-value-path.test.mjs
      const strip = (t) => String(t).replace(/ \(or dna allow [^\n]*? --why "<reason>"\)/g, '').replace(/; or dna allow [^\n]*? --why "<reason>"\)/g, ')')
      const same = strip(now[name]?.[what]) === strip(text)
      if (!same) {
        const a = String(text).split('\n'), b = String(now[name]?.[what] ?? '').split('\n')
        const i = a.findIndex((l, k) => l !== b[k])
        console.log(`      first difference, line ${i + 1}:\n        dev:  ${JSON.stringify(a[i])}\n        now:  ${JSON.stringify(b[i])}`)
      }
      expect(same, `[baseline] ${name}: ${what} is byte-identical to dev before #328`)
    }
  }
}

console.log(failures ? `\n✗ dtcg-token-sources: ${failures} failure(s)\n` : '\n✓ dtcg-token-sources: all checks passed\n')
process.exit(failures ? 1 : 0)
