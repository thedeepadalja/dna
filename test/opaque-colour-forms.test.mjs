#!/usr/bin/env node
/**
 * Issue #316 — an opaque colour is compared with the palette by its canonical value in every
 * form the checker recognises: comma `rgb()`, space-separated `rgb()`, an 8-digit hex with
 * alpha `ff` (and a 4-digit one with alpha `f`) are the 6-digit hex they spell. Translucent
 * forms are NOT the opaque colour.
 *
 *   1. `colorKey` / `canonicalizeColor`: which spellings are one colour, which are not;
 *   2. `dna check`: a palette colour written as `rgb()` or 8-digit hex in an arbitrary class is
 *      a `prefer-token-class` warning (it used to be a `color-family-allowlist` error for the
 *      comma `rgb()`); translucent spellings stay errors; a palette stored as `rgb(r g b)` or
 *      `#rrggbbff` makes a hex literal legal; CSS literals follow the same lookup;
 *   3. `dna resolve`: every holder of an opaque colour, whatever form it is stored in; a
 *      translucent `rgba()` no longer resolves to the opaque entry;
 *   4. `dna start` agrees with `dna check`: what check finds legal start counts as covered,
 *      what check flags start reports; an adopted colour used in another spelling is "still
 *      observed".
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { computeIdentity, runStart, runLint, runResolve, runAllow, canonicalizeColor } from '../core/index.mjs'
import { colorKey } from '../core/model.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = JSON.stringify
async function quiet(fn) { const orig = [console.log, console.error]; console.log = console.error = () => {}; try { return await fn() } finally { [console.log, console.error] = orig } }
const tmps = []
function project(files, config = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-opaque-'))
  tmps.push(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), J({ includePaths: ['app'], tokenSources: [path.join('app', '*.css')], ...config }))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true })
    fs.writeFileSync(path.join(root, f), c)
  }
  return root
}
const findings = (ret) => [...ret.errors.map((e) => ['error', e.rule, e.value]), ...ret.warnings.map((w) => ['warn', w.rule, w.value])]
const ruleFor = (ret, literal) => findings(ret).filter(([, , v]) => String(v).startsWith(literal)).map(([s, r]) => `${s} ${r}`)

console.log('\nopaque-colour-forms (issue #316) — every spelling of an opaque palette colour is that colour')

// ── 1. the comparison key ──────────────────────────────────────────────────────────────
{
  const same = ['#336699', '#336699FF', '#369f', '#369', 'rgb(51,102,153)', 'rgb(51, 102, 153)', 'rgb(51 102 153)', 'rgba(51, 102, 153, 1)', 'rgb(51 102 153 / 1)', 'rgb(51 102 153 / 100%)', 'RGB( 51  102  153 )']
  expect(same.every((v) => colorKey(v) === '#336699'), `[key] every opaque spelling has the key #336699 (${J(same.filter((v) => colorKey(v) !== '#336699').map((v) => [v, colorKey(v)]))})`)
  expect(same.every((v) => canonicalizeColor(v) === '#336699'), `[key] ...and canonicalizeColor (dna resolve) reads each as #336699 (${J(same.filter((v) => canonicalizeColor(v) !== '#336699'))})`)
  const other = ['#33669980', '#3698', 'rgba(51,102,153,0.5)', 'rgb(51 102 153 / 50%)', 'rgb(51 102 153 / 0.99)', 'rgb(51.4, 102, 153)', 'rgb(20% 40% 60%)', 'hsl(210 50% 40% / 0.5)']
  expect(other.every((v) => colorKey(v) !== '#336699' && canonicalizeColor(v) !== '#336699'), `[key] translucent or rounded spellings are not #336699 (${J(other.filter((v) => colorKey(v) === '#336699' || canonicalizeColor(v) === '#336699'))})`)
  expect(colorKey('#3698') === colorKey('#33669988'), '[key] a 4-digit hex with alpha is its 8-digit spelling')
  expect(canonicalizeColor('rgb(300, 0, 0)') === null && canonicalizeColor('rgb(300 0 0)') === null, '[key] an rgb() channel over 255 is still not a recognizable colour to dna resolve')
}

// ── 2. dna check ───────────────────────────────────────────────────────────────────────
const CLASSES = ['border-[rgb(51,102,153)]', 'bg-[#336699ff]', 'text-[rgb(51_102_153)]', 'stroke-[#369f]', 'ring-[#33669980]', 'fill-[rgba(51,102,153,0.5)]', 'outline-[rgb(51_102_153_/_50%)]']
const JSX = `export const A = () => <div className="${CLASSES.join(' ')}" />\n`
{
  const root = project({ 'app/tokens.css': ':root { --brand: #336699; }\n', 'app/A.jsx': JSX, 'app/b.css': '.b { color: rgb(51, 102, 153); background: #336699FF; border-color: rgba(51, 102, 153, 0.5); }\n' })
  await quiet(() => runStart({ root }))
  const ret = await quiet(() => runLint({ root, audit: true }))
  for (const lit of ['border-[rgb(51,102,153)]', 'bg-[#336699ff]', 'text-[rgb(51_102_153)]', 'stroke-[#369f]']) {
    const got = findings(ret).filter(([, , v]) => String(v).startsWith(lit))
    expect(J(got.map(([s, r]) => `${s} ${r}`)) === J(['warn prefer-token-class']) && /your "brand" palette token/.test(got[0]?.[2]), `[check] ${lit} is the palette colour: one prefer-token-class warning naming "brand" (${J(got)})`)
  }
  // a translucent hex is observed by `dna start` as an entry of its own: legal as THAT entry, never as "brand"
  const ring = findings(ret).filter(([, , v]) => String(v).startsWith('ring-[#33669980]'))
  expect(ring.length === 1 && ring[0][1] === 'prefer-token-class' && !/brand/.test(ring[0][2]), `[check] translucent ring-[#33669980] is not "brand": it is the observed entry dna start recorded for it (${J(ring)})`)
  for (const lit of ['fill-[rgba(51,102,153,0.5)]', 'outline-[rgb(51_102_153_/_50%)]'])
    expect(J(ruleFor(ret, lit)) === J(['error color-family-allowlist']), `[check] translucent ${lit} is not the palette colour: still a color-family-allowlist error (${J(ruleFor(ret, lit))})`)
  const cssErrors = ret.errors.filter((e) => e.file === 'app/b.css').map((e) => e.value)
  expect(cssErrors.length === 1 && /rgba\(51, 102, 153, 0\.5\)/.test(cssErrors[0]), `[check] in CSS the opaque rgb() and 8-digit hex are palette colours like the hex; the translucent rgba() is the one error (${J(cssErrors)})`)
}
{
  // the palette holds the colour as rgb(r g b) and as #rrggbbff; the literal is the plain hex
  const root = project({ 'app/tokens.css': ':root { --sky: rgb(51 102 153); --sea: #336699ff; }\n', 'app/A.jsx': 'export const A = () => <div className="bg-[#336699] text-[rgb(51,102,153)]" />\n' })
  await quiet(() => runStart({ root }))
  const ret = await quiet(() => runLint({ root, audit: true }))
  for (const lit of ['bg-[#336699]', 'text-[rgb(51,102,153)]']) {
    const got = findings(ret).filter(([, , v]) => String(v).startsWith(lit))
    expect(got.length === 1 && got[0][1] === 'prefer-token-class' && /\("sea", "sky"\)/.test(got[0][2]), `[check] ${lit} matches a palette stored as rgb(51 102 153) and #336699ff, naming both (${J(got)})`)
  }
}

// ── 3. dna resolve ─────────────────────────────────────────────────────────────────────
{
  const root = project({ 'app/tokens.css': ':root { --brand: #336699; --sky: rgb(51 102 153); --sea: #336699ff; --half: #33669980; --veil: rgba(51, 102, 153, 0.5); }\n', 'app/a.css': '.a { color: var(--brand); }\n' })
  await quiet(() => runStart({ root }))
  const holders = async (v) => { const r = await runResolve({ root, value: v }); return [r.status, r.normalized, r.matches.map((m) => m.token)] }
  for (const q of ['#336699', '#336699FF', 'rgb(51, 102, 153)', 'rgb(51 102 153)', 'rgb(51 102 153 / 100%)']) {
    const [status, normalized, names] = await holders(q)
    expect(status === 'resolved' && normalized === '#336699' && J(names) === J(['brand', 'sea', 'sky']), `[resolve] ${q} names every opaque holder, whatever form it is stored in (${status} ${normalized} ${J(names)})`)
  }
  const [s1, n1, h1] = await holders('rgba(51,102,153,0.5)')
  expect(s1 === 'resolved' && n1 === 'rgba(51,102,153,0.5)' && J(h1) === J(['veil']), `[resolve] a translucent rgba() keeps its alpha and names only the translucent holder written that way (${s1} ${n1} ${J(h1)})`)
  const [s2, , h2] = await holders('#33669980')
  expect(s2 === 'resolved' && J(h2) === J(['half']), `[resolve] #33669980 names only #33669980, not the opaque entries (${J(h2)})`)
}

// ── 4. dna start agrees with dna check ─────────────────────────────────────────────────
{
  const root = project({
    'app/tokens.css': ':root { --brand: #336699; }\n',
    'app/b.css': '.b { color: rgb(51, 102, 153); background: rgb(51 102 153); border-color: #336699FF; outline-color: rgba(51, 102, 153, 0.5); fill: #33669980; }\n',
  })
  const r = await quiet(() => computeIdentity({ root }))
  const observed = r.structured.palette.filter((p) => !p.declared).map((p) => p.value)
  const skipped = (r.skipped?.files ?? []).filter((s) => s.reason === 'unnamable-observed-color').map((s) => s.file)
  const covered = (r.structured.observedCovered ?? []).filter((c) => c.name === 'brand').map((c) => c.value).sort()
  expect(J(covered) === J(['#336699ff', 'rgb(51 102 153)', 'rgb(51, 102, 153)']), `[start] the opaque spellings are counted as covered by "brand" (${J(covered)})`)
  expect(J(skipped) === J(['rgba(51, 102, 153, 0.5)']) && J(observed) === J(['#33669980']), `[start] the translucent ones are still reported: an unnamable skip and an observed entry (${J(skipped)} ${J(observed)})`)
  await quiet(() => runStart({ root }))
  const ret = await quiet(() => runLint({ root, audit: true }))
  const flagged = ret.errors.filter((e) => e.rule === 'color-family-allowlist').map((e) => e.value)
  expect(flagged.length === 1 && /rgba\(51, 102, 153, 0\.5\)/.test(flagged[0]), `[agreement] dna check flags exactly the literal dna start reports as unnamable; the covered ones are legal (${J(flagged)})`)
}
{
  // an adopted colour in use only under another opaque spelling is "still observed"
  const root = project({ 'app/tokens.css': ':root { --ink: #111111; }\n', 'app/b.css': '.b { color: #336699FF; }\n' })
  await quiet(() => runStart({ root }))
  await quiet(() => runAllow({ everywhere: true, root, axis: 'color', valueArg: '#336699', as: 'brand', why: 'kept on purpose' }))
  const r = await quiet(() => computeIdentity({ root, force: true }))
  const brand = r.structured.palette.find((p) => p.name === 'brand')
  expect(brand?.adopted === true && brand.stillObserved === true, `[start] an adopted #336699 used as #336699FF is still observed (${J(brand)})`)
  expect(!r.structured.palette.some((p) => !p.declared && !p.adopted), '[start] ...and #336699FF is not listed again as an observed entry')
}

// ── 5. #316 review — dna start: one observed entry per opaque colour ────────────────────
{
  // no declaration of the colour: two hex spellings and an rgb() of it, and translucent ones
  const root = project({
    'app/tokens.css': ':root { --ink: #111111; }\n',
    'app/b.css': '.a { color: #336699ff; } .b { color: #336699; } .c { color: #336699ff; } .d { color: rgb(51,102,153); } .e { color: #33669980; } .f { color: rgba(51,102,153,0.5); } .g { color: #369f; }\n',
  })
  const r = await quiet(() => computeIdentity({ root }))
  const obs = r.structured.palette.filter((p) => !p.declared)
  const one = obs.filter((p) => colorKey(p.value) === '#336699')
  expect(one.length === 1 && one[0].value === '#336699ff' && one[0].observedCount === 4 && J(one[0].alsoWritten) === J(['#336699', '#369f']), `[start] #336699ff ×2, #336699 and #369f are ONE observed entry, stored as the most frequent spelling, counted 4×, the others named (${J(one)})`)
  expect(obs.some((p) => p.value === '#33669980') && obs.length === 2, `[start] the translucent hex stays an entry of its own (${J(obs.map((p) => p.value))})`)
  const covered = (r.structured.observedCovered ?? []).filter((c) => c.coveredBy === 'observed')
  expect(J(covered) === J([{ value: 'rgb(51,102,153)', coveredBy: 'observed', name: one[0]?.name }]), `[start] rgb(51,102,153) is covered by that observed entry, not an unnamable skip (${J(covered)})`)
  const unnamable = (r.skipped?.files ?? []).filter((s) => s.reason === 'unnamable-observed-color').map((s) => s.file)
  expect(J(unnamable) === J(['rgba(51,102,153,0.5)']), `[start] only the translucent rgba() is still an unnamable skip (${J(unnamable)})`)
  expect(one[0]?.name === 'blue', `[start] the entry is named from its colour (blue), whatever spelling was seen (${one[0]?.name})`)
  const { out } = await (async () => { const o = console.log; let s = ''; console.log = (...a) => { s += a.join(' ') + '\n' }; try { await runStart({ root }) } finally { console.log = o } return { out: s } })()
  expect(/1 observed value\(s\) already covered by palette entries — 0 declared, 0 adopted, 1 observed — not re-listed/.test(out), `[start] the summary line counts it as covered by an observed entry (${out.split('\n').find((l) => /palette:/.test(l))?.slice(0, 160)})`)
  const yaml = fs.readFileSync(path.join(root, '.dna', 'identity.yaml'), 'utf8')
  expect(/^ {2}blue: \{ value: "#336699ff".*# seen 4× in usage \(also written #336699, #369f\), declared nowhere — REVIEW: token or delete$/m.test(yaml) && !/^ {2}blue-\d+: \{ value: "#336699"/m.test(yaml), '[start] identity.yaml holds the one entry, its other spellings named on its line')
  const ret = await quiet(() => runLint({ root, audit: true }))
  const flagged = ret.errors.filter((e) => e.rule === 'color-family-allowlist').map((e) => e.value)
  expect(flagged.length === 1 && /rgba\(51,102,153,0\.5\)/.test(flagged[0]), `[agreement] dna check flags only the literal dna start left unnamable (${J(flagged)})`)
  const again = await quiet(() => runStart({ root, force: true }))
  expect(again.diff?.changed === false, `[start] a --force straight after reads its own line back: identity unchanged (${J(again.diff?.total)})`)
}
{
  // --force over an identity an earlier dna wrote with two entries for one colour
  const root = project({ 'app/tokens.css': ':root { --ink: #111111; }\n', 'app/b.css': '.a { color: #336699ff; } .c { color: #336699ff; }\n' })
  await quiet(() => runStart({ root }))
  const idPath = path.join(root, '.dna', 'identity.yaml')
  const before = fs.readFileSync(idPath, 'utf8')
  const blueLine = before.split('\n').find((l) => /^ {2}blue: /.test(l))
  fs.writeFileSync(idPath, before.replace(blueLine, `${blueLine}\n  blue-2: { value: "#336699", from: code, at: 2026-10-01 }   # seen 1× in usage, declared nowhere — REVIEW: token or delete`))
  fs.appendFileSync(path.join(root, 'app/b.css'), '.b { color: #336699; }\n')
  const res = await quiet(() => runStart({ root, force: true }))
  const removed = res.diff?.axes?.palette?.removed?.map((e) => `${e.name} ${e.value}`)
  expect(J(removed) === J(['blue-2 #336699']), `[force] the second entry is removed, and the --force diff names it (${J(removed)})`)
  const after = fs.readFileSync(idPath, 'utf8')
  expect(/^ {2}blue: \{ value: "#336699ff".*# seen 3× in usage \(also written #336699\)/m.test(after) && !/blue-2/.test(after), '[force] ...and the one entry left names the spelling it now stands for')
  const second = await quiet(() => runStart({ root, force: true }))
  expect(second.diff?.changed === false, `[force] a second --force reports the identity unchanged (${J(second.diff?.total)})`)
}
{
  // a tie between spellings is broken by the spelling, never by the order they were read in
  const stored = []
  for (const css of ['.a { color: #336699ff; } .b { color: #336699; }\n', '.a { color: #336699; } .b { color: #336699ff; }\n']) {
    const root = project({ 'app/tokens.css': ':root { --ink: #111111; }\n', 'app/b.css': css })
    const r = await quiet(() => computeIdentity({ root }))
    stored.push(r.structured.palette.filter((p) => !p.declared).map((p) => [p.value, p.observedCount, p.alsoWritten]))
  }
  expect(J(stored) === J([[['#336699', 2, ['#336699ff']]], [['#336699', 2, ['#336699ff']]]]), `[start] tied spellings store the one that sorts first, whichever was seen first (${J(stored)})`)
}
{
  // #334 (item 6) — the other spellings are listed sorted, never in the order they were read in
  const root = project({ 'app/tokens.css': ':root { --ink: #111111; }\n', 'app/b.css': '.a { color: #336699ff; } .c { color: #336699ff; } .g { color: #369f; } .b { color: #336699; }\n' })
  const r = await quiet(() => computeIdentity({ root }))
  const e = r.structured.palette.find((p) => p.value === '#336699ff')
  expect(J(e?.alsoWritten) === J(['#336699', '#369f']), `[start] #334: alsoWritten is sorted (#369f was read before #336699) (${J(e?.alsoWritten)})`)
}
{
  // #334 (item 7) — observed colours used equally often are NAMED by colour value, never by the
  // order the scans read their files in (readdirSync's, which differs between filesystems).
  // The two runs put each colour in the other directory, so whichever directory a filesystem
  // lists first, one of the runs reads the colours in the other order.
  const names = []
  for (const [x, y] of [['#3355cc', '#2244aa'], ['#2244aa', '#3355cc']]) {
    const root = project({ 'app/tokens.css': ':root { --ink: #111111; }\n', 'app/a/x.css': `.x { color: ${x}; }\n`, 'app/b/y.css': `.y { color: ${y}; }\n` })
    const r = await quiet(() => computeIdentity({ root }))
    names.push(r.structured.palette.filter((p) => !p.declared).map((p) => [p.name, p.value]))
  }
  expect(J(names[0]) === J([['blue', '#2244aa'], ['blue-2', '#3355cc']]) && J(names[1]) === J(names[0]), `[start] #334: tied blues are named in colour-value order (#2244aa blue, #3355cc blue-2), whichever file is read first (${J(names)})`)
  // a different count still decides first: the more used colour takes the plain name
  const root = project({ 'app/tokens.css': ':root { --ink: #111111; }\n', 'app/a/x.css': '.x { color: #3355cc; } .z { color: #3355cc; }\n', 'app/b/y.css': '.y { color: #2244aa; }\n' })
  const byCount = (await quiet(() => computeIdentity({ root }))).structured.palette.filter((p) => !p.declared).map((p) => [p.name, p.value])
  expect(J(byCount) === J([['blue', '#3355cc'], ['blue-2', '#2244aa']]), `[start] #334: ...a colour used more often still takes the plain name first (${J(byCount)})`)
}
{
  // #334 (item 7) — an identity whose tied names follow another order (an earlier dna, another
  // machine): `--force` applies the rule and names each rename in the diff; a second
  // `--force` changes nothing
  const root = project({ 'app/tokens.css': ':root { --ink: #111111; }\n', 'app/a/x.css': '.x { color: #3355cc; }\n', 'app/b/y.css': '.y { color: #2244aa; }\n' })
  await quiet(() => runStart({ root }))
  const idPath = path.join(root, '.dna', 'identity.yaml')
  const swapped = fs.readFileSync(idPath, 'utf8').replace('"#2244aa"', '"#tmp"').replace('"#3355cc"', '"#2244aa"').replace('"#tmp"', '"#3355cc"')
  fs.writeFileSync(idPath, swapped)
  let out = ''
  const o = console.log
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let res
  try { res = await runStart({ root, force: true }) } finally { console.log = o }
  const changed = res.diff?.axes?.palette?.valueChanged?.map((c) => [c.name, c.from, c.to, c.renamedTo])
  expect(J(changed) === J([['blue', '#3355cc', '#2244aa', 'blue-2'], ['blue-2', '#2244aa', '#3355cc', 'blue']]), `[force] #334: both renames are in the diff, each with the name its colour moved to (${J(changed)})`)
  expect(/^ {6}~ blue: value #3355cc → #2244aa — #3355cc is now blue-2 \(renamed\)$/m.test(out) && /^ {6}~ blue-2: value #2244aa → #3355cc — #2244aa is now blue \(renamed\)$/m.test(out), '[force] #334: ...and the diff lines say so')
  const second = await quiet(() => runStart({ root, force: true }))
  expect(second.diff?.changed === false, `[force] #334: a second --force reports the identity unchanged (${J(second.diff?.total)})`)
}
{
  // #334 review 2 — observed-ness is decided from the scan, not from comment text:
  //   (i) a tie swap whose generated notes were deleted by hand → the renames are named;
  //   (ii) a tie swap whose notes were replaced by a human comment → the renames are named;
  //   (iii) case B with a declared token's comment containing "declared nowhere" → no claim;
  //   (iv) a hand-written duplicate observed line already holding the old colour → no claim.
  const forceOut = async (root) => {
    let out = ''
    const o = console.log
    console.log = (...a) => { out += a.join(' ') + '\n' }
    let res
    try { res = await runStart({ root, force: true }) } finally { console.log = o }
    return { out, changed: res.diff?.axes?.palette?.valueChanged ?? [] }
  }
  const swapNames = (text) => text.replace('"#2244aa"', '"#tmp"').replace('"#3355cc"', '"#2244aa"').replace('"#tmp"', '"#3355cc"')
  const commentOf = (line) => line.replace(/ {3}#.*$/, '')
  for (const [tag, edit] of [
    ['(i) generated notes deleted', (l) => commentOf(l)],
    ['(ii) notes replaced by a human comment', (l) => `${commentOf(l)}   # keep: used by the marketing hero`],
  ]) {
    const root = project({ 'app/tokens.css': ':root { --ink: #111111; }\n', 'app/a/x.css': '.x { color: #3355cc; }\n', 'app/b/y.css': '.y { color: #2244aa; }\n' })
    await quiet(() => runStart({ root }))
    const idPath = path.join(root, '.dna', 'identity.yaml')
    fs.writeFileSync(idPath, swapNames(fs.readFileSync(idPath, 'utf8')).split('\n').map((l) => (/^ {2}blue(-2)?: \{/.test(l) ? edit(l) : l)).join('\n'))
    const { out, changed } = await forceOut(root)
    expect(J(changed.map((c) => [c.name, c.renamedTo])) === J([['blue', 'blue-2'], ['blue-2', 'blue']]) && /— #3355cc is now blue-2 \(renamed\)/.test(out), `[force] #334 review 2 ${tag}: the tie renames are still named (${J(changed)})`)
  }
  {
    const root = project({ 'app/tokens.css': ':root { --a: #111111; --b: #222222; }\n' })
    await quiet(() => runStart({ root }))
    const idPath = path.join(root, '.dna', 'identity.yaml')
    fs.writeFileSync(idPath, fs.readFileSync(idPath, 'utf8').split('\n').map((l) => (/^ {2}[ab]: \{/.test(l) ? `${commentOf(l)}   # declared — was declared nowhere before v2` : l)).join('\n'))
    fs.writeFileSync(path.join(root, 'app/tokens.css'), ':root { --a: #222222; --b: #444444; }\n')
    const { out, changed } = await forceOut(root)
    expect(changed.length === 2 && changed.every((c) => c.renamedTo == null) && !/\(renamed\)/.test(out), `[force] #334 review 2 (iii) declared tokens whose comment says "declared nowhere": no rename claim (${J(changed)})`)
  }
  {
    const root = project({ 'app/tokens.css': ':root { --ink: #111111; }\n', 'app/a/x.css': '.x { color: #3355cc; }\n', 'app/b/y.css': '.y { color: #2244aa; }\n' })
    await quiet(() => runStart({ root }))
    const idPath = path.join(root, '.dna', 'identity.yaml')
    // blue holds #3355cc and blue-2 already holds it too (a hand-written duplicate)
    fs.writeFileSync(idPath, fs.readFileSync(idPath, 'utf8').replace('"#2244aa"', '"#3355cc"'))
    const text = fs.readFileSync(idPath, 'utf8')
    const { out, changed } = await forceOut(root)
    const blue = changed.find((c) => c.name === 'blue')
    expect(/^ {2}blue: \{ value: "#3355cc"/m.test(text) && /^ {2}blue-2: \{ value: "#3355cc"/m.test(text) && blue?.from === '#3355cc' && blue.renamedTo == null && !/\(renamed\)/.test(out), `[force] #334 review 2 (iv) the name that already held the old colour did not receive it: no rename claim (${J(changed)})`)
  }
}
{
  // #334 review 3 — the rule's edges, pinned as they behave now
  const forceRun = async (root) => {
    let out = ''
    const o = console.log
    console.log = (...a) => { out += a.join(' ') + '\n' }
    let res
    try { res = await runStart({ root, force: true }) } finally { console.log = o }
    return { out, changed: res.diff?.axes?.palette?.valueChanged ?? [] }
  }
  const tieProject = (tokens) => project({ 'app/tokens.css': tokens, 'app/a/x.css': '.x { color: #3355cc; }\n', 'app/b/y.css': '.y { color: #2244aa; }\n' })
  {
    // E3: an observed colour becomes a DECLARED token (`--accent`): the name it left is not
    // "renamed" to the token — the token is not an observed entry
    const root = tieProject(':root { --ink: #111111; }\n')
    await quiet(() => runStart({ root }))
    fs.writeFileSync(path.join(root, 'app/tokens.css'), ':root { --ink: #111111; --accent: #2244aa; }\n')
    const { out, changed } = await forceRun(root)
    const blue = changed.find((c) => c.name === 'blue')
    expect(blue?.from === '#2244aa' && blue.renamedTo == null && !/is now accent/.test(out), `[force] #334 review 3 E3: a colour now declared as --accent is not claimed as renamed to it (${J(changed)})`)
  }
  {
    // R3e: an observed name becomes a declared token with ANOTHER value: that name's own
    // change is no rename (it is declared now); the observed colours it pushed along are
    const root = tieProject(':root { --ink: #111111; }\n')
    await quiet(() => runStart({ root }))
    fs.writeFileSync(path.join(root, 'app/tokens.css'), ':root { --ink: #111111; --blue: #999999; }\n')
    const { changed } = await forceRun(root)
    expect(J(changed.map((c) => [c.name, c.from, c.to, c.renamedTo ?? null])) === J([['blue', '#2244aa', '#999999', null], ['blue-2', '#3355cc', '#2244aa', 'blue-3']]), `[force] #334 review 3 R3e: --blue declared with another value — blue a plain value change, blue-2's colour named as moved to blue-3 (${J(changed)})`)
  }
  {
    // E1 (Lead decision: accepted): a declared token deleted from source, whose colour is
    // still used literally beside another observed colour of its hue — its name is observed
    // on this --force, and the resulting swap is named as a rename (each claim true)
    const root = tieProject(':root { --ink: #111111; --blue: #3355cc; }\n')
    await quiet(() => runStart({ root }))
    fs.writeFileSync(path.join(root, 'app/tokens.css'), ':root { --ink: #111111; }\n')
    const { changed } = await forceRun(root)
    expect(J(changed.map((c) => [c.name, c.from, c.to, c.renamedTo ?? null])) === J([['blue', '#3355cc', '#2244aa', 'blue-2'], ['blue-2', '#2244aa', '#3355cc', 'blue']]), `[force] #334 review 3 E1: a deleted declaration's name taking an observed colour is named as a swap (${J(changed)})`)
  }
}
{
  // #334 review — a value change that is NOT a rename carries no "(renamed)" claim:
  //   A. another declared name always held the old colour;
  //   B. declared tokens a human re-valued (one takes the other's old colour);
  //   C. a declared token re-valued while its old colour now appears in usage (observed).
  const cases = [
    ['A', ':root { --ink: #111111; --text: #111111; }\n', ':root { --ink: #111111; --text: #333333; }\n', '', 'text'],
    ['B', ':root { --a: #111111; --b: #222222; }\n', ':root { --a: #222222; --b: #444444; }\n', '', 'b'],
    ['C', ':root { --brand: #2244aa; }\n', ':root { --brand: #4466dd; }\n', '.x { color: #2244aa; }\n', 'brand'],
  ]
  for (const [tag, before, after, usage, name] of cases) {
    const root = project({ 'app/tokens.css': before })
    await quiet(() => runStart({ root }))
    fs.writeFileSync(path.join(root, 'app/tokens.css'), after)
    if (usage) fs.writeFileSync(path.join(root, 'app/use.css'), usage)
    let out = ''
    const o = console.log
    console.log = (...a) => { out += a.join(' ') + '\n' }
    let res
    try { res = await runStart({ root, force: true }) } finally { console.log = o }
    const changed = res.diff?.axes?.palette?.valueChanged ?? []
    expect(changed.some((c) => c.name === name) && changed.every((c) => c.renamedTo == null) && !/\(renamed\)/.test(out), `[force] #334 review ${tag}: ${name}'s value change carries no rename claim (${J(changed)})`)
  }
}
{
  // a 4-digit hex stored as itself is named from the colour it spells (it was "red")
  const root = project({ 'app/tokens.css': ':root { --ink: #111111; }\n', 'app/b.css': '.a { color: #369f; }\n' })
  const r = await quiet(() => computeIdentity({ root }))
  const e = r.structured.palette.find((p) => p.value === '#369f')
  expect(e?.name === 'blue', `[start] an observed #369f is named blue (${J(e)})`)
}
{
  // control: one spelling per colour — the entry is written exactly as before (no new text)
  const root = project({ 'app/tokens.css': ':root { --ink: #111111; }\n', 'app/b.css': '.a { color: #336699; } .b { color: rgb(1, 2, 3); }\n' })
  const r = await quiet(() => computeIdentity({ root }))
  const obs = r.structured.palette.filter((p) => !p.declared)
  expect(J(obs.map((p) => [p.value, p.observedCount, 'alsoWritten' in p])) === J([['#336699', 1, false]]) && (r.skipped?.files ?? []).some((s) => s.file === 'rgb(1, 2, 3)') && !r.structured.observedCovered, `[control] a colour written one way: one entry, no alsoWritten, an rgb() of another colour still an unnamable skip (${J(obs)})`)
}

// ── 6. #316 review — the --force diff and prefer-semantic compare by the same key ──────────
{
  // a declaration respelled from hex to the same opaque rgb(): a reformat; `at` is kept
  const root = project({ 'app/tokens.css': ':root { --brand: #336699; }\n', 'app/a.css': '.a { color: var(--brand); }\n' })
  await quiet(() => runStart({ root }))
  const idPath = path.join(root, '.dna', 'identity.yaml')
  fs.writeFileSync(idPath, fs.readFileSync(idPath, 'utf8').replace(/at: \d{4}-\d\d-\d\d/g, 'at: 2020-01-01'))
  fs.writeFileSync(path.join(root, 'app/tokens.css'), ':root { --brand: rgb(51 102 153); }\n')
  const res = await quiet(() => runStart({ root, force: true }))
  const pal = res.diff?.axes?.palette
  expect(pal?.valueChanged?.length === 0 && J(pal?.valueReformatted?.map((e) => [e.name, e.from, e.to])) === J([['brand', '#336699', 'rgb(51 102 153)']]), `[force] #336699 → rgb(51 102 153) is reported as a reformat, not a changed value (${J(pal?.valueChanged)} / ${J(pal?.valueReformatted)})`)
  expect(/^ {2}brand: \{ value: "rgb\(51 102 153\)", from: code, at: 2020-01-01 \}/m.test(fs.readFileSync(idPath, 'utf8')), '[force] ...and the entry keeps its `at` (no decision was taken)')
  // control: a translucent respelling is a changed value
  fs.writeFileSync(path.join(root, 'app/tokens.css'), ':root { --brand: rgb(51 102 153 / 50%); }\n')
  const res2 = await quiet(() => runStart({ root, force: true }))
  expect(res2.diff?.axes?.palette?.valueChanged?.length === 1, '[force] control: rgb(51 102 153 / 50%) is a changed value')
}
{
  // prefer-semantic suggests the semantic token for a primitive written as short hex
  const root = project({ 'app/tokens.css': ':root { --blue-500: #ABC; --primary: var(--blue-500); }\n', 'app/a.css': '.a { color: var(--blue-500); background: var(--primary); }\n' }, { rules: { 'prefer-semantic': { severity: 'warn' } } })
  await quiet(() => runStart({ root }))
  const ret = await quiet(() => runLint({ root, audit: true }))
  const ps = [...ret.errors, ...ret.warnings].filter((f) => f.rule === 'prefer-semantic').map((f) => f.value)
  expect(J(ps) === J(['color: var(--blue-500) → use primary']), `[prefer-semantic] a primitive written #ABC still gets its semantic suggestion (${J(ps)})`)
}
{
  // the semantic records its value in another opaque spelling than the primitive's
  const root = project({ 'app/tokens.css': ':root { --blue-500: #aabbcc; --primary: var(--blue-500); }\n', 'app/a.css': '.a { color: var(--blue-500); background: var(--primary); }\n' }, { rules: { 'prefer-semantic': { severity: 'warn' } } })
  await quiet(() => runStart({ root }))
  const idPath = path.join(root, '.dna', 'identity.yaml')
  const text = fs.readFileSync(idPath, 'utf8')
  fs.writeFileSync(idPath, text.replace('resolves: "#aabbcc"', 'resolves: "rgb(170 187 204)"'))
  const ret = await quiet(() => runLint({ root, audit: true }))
  const ps = [...ret.errors, ...ret.warnings].filter((f) => f.rule === 'prefer-semantic').map((f) => f.value)
  expect(text.includes('resolves: "#aabbcc"') && J(ps) === J(['color: var(--blue-500) → use primary']), `[prefer-semantic] a semantic recorded as resolving to rgb(170 187 204) is suggested for the #aabbcc primitive (${J(ps)})`)
}

for (const t of tmps) { try { fs.rmSync(t, { recursive: true, force: true }) } catch { /* best effort */ } }
console.log(failures ? `\n✗ ${failures} failed` : '\n✓ all passed')
process.exit(failures ? 1 : 0)
