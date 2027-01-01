#!/usr/bin/env node
/**
 * Issue #539 (M3, ADR-0006 §2) — the learned system: three tiers (declared, convention, suspect),
 * declared outranks usage, small repos, the inferred grid, and the `learn` config key.
 *
 *   [declared]   a value a system source, a default, an adoption or a recorded entry declares;
 *                an identity entry that only records usage (`# seen …`) declares nothing
 *   [convention] not declared, at least N uses in at least M files
 *   [suspect]    everything else used
 *   [near]       a frequent value within ΔE 2 / 2px of a declared value is no convention
 *   [small]      below K files or U uses, or with no counts: no convention tier
 *   [grid]       inferred (4px, 5px, 10px, 8px, a share of the uses), from the declared values
 *                without counts, too few values, pinned by `learn.grid`
 *   [config]     `learn` validated: defaults, values used, every bad value named
 *   [cli]        `dna check` prints the tiers and the grid (learned engine), a usage.json not
 *                read, and a `learn` key on the old engine
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { learn, readLearnConfig, LEARN_DEFAULTS } from '../core/learn.mjs'
import { learnedTiers, inferGrid, learnedLines, gridLine, primaryOfStack } from '../core/learn-tiers.mjs'
import { declaredSystem, learnedSystem } from '../core/system-declared.mjs'
import { buildModel, loadConfig } from '../core/index.mjs'
import { parseIdentityText } from '../core/identity.mjs'

let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nlearn: three tiers, the inferred grid, the learn config (issue #539)')

/** usage from `[kind, prop, value, unit?, files: [name], usesPerFile = 1]` rows */
function usageOf(rows) {
  const byFile = new Map()
  for (const [kind, prop, value, unit, files, per = 1] of rows) {
    for (const f of files) {
      const list = byFile.get(f) ?? []
      for (let i = 0; i < per; i++) list.push({ file: f, line: 1, kind, prop, value, ...(unit ? { unit } : {}) })
      byFile.set(f, list)
    }
  }
  return learn([...byFile])
}
const files = (n, p = 'f') => Array.from({ length: n }, (_, i) => `${p}${i}.tsx`)
/** enough unrelated declared uses that the repo is not small (K = 10 files, U = 50 uses) */
const BULK = [['spacing', 'p', 16, 'px', files(10, 'bulk'), 5]]
const DECLARED = {
  names: new Map([['brand', 'source']]),
  color: { names: new Map([['brand', 'source'], ['slate-500', 'default']]), values: [{ value: '#123456', origin: 'source' }] },
  spacing: [{ px: 16, origin: 'source' }, { px: 24, origin: 'default' }, { px: 40, origin: 'adopted' }],
  fontSize: [{ px: 14, origin: 'source' }],
  radius: [{ px: 4, origin: 'identity' }, { px: 9999, value: '9999px', origin: 'idiom' }, { value: '50%', origin: 'idiom' }],
  fontFamily: new Map([['inter', 'source']]),
}
const LIMITS = readLearnConfig({})
const NEAR = { colorDeltaE: 2, lengthPx: 2 }
const tierOf = (t, kind, value) => t.values.find((v) => v.kind === kind && v.value === value)

// ── declared / convention / suspect ─────────────────────────────────────────────────────────
{
  const u = usageOf([
    ...BULK,
    ['color', 'bg', '#123456', null, ['a.tsx']],            // declared by value (a source)
    ['color', 'color', '#123456', null, ['b.css']],         // the same value under another prop: one value
    ['color', 'bg', 'slate-500', null, ['a.tsx']],          // declared by name (a default)
    ['ref', 'bg', 'brand', null, ['a.tsx']],                // a reference to a declared name
    ['spacing', 'p', 24, 'px', ['a.tsx']],                  // declared (a default)
    ['spacing', 'm', -40, 'px', ['a.tsx']],                 // declared (adopted), by magnitude
    ['spacing', 'gap', 0, 'px', ['a.tsx']],                 // zero
    ['radius', 'rounded', '50%', null, ['a.tsx']],          // an idiom, as written
    ['fontFamily', 'font-family', { items: [{ type: 'family', name: 'Inter' }, { type: 'generic', name: 'sans-serif' }] }, null, ['a.css']],
    ['fontFamily', 'font-family', { items: [{ type: 'generic', name: 'monospace' }] }, null, ['a.css']],
    ['color', 'bg', '#ff00aa', null, files(3, 'c')],        // 3 uses in 3 files: convention
    ['spacing', 'p', 52, 'px', files(2, 's'), 2],           // 4 uses in 2 files: convention
    ['color', 'bg', '#00ff00', null, ['one.tsx'], 5],       // 5 uses in 1 file: suspect (M)
    ['color', 'bg', '#0000ff', null, files(2, 'd')],        // 2 uses in 2 files: suspect (N)
    ['fontFamily', 'font-family', { items: [{ type: 'family', name: 'Comic Sans' }] }, null, ['x.css']],
    ['ref', 'bg', 'nowhere', null, ['x.tsx']],
  ])
  const t = learnedTiers(u, DECLARED, { limits: LIMITS, near: NEAR })
  expect(t.conventionTier && t.reason === null, '[declared] a repo of 10+ files and 50+ uses has a convention tier', JSON.stringify({ f: u.styleBearingFiles, u: u.uses }))
  const c = tierOf(t, 'color', '#123456')
  expect(c?.tier === 'declared' && c.declaredBy === 'source' && c.uses === 2 && c.props.size === 2, '[declared] a colour a source declares, under two props: one declared value, 2 uses', JSON.stringify(c && { ...c, files: [...c.files], props: [...c.props] }))
  expect(tierOf(t, 'color', 'slate-500')?.declaredBy === 'default', '[declared] a colour declared by name (a framework default)')
  expect(tierOf(t, 'ref', 'brand')?.tier === 'declared', '[declared] a reference to a declared name')
  expect(tierOf(t, 'spacing', '24px')?.declaredBy === 'default' && tierOf(t, 'spacing', '-40px')?.declaredBy === 'adopted', '[declared] spacing a default and an adoption declare (a negative value by its magnitude)')
  expect(tierOf(t, 'spacing', '0px')?.declaredBy === 'zero', '[declared] zero is declared')
  expect(tierOf(t, 'radius', '50%')?.declaredBy === 'idiom', '[declared] a radius idiom')
  expect(tierOf(t, 'fontFamily', 'inter, sans-serif')?.declaredBy === 'source' && tierOf(t, 'fontFamily', 'monospace')?.declaredBy === 'generic', '[declared] a font list by its primary family; generic names only are declared')
  const conv = tierOf(t, 'color', '#ff00aa')
  expect(conv?.tier === 'convention' && conv.uses === 3 && conv.files.size === 3, '[convention] 3 uses in 3 files, not declared, not near: a convention')
  expect(tierOf(t, 'spacing', '52px')?.tier === 'convention', '[convention] 4 uses in 2 files (52px, 12px off any step)')
  expect(tierOf(t, 'color', '#00ff00')?.tier === 'suspect', '[suspect] 5 uses in 1 file (M = 2): suspect')
  expect(tierOf(t, 'color', '#0000ff')?.tier === 'suspect', '[suspect] 2 uses in 2 files (N = 3): suspect')
  expect(tierOf(t, 'fontFamily', 'comic sans')?.tier === 'suspect' && tierOf(t, 'ref', 'nowhere')?.tier === 'suspect', '[suspect] an undeclared family, an undeclared name, used once')
  const sum = t.counts.declared.values + t.counts.convention.values + t.counts.suspect.values
  expect(sum === t.values.length && t.counts.declared.uses + t.counts.convention.uses + t.counts.suspect.uses === u.uses, '[tiers] every value is in exactly one tier; the uses add up')
  expect([...u.entries.keys()].every((k) => t.tierOf.get(k)?.tier), '[tiers] every usage entry maps to its value')
  const n1 = learnedTiers(u, DECLARED, { limits: readLearnConfig({ learn: { conventionMinUses: 2, conventionMinFiles: 2 } }), near: NEAR })
  expect(tierOf(n1, 'color', '#0000ff')?.tier === 'convention', '[config] conventionMinUses 2: 2 uses in 2 files is a convention')
  const m1 = learnedTiers(u, DECLARED, { limits: readLearnConfig({ learn: { conventionMinFiles: 1 } }), near: NEAR })
  expect(tierOf(m1, 'color', '#00ff00')?.tier === 'convention', '[config] conventionMinFiles 1: 5 uses in 1 file is a convention')
}

// ── near-miss: declared outranks usage ──────────────────────────────────────────────────────
{
  const u = usageOf([
    ...BULK,
    ['color', 'bg', '#123457', null, files(4, 'n')],        // ΔE ≈ 0.3 from #123456
    ['color', 'bg', '#ff0000', null, files(4, 'r')],        // far from it
    ['spacing', 'p', 17, 'px', files(4, 'l')],              // 1px from 16
    ['spacing', 'p', 18, 'px', files(4, 'k')],              // 2px from 16: within
    ['spacing', 'p', 19, 'px', files(4, 'j')],              // 3px: not
    ['fontSize', 'text', 15, 'px', files(4, 't')],          // 1px from 14
    ['radius', 'rounded', 5, 'px', files(4, 'q')],          // 1px from 4
  ])
  const t = learnedTiers(u, DECLARED, { limits: LIMITS, near: NEAR })
  const c = tierOf(t, 'color', '#123457')
  expect(c?.tier === 'suspect' && c.notConvention === 'near-miss' && c.near?.value === '#123456' && c.near.unit === 'ΔE' && c.near.distance <= 2, '[near] colour: a frequent value ΔE ≤ 2 from a declared one is a suspect, naming it', JSON.stringify(c?.near))
  expect(tierOf(t, 'color', '#ff0000')?.tier === 'convention', '[near] colour: a frequent value far from any declared one is a convention')
  const l17 = tierOf(t, 'spacing', '17px'), l18 = tierOf(t, 'spacing', '18px'), l19 = tierOf(t, 'spacing', '19px')
  expect(l17?.tier === 'suspect' && l17.near?.value === '16px' && l17.near.distance === 1 && l17.near.unit === 'px', '[near] length: 1px from a declared step is a suspect', JSON.stringify(l17?.near))
  expect(l18?.tier === 'suspect' && l18.near?.distance === 2, '[near] length: exactly 2px off is within the distance')
  expect(l19?.tier === 'convention' && !l19.near, '[near] length: 3px off is a convention')
  expect(tierOf(t, 'fontSize', '15px')?.near?.value === '14px' && tierOf(t, 'radius', '5px')?.near?.value === '4px', '[near] type and radius are measured on their own axis')
  expect(t.nearMisses.length === 5 && t.nearMisses.every((g) => g.notConvention === 'near-miss'), '[near] the near misses are listed (5)', t.nearMisses.map((g) => g.value).join(' '))
  const wide = learnedTiers(u, DECLARED, { limits: LIMITS, near: { colorDeltaE: 2, lengthPx: 3 } })
  expect(tierOf(wide, 'spacing', '19px')?.tier === 'suspect', '[near] the distance is the `nearMatch.lengthPx` one (3px: 19px is a near miss)')
  const lines = learnedLines(t, u).map((l) => l.text)
  expect(lines.some((l) => /^not a convention: color #123457 \(bg; 4 uses in 4 files\) is within ΔE 0\.\d of the declared #123456 — probably meant #123456/.test(l)), '[near] the report says what it probably meant', lines.join('\n'))
  expect(lines.some((l) => /^… and 0 more/.test(l)) === false && lines.filter((l) => /^not a convention:/.test(l)).length === 5, '[near] five near misses: five lines, no "more" line')
  const many = usageOf([...BULK, ...[17, 18, 15, 14].flatMap((px) => [['spacing', 'm', px, 'px', files(3, `m${px}`)]]), ['spacing', 'gap', 39, 'px', files(3, 'g')], ['spacing', 'gap', 41, 'px', files(3, 'h')]])
  const tm = learnedTiers(many, DECLARED, { limits: LIMITS, near: NEAR })
  const ml = learnedLines(tm, many).map((l) => l.text)
  expect(tm.nearMisses.length === 6 && ml.filter((l) => /^not a convention:/.test(l)).length === 5 && ml.some((l) => /^… and 1 more not a convention/.test(l)), '[near] past five, the rest are counted', ml.join('\n'))
}

// ── small repo / no counts ──────────────────────────────────────────────────────────────────
{
  const u = usageOf([['color', 'bg', '#ff00aa', null, files(9, 'c'), 5]]) // 45 uses in 9 files
  const t = learnedTiers(u, DECLARED, { limits: LIMITS, near: NEAR })
  expect(!t.conventionTier && t.reason === 'small-repo' && tierOf(t, 'color', '#ff00aa')?.tier === 'suspect', '[small] 9 files: no convention tier, a frequent value stays suspect')
  const lines = learnedLines(t, u).map((l) => l.text)
  expect(/^small repo: 9 style-bearing files, 45 uses/.test(lines[0]) && /no convention tier/.test(lines[1]), '[small] the report says so', lines.join('\n'))
  const k = learnedTiers(u, DECLARED, { limits: readLearnConfig({ learn: { smallRepoFiles: 9, smallRepoUses: 45 } }), near: NEAR })
  expect(k.conventionTier && tierOf(k, 'color', '#ff00aa')?.tier === 'convention', '[small] smallRepoFiles 9 / smallRepoUses 45: a convention tier')
  const none = learnedTiers(null, DECLARED, { limits: LIMITS, near: NEAR })
  expect(!none.conventionTier && none.reason === 'no-usage' && none.values.length === 0, '[small] no usage counts: no convention tier')
  expect(learnedLines(none, null).some((l) => l.mark === '⚠' && /^no usage counts \(\.dna\/usage\.json\) — run `dna check --audit --record` once/.test(l.text)), '[small] ...said as a warning, with the command that writes the file (#694)')
}

// ── grid ────────────────────────────────────────────────────────────────────────────────────
{
  const g = (pairs) => inferGrid(new Map(pairs))
  const g4 = g([[4, 10], [8, 10], [12, 10], [16, 10], [24, 5]])
  expect(g4.px === 4 && g4.how === 'all', '[grid] 4, 8, 12, 16, 24: a 4px grid', JSON.stringify(g4))
  expect(g([[5, 3], [10, 3], [15, 3], [20, 3]]).px === 5, '[grid] 5, 10, 15, 20: a 5px grid')
  expect(g([[10, 3], [20, 3], [30, 3], [40, 3]]).px === 10, '[grid] 10, 20, 30, 40: a 10px grid')
  expect(g([[8, 3], [16, 3], [24, 3], [32, 3]]).px === 8, '[grid] 8, 16, 24, 32: an 8px grid')
  const share = g([[4, 30], [8, 30], [12, 20], [16, 15], [6, 5]])
  expect(share.px === 4 && share.how === 'share' && share.share === 0.95, '[grid] 95% of the uses on 4px multiples: a 4px grid, not 2px (the mode, not the divisor)', JSON.stringify(share))
  expect(g([[4, 1], [6, 1], [9, 1]]).px === null, '[grid] no step holds 90%: none')
  expect(g([[12, 9]]).px === null && g([[12, 9]]).few, '[grid] one value: too few for a grid')

  const u = usageOf([...BULK, ['spacing', 'p', 8, 'px', files(10, 'e')], ['spacing', 'm', 24, 'px', files(10, 'e')], ['spacing', 'p', 13, 'px', ['odd.tsx']]])
  const t = learnedTiers(u, DECLARED, { limits: LIMITS, near: NEAR })
  expect(t.grid.px === 8 && t.grid.from === 'usage' && t.grid.how === 'all', '[grid] from the declared and convention values in use (8, 16, 24 — the suspect 13px left out)', JSON.stringify(t.grid))
  expect(/^grid: 8px — inferred: every one of the 70 uses of 3 declared or convention spacing values is a multiple of 8px/.test(gridLine(t.grid)), '[grid] the line names the grid and how it was found', gridLine(t.grid))
  const pinned = learnedTiers(u, DECLARED, { limits: readLearnConfig({ learn: { grid: 4 } }), near: NEAR })
  expect(pinned.grid.px === 4 && pinned.grid.how === 'pinned' && pinned.grid.inferred === 8, '[grid] learn.grid pins it', JSON.stringify(pinned.grid))
  expect(/^grid: 4px — pinned by "learn\.grid" in the ds-lint config \(.* give 8px\)/.test(gridLine(pinned.grid)), '[grid] ...and the line says so, with what the uses give', gridLine(pinned.grid))
  const dec = learnedTiers(null, { spacing: [{ px: 6, origin: 'source' }, { px: 12, origin: 'source' }, { px: 18, origin: 'source' }, { px: 4, origin: 'default' }] }, { limits: LIMITS, near: NEAR })
  expect(dec.grid.px === 6 && dec.grid.from === 'declared', '[grid] no counts: from the spacing the project declares (the defaults left out)', JSON.stringify(dec.grid))
  const nothing = learnedTiers(null, { spacing: [{ px: 4, origin: 'default' }] }, { limits: LIMITS, near: NEAR })
  expect(nothing.grid.px === null && /pin one with "learn": \{ "grid": <px> \}/.test(gridLine(nothing.grid)), '[grid] nothing to infer from: none, and how to pin one', gridLine(nothing.grid))
}

// ── config ──────────────────────────────────────────────────────────────────────────────────
{
  const d = readLearnConfig({})
  expect(d.N === 3 && d.M === 2 && d.K === 10 && d.U === 50 && d.grid === null && d.problems.length === 0, '[config] no key: N=3, M=2, K=10, U=50, no pinned grid')
  expect(JSON.stringify(LEARN_DEFAULTS) === '{"conventionMinUses":3,"conventionMinFiles":2,"smallRepoFiles":10,"smallRepoUses":50}', '[config] the documented defaults')
  const v = readLearnConfig({ learn: { conventionMinUses: 5, conventionMinFiles: 3, smallRepoFiles: 0, smallRepoUses: 0, grid: 8 } })
  expect(v.N === 5 && v.M === 3 && v.K === 0 && v.U === 0 && v.grid === 8 && !v.problems.length, '[config] every key read as written')
  const bad = readLearnConfig({ learn: { conventionMinUses: 0, conventionMinFiles: 1.5, smallRepoFiles: -1, smallRepoUses: '50', grid: 0, typo: 1 } })
  expect(bad.N === 3 && bad.M === 2 && bad.K === 10 && bad.U === 50 && bad.grid === null, '[config] a bad value: the default is used')
  const p = bad.problems.join('\n')
  expect(bad.problems.length === 6 && /"learn\.conventionMinUses" is 0, not a whole number of 1 or more — the default 3 is used/.test(p) && /"learn\.conventionMinFiles" is 1\.5/.test(p) && /"learn\.smallRepoFiles" is -1, not a whole number of 0 or more/.test(p) && /"learn\.smallRepoUses" is "50"/.test(p) && /"learn\.grid" is 0, not a number of px above 0 — the grid is inferred instead/.test(p) && /a key nothing reads: "typo"/.test(p), '[config] each bad value named in one line', p)
  for (const l of [[], 'x', null, 3]) expect(readLearnConfig({ learn: l }).problems.length === 1 && /config "learn" is .*, not an object/.test(readLearnConfig({ learn: l }).problems[0]), `[config] learn: ${JSON.stringify(l)} is named, the defaults used`)
  expect(readLearnConfig({ learn: { grid: null } }).problems.length === 0, '[config] grid: null is "not pinned"')
}

// ── through the model and the CLI ───────────────────────────────────────────────────────────
const BIN = new URL('../bin/dna.mjs', import.meta.url).pathname
const tmps = []
function project(files, cfg = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-539-'))
  tmps.push(root)
  const all = { 'ds-lint.config.json': JSON.stringify({ engine: 'learned', includePaths: ['app'], tokenSources: ['app/tokens.css'], ...cfg }), ...files }
  for (const [f, c] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  return root
}
const dna = (root, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8' })
{
  const src = { 'app/tokens.css': ':root { --brand: #123456; --space-2: 8px; --space-4: 16px; }\n' }
  for (let i = 0; i < 10; i++) src[`app/c${i}.css`] = `.c${i} { color: #123457; padding: 8px; margin: 16px; gap: 24px; background: #ff00aa; }\n`
  const root = project(src)
  fs.mkdirSync(path.join(root, '.dna'))
  // an identity entry that only records usage, and one adopted
  fs.writeFileSync(path.join(root, '.dna/identity.yaml'), 'palette:\n  pink: { value: "#ff00aa", from: code }   # seen 10× in usage, declared nowhere — REVIEW: token or delete\n  kept: { value: "#00ff00", from: "dna allow", reason: "x" }\n')
  const cfg = loadConfig(root)
  const m = await buildModel(cfg, root)
  const d = declaredSystem(m, cfg)
  const vals = d.color.values.map((x) => `${x.value}:${x.origin}`)
  expect(vals.includes('#123456:source') && vals.includes('#00ff00:adopted') && !vals.some((x) => x.startsWith('#ff00aa')), '[declared] the model: a custom property\'s colour and an adoption declare; an observed entry does not', vals.join(' '))
  expect(d.spacing.some((s) => s.px === 8 && s.origin === 'source') && d.names.get('space-2') === 'source', '[declared] the model: a custom property\'s length and name')
  const r = dna(root, 'check', '--record', '--audit')
  const out = r.stdout
  expect(/ℹ learned system: 5 values in use — 2 declared, 2 convention \(at least 3 uses in at least 2 files\), 1 suspect \(learned engine\)/.test(out), '[cli] check --audit prints the tiers', out)
  expect(/ℹ not a convention: color #123457 \(color; 10 uses in 10 files\) is within ΔE 0\.\d of the declared #123456/.test(out), '[cli] ...the near miss', out)
  expect(/ℹ grid: 8px — inferred: every one of the 30 uses of 3 declared or convention spacing values is a multiple of 8px/.test(out), '[cli] ...and the grid', out)
  const m2 = await buildModel(loadConfig(root), root)
  const t = learnedSystem(m2, loadConfig(root), m2.usage)
  expect(m2.usage && t.counts.convention.values === 2 && t.counts.suspect.values === 1, '[cli] the counts written, read back by the model, give the same tiers', JSON.stringify(t.counts))
  // a usage.json not read is said, once
  fs.writeFileSync(path.join(root, '.dna/usage.json'), '{"version":9}\n')
  const pr = dna(root, 'check', '--record', '--audit')
  expect(pr.stdout.split('\n').filter((l) => /usage\.json is not read: its "version" is 9/.test(l)).length === 1 && /this run wrote it again/.test(pr.stdout), '[cli] a usage.json not read is said in one line (and rewritten by --audit)', pr.stdout)
  // the old engine: a `learn` key is named as not used, nothing else
  const old = project({ 'app/a.css': '.a { padding: 8px; }\n', 'app/tokens.css': ':root { --x: 8px; }\n' }, { engine: 'old', learn: { grid: 8 } })
  const o = dna(old, 'check', '--record', '--audit')
  expect(/⚠ config "learn" is read by the learned engine only, and the engine is "old" — it is not used/.test(o.stdout) && !/learned system:|grid:/.test(o.stdout), '[cli] old engine: a learn key is named as not used; no learned lines', o.stdout)
  const bad = project({ 'app/a.css': '.a { padding: 8px; }\n', 'app/tokens.css': ':root { --x: 8px; }\n' }, { learn: { conventionMinUses: 'many' } })
  const b = dna(bad, 'check', '--record', '--audit')
  expect(/⚠ config "learn\.conventionMinUses" is "many", not a whole number of 1 or more — the default 3 is used/.test(b.stdout), '[cli] a bad learn value is named on check', b.stdout)
  const doc = JSON.parse(dna(bad, 'doctor', '--json').stdout).checks.find((c) => c.id === 'rules')
  expect(doc.status === 'warn' && /learn\.conventionMinUses/.test(doc.detail) && /write "learn" as/.test(doc.fix), '[cli] ...and on doctor\'s rules line, with the fix', JSON.stringify(doc))
}
// an observed entry is told apart by dna's own generated note, wherever a human note sits beside it
{
  const id = parseIdentityText([
    'palette:',
    '  pink: { value: "#ff00aa", from: code }   # checked with design · seen 10× in usage, declared nowhere — REVIEW: token or delete',
    '  blue: { value: "#0000ff", from: code }   # seen 3× in usage, declared nowhere',
    '  teal: { value: "#008080", from: code }   # seen on the mockups',
    '  navy: { value: "#000080", from: code }   # declared',
    '',
  ].join('\n'))
  const v = declaredSystem({}, { identity: id }).color.values.filter((x) => x.origin !== 'keyword').map((x) => x.value).sort()
  expect(JSON.stringify(v) === '["#000080","#008080"]', '[declared] an observed entry declares nothing, with a human note in front of dna\'s `seen` note too; a human note that starts "seen" is not dna\'s', JSON.stringify(v))
}
// a custom-property length its name does not route is spacing only as a guess: it declares its
// value, and is no near-miss target and no grid step; white and black are declared however
// spelled; zero is no near-miss target
{
  const model = { propDefinitions: new Map([['radius', [{ value: '0.625rem' }]], ['header-height', [{ value: '64px' }]], ['spacing-2', [{ value: '8px' }]], ['radius-sm', [{ value: '4px' }]]]) }
  const d = declaredSystem(model, {})
  expect(JSON.stringify(d.spacing) === '[{"px":10,"origin":"source","guessed":true},{"px":64,"origin":"source","guessed":true},{"px":8,"origin":"source","sparse":true}]' && JSON.stringify(d.radius.filter((r) => r.origin === 'source').map((r) => r.px)) === '[4]' && d.names.get('radius') === 'source', '[declared] a custom-property length goes on the axis its name routes it to; an unrouted one (`--radius`, `--header-height`) on spacing as a guess (the one routed step is a sparse axis, #617)', JSON.stringify(d.spacing))
  const g = learnedTiers(null, d, { limits: LIMITS, near: NEAR }).grid
  expect(g.px === null && g.values === 1, '[grid] no counts: a guessed length is no declared grid step (only --spacing-2 is)', JSON.stringify(g))
  const u = usageOf([...BULK, ['spacing', 'p', 12, 'px', files(4, 'r')], ['color', 'bg', '#ffffff', null, files(4, 'w')], ['color', 'bg', '#000', null, files(4, 'k')], ['spacing', 'm', 1, 'px', files(4, 'h')]])
  const dd = declaredSystem({ ...model, propDefinitions: new Map([...model.propDefinitions, ['bg', [{ value: '#f7f7f7' }]]]) }, {})
  const t = learnedTiers(u, { ...dd, spacing: [...dd.spacing, { px: 0, origin: 'source' }, { px: 16, origin: 'source' }] }, { limits: LIMITS, near: NEAR })
  expect(tierOf(t, 'spacing', '12px')?.tier === 'convention', '[near] 12px is not a near miss of an unrouted `--radius: 10px`', JSON.stringify(tierOf(t, 'spacing', '12px')?.near))
  const u10 = usageOf([...BULK, ['spacing', 'p', 10, 'px', ['a.tsx']]])
  expect(tierOf(learnedTiers(u10, d, { limits: LIMITS, near: NEAR }), 'spacing', '10px')?.declaredBy === 'source', '[declared] ...but a guessed length declares its own value')
  expect(tierOf(t, 'color', '#ffffff')?.declaredBy === 'keyword' && tierOf(t, 'color', '#000')?.declaredBy === 'keyword', '[declared] #ffffff and #000 are white and black (not a near miss of #f7f7f7)', JSON.stringify(tierOf(t, 'color', '#ffffff')))
  expect(tierOf(t, 'spacing', '1px')?.tier === 'convention' && !tierOf(t, 'spacing', '1px').near, '[near] 1px is no near miss of a declared 0', JSON.stringify(tierOf(t, 'spacing', '1px')))
}
// a spacing step adopted with `dna allow spacing` (an exception kept off the grid, folded into the
// identity's spacingScale too) declares itself, but is no near-miss target and no grid step
{
  const d = declaredSystem({ spacingScale: new Set([2, 6, 24]), spacingAdopted: new Set([2, 6]) }, {})
  expect(JSON.stringify(d.spacing) === '[{"px":24,"origin":"source","sparse":true},{"px":2,"origin":"adopted","exception":true},{"px":6,"origin":"adopted","exception":true}]', '[declared] adopted spacing steps are exceptions, also when folded into spacingScale', JSON.stringify(d.spacing))
  const u = usageOf([...BULK, ['spacing', 'p', 8, 'px', files(10, 'e'), 3], ['spacing', 'm', 6, 'px', ['a.tsx']]])
  const t = learnedTiers(u, d, { limits: LIMITS, near: NEAR })
  expect(tierOf(t, 'spacing', '8px')?.tier === 'convention' && !tierOf(t, 'spacing', '8px').near && tierOf(t, 'spacing', '6px')?.declaredBy === 'adopted', '[near] 8px (30 uses) is not "probably 6px" when 6px is an adopted exception; 6px stays declared', JSON.stringify(tierOf(t, 'spacing', '8px')?.near))
  expect(learnedTiers(null, d, { limits: LIMITS, near: NEAR }).grid.px === null, '[grid] no counts: an adopted exception is no declared grid step')
}
expect(primaryOfStack('"a, b", sans-serif').family === 'a, b' && primaryOfStack('var(--f), serif').variable === 'f' && primaryOfStack('?, x').unread, '[declared] a used font list: quoted names, var() and unread entries')

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall learn-tiers checks passed')
