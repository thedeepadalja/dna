#!/usr/bin/env node
/**
 * Issue #757 — `dna start --force` never makes a value allowed in some files legal in every file.
 *
 *   A. the issue's project, both engines: the file outside the scope is still reported, the identity
 *      holds the scoped entry alone, a second refresh changes no byte, and the run names the value,
 *      the entry, the files and a command. That command, pasted in a shell, clears the finding.
 *   B. every axis (type, radius, a radius of 100px or more, spacing, font), CSS and classes: same
 *      findings before and after the refresh, and each printed command clears its own.
 *   C. "the same value" is what `dna check` calls the same: the refresh leaves a colour out exactly
 *      when the check takes it for the allowed one (case, short hex, rgb, hsl, oklch, alpha), px and rem.
 *   D. a value a source declares, or one the previous identity holds for every file, is recorded as ever.
 *   E. several scoped entries, a scope over every use, files that are gone, an `in` that names no file.
 *   F. names of other entries, ignored uses, the caps, file names a shell would read, the MCP preview.
 *   G. `dna doctor` names a pair left by an older refresh, as information; nothing is removed.
 *   H. with no scoped allow, nothing is said.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { computeIdentity, runStart, runLint, parseIdentityText } from '../core/index.mjs'
import { declaredInSources } from '../core/declared-values.mjs'
import { loadThemeConfigInItsRoot } from '../core/model.mjs'
import { scopedOnlyHolders, scopedEntries } from '../core/allow-scope.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nstart-force-scope (issue #757) — a refresh keeps "this file only"')

const scratch = []
process.on('exit', () => { for (const d of scratch) fs.rmSync(d, { recursive: true, force: true }) })
const ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }
delete ENV.DNA_HOOK
const temp = (name) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `dna-757-${name}-`)); scratch.push(d); return d }
const run = (cwd, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', env: ENV })
const text = (r) => `${r.stdout}${r.stderr}`
const write = (dir, rel, s) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), s) }
const ID = '.dna/identity.yaml'
const identityOf = (dir) => fs.readFileSync(path.join(dir, ID), 'utf8')
const J = JSON.stringify

// a printed command, run by a real shell as it was printed; `dna` is this checkout's
const shim = temp('bin')
fs.writeFileSync(path.join(shim, 'dna'), `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`, { mode: 0o755 })
const paste = (cwd, command) => spawnSync('/bin/sh', ['-c', command], { cwd, encoding: 'utf8', env: { ...ENV, PATH: `${shim}:${ENV.PATH}` } })
const commandsIn = (out) => out.split('\n').filter((l) => /^ {8}dna allow /.test(l)).map((l) => l.trim())

const TOKENS = ':root { --brand: #0055aa; --surface: #ffffff; }\n.x { color: var(--brand); background: var(--surface); }\n'
const use = (style) => `export const C = () => <div style={{ ${style} }}>c</div>\n`
const config = (engine) => J({ includePaths: ['app'], tokenSources: ['app/tokens.css'], engine })
function project(name, engine, files = {}) {
  const dir = temp(name)
  write(dir, 'app/tokens.css', TOKENS)
  write(dir, 'ds-lint.config.json', config(engine))
  for (const [f, s] of Object.entries(files)) write(dir, f, s)
  return dir
}
// errors and warnings that say a value is not the project's (a style nudge is not one)
const VALUE_RULES = new Set(['color-family-allowlist', 'arbitrary-values', 'off-grid-spacing', 'font-family-allowlist', 'unusual-value', 'off-system-near-miss'])
const quiet = async (f) => { const k = ['log', 'error', 'warn'], was = k.map((x) => console[x]); k.forEach((x) => { console[x] = () => {} }); try { return await f() } finally { k.forEach((x, i) => { console[x] = was[i] }) } }
const findings = async (dir, identityText) => {
  const r = await quiet(() => runLint({ root: dir, audit: true, ledger: false, pure: true, ...(identityText ? { identityText } : {}) }))
  return [...r.errors, ...r.warnings].filter((f) => VALUE_RULES.has(f.rule)).map((f) => `${f.rule} ${f.file}:${f.line} ${f.value}`).sort()
}
const refresh = (dir) => quiet(() => computeIdentity({ root: dir, force: true }))
const entriesFor = (textOf, test) => Object.entries(parseIdentityText(textOf).entriesByRule).filter(([, e]) => test(String(e?.value))).map(([r]) => r).sort()

console.log('\nA. the issue\'s project')
const written = {}
for (const engine of ['old', 'learned']) {
  const dir = project(`a-${engine}`, engine)
  run(dir, 'start', '--yes')
  write(dir, 'app/A.tsx', use('color: "#123456"'))
  run(dir, 'allow', 'color', '#123456', '--as', 'accent', '--why', 'one screen only', '--in', 'app/A.tsx')
  write(dir, 'app/B.tsx', use('color: "#123456"'))
  const before = await findings(dir)
  const beforeText = identityOf(dir)
  const r = run(dir, 'start', '--force', '--yes')
  const after = await findings(dir)
  expect(before.length === 1 && before[0].includes('app/B.tsx:1') && J(after) === J(before), `[${engine}] app/B.tsx is reported after the refresh, in the same words`, () => J({ before, after }))
  expect(J(entriesFor(identityOf(dir), (v) => v === '#123456')) === '["palette.accent"]' && identityOf(dir) === beforeText, `[${engine}] one entry holds #123456, the scoped one, unchanged`, () => identityOf(dir))
  written[engine] = identityOf(dir)
  const out = text(r)
  expect(/#123456 — allowed in app\/A\.tsx \(palette\.accent\); also used in app\/B\.tsx\n/.test(out) && /1 value\(s\) allowed in some files only, not recorded for every file/.test(out), `[${engine}] the run names the value, the scoped entry and the file outside`, () => out)
  const cmds = commandsIn(out)
  expect(cmds.length === 1 && cmds[0] === `dna allow color '#123456' --as accent --why "<reason>" --in app/B.tsx`, `[${engine}] … and one command`, () => J(cmds))
  run(dir, 'start', '--force', '--yes')
  expect(identityOf(dir) === written[engine], `[${engine}] a second refresh changes no byte`)
  const everywhere = temp('copy')
  fs.cpSync(dir, everywhere, { recursive: true })
  const p = paste(dir, cmds[0] ?? 'false')
  expect(p.status === 0 && (await findings(dir)).length === 0, `[${engine}] the command, pasted, clears the finding`, () => text(p))
  const again = run(dir, 'start', '--force', '--yes')
  expect((await findings(dir)).length === 0 && !commandsIn(text(again)).length && /ℹ 1 value is allowed in some files only and needed in no other — not recorded for every file: #123456 \(palette\.accent\)/.test(text(again)), `[${engine}] … still after a refresh, which then asks for nothing`, () => text(again))
  const q = paste(everywhere, (cmds[0] ?? 'false').replace(/--in \S+$/, '--everywhere'))
  run(everywhere, 'start', '--force', '--yes')
  expect(q.status === 0 && (await findings(everywhere)).length === 0 && !/some files only/.test(text(run(everywhere, 'start', '--force', '--yes'))), `[${engine}] … and with --everywhere, in every file`, () => text(q))
}
expect(written.old === written.learned, 'both engines write the same identity')

console.log('\nB. every axis')
const css = (n) => `.${n} { font-size: 13px; border-radius: 7px; padding: 18px; font-family: "Fancy Face", serif; }\n.${n}-pill { border-radius: 120px; }\n`
const tsx = (n) => `export const ${n} = () => <div className="text-[15px] rounded-[9px] p-[22px]" style={{ fontSize: 17 }}>x</div>\n`
const ALLOWS = [['type', '13'], ['type', '15'], ['type', '17'], ['radius', '7', 'r7'], ['radius', '9', 'r9'], ['radius', '120', 'pill'], ['spacing', '18'], ['spacing', '22'], ['font', 'Fancy Face']]
for (const engine of ['old', 'learned']) {
  const dir = project(`b-${engine}`, engine, { 'app/base.css': '.base { font-size: 16px; border-radius: 4px; padding: 8px; font-family: "Plain Face", serif; }\n' })
  run(dir, 'start', '--yes')
  write(dir, 'app/a.css', css('a')); write(dir, 'app/A.tsx', tsx('A'))
  for (const [axis, v, as] of ALLOWS) {
    const r = run(dir, 'allow', axis, v, ...(as ? ['--as', as] : []), '--why', 'one screen only', '--in', 'app/a.css,app/A.tsx')
    if (r.status !== 0) expect(false, `[${engine}] set up: dna allow ${axis} ${v}`, () => text(r))
  }
  write(dir, 'app/b.css', css('b')); write(dir, 'app/B.tsx', tsx('B'))
  // (0.2.45 lost all of them but `padding: 18px` and `fontSize: 17` on the old engine, and on the
  // learned one the font family and the 120px radius)
  // (the learned engine also reports base.css in so small a project: no allow is about it)
  const about = async () => (await findings(dir)).filter((f) => !f.includes('app/base.css'))
  const before = await about(), beforeText = identityOf(dir)
  const r = run(dir, 'start', '--force', '--yes')
  const after = await about()
  expect(before.length === 9 && before.every((f) => /app\/(b\.css|B\.tsx):/.test(f)) && J(after) === J(before), `[${engine}] every finding outside the scope stays (${before.length})`, () => J({ gone: before.filter((x) => !after.includes(x)), added: after.filter((x) => !before.includes(x)), before }, null, 1))
  expect(identityOf(dir) === beforeText, `[${engine}] … and the identity is byte for byte what it was`, () => text(r))
  const all = run(dir, 'start', '--force', '--yes', '--all')
  const cmds = commandsIn(text(all))
  expect(cmds.length === ALLOWS.length, `[${engine}] --all prints a command per value (${cmds.length} of ${ALLOWS.length})`, () => text(all))
  const bad = cmds.map((c) => [c, paste(dir, c)]).filter(([, p]) => p.status !== 0)
  expect(!bad.length && (await about()).length === 0, `[${engine}] … each runs as printed, and together they clear every finding`, () => J(bad.map(([c, p]) => [c, text(p)])))
}

console.log('\nC. the same value, as the check compares it')
const entry = (name, value, scope, extra = 'from: "dna allow", at: 2026-12-01, reason: "one screen"') => `${name}: { value: "${value}", ${extra}${scope == null ? '' : `, in: "${scope}"`} }`
const identity = ({ palette = [], type = [], radius = [], spacing = [], fonts = null, observed = [] }) => [
  'palette:', '  brand: { value: "#0055aa", from: code, at: 2026-12-01 }   # declared', '  surface: { value: "#ffffff", from: code, at: 2026-12-01 }   # declared', ...palette.map((l) => `  ${l}`),
  'scales:', '  type:', ...type.map((l) => `    ${l}`), '  spacing: { value: "4", from: code, at: 2026-12-01 }',
  ...(spacing.length ? ['  spacingScaleAdopted:', ...spacing.map((l) => `    ${l}`)] : []),
  ...(observed.length ? ['  spacingObserved:', ...observed.map((l) => `    ${l}`)] : []),
  ...(radius.length ? ['  radius:', ...radius.map((l) => `    ${l}`)] : []),
  '  radiusIdioms:', '    - 50%', '    - 9999px', '    - 999px', 'families:', '  allowed: []',
  ...(fonts ? ['fonts:', ...fonts.map((l) => `  ${l}`)] : []), 'forbidden:', 'intent: []', ''].join('\n')
{
  const allowed = ['#AABBCC', '#abc', 'rgb(170, 187, 204)', 'rgb(170 187 204 / 100%)', '#aabbccff', 'hsl(210, 25%, 73.3%)', 'oklch(0.78 0.03 250)', '#aabbcc80', 'rgba(170, 187, 204, 0.5)']
  const used = ['#aabbcc', '#ABC', '#aabbccff', '#aabbcc80', '#aabbcd']
  const disagree = []
  let same = 0
  for (const engine of ['old', 'learned']) for (const a of allowed) for (const u of used) {
    const dir = project('c', engine, { 'app/a.css': `.a { color: ${u}; }\n`, 'app/b.css': `.b { color: ${u}; }\n` })
    write(dir, ID, identity({ palette: [entry('accent', a, 'app/a.css')] }))
    const checkSaysSame = !(await findings(dir)).some((f) => f.includes('app/a.css'))
    const draft = await refresh(dir)
    const leftOut = draft.structured.palette.every((p) => p.declared || p.adopted)
    if (checkSaysSame) same++
    if (checkSaysSame !== leftOut || leftOut !== !!draft.structured.scopedNotRecorded) disagree.push([engine, a, u, checkSaysSame, leftOut])
  }
  expect(!disagree.length && same === 38, `on both engines the refresh and the check agree on ${allowed.length * used.length} pairs of spellings (${same / 2} the same)`, () => J({ same, disagree }))
  const dir = project('c-rem', 'old', { 'app/a.css': '.a { font-size: 13px; }\n', 'app/b.css': '.b { font-size: 0.8125rem; }\n' })
  write(dir, ID, identity({ type: [entry('small', '13', 'app/a.css')] }))
  const d = await refresh(dir)
  expect(J(d.structured.scopedNotRecorded?.map((v) => [v.axis, v.value, v.usedOutside])) === J([['type', 13, ['app/b.css']]]), 'a size written in rem is the px it is', () => J(d.structured.scopedNotRecorded))
  // one colour written two ways: the rgb() file is outside the scope too
  const two = project('c-two', 'old', { 'app/a.css': '.a { color: #123456; }\n', 'app/b.css': '.b { color: rgb(18, 52, 86); }\n' })
  write(two, ID, identity({ palette: [entry('accent', '#123456', 'app/a.css')] }))
  const t = await refresh(two)
  expect(J(t.structured.scopedNotRecorded?.map((v) => v.usedOutside)) === '[["app/b.css"]]' && !(t.structured.observedCovered ?? []).some((c) => c.name == null), 'a file writing the colour as rgb() is named', () => J([t.structured.scopedNotRecorded, t.structured.observedCovered]))
}

console.log('\nD. a real source, or an entry for every file: as before')
{
  const dir = project('d', 'old', {
    'app/tokens.css': `${TOKENS}:root { --accent-2: #123456; --font-size-note: 13px; --radius-card: 7px; --spacing-gap: 18px; }\n@font-face { font-family: "Fancy Face"; src: url(x.woff2); }\n`,
    'app/a.css': css('a'), 'app/b.css': `${css('b')}.b2 { color: #123456; }\n`, 'app/B.tsx': '<i className="p-[18px]" />\n',
  })
  write(dir, ID, identity({ palette: [entry('accent', '#123456', 'app/a.css')], type: [entry('small', '13', 'app/a.css')], radius: [entry('r7', '7', 'app/a.css')], spacing: [entry('step-18', '18', 'app/a.css')], fonts: [entry('fancy', 'Fancy Face', 'app/a.css')] }))
  const d = await refresh(dir)
  const rules = Object.keys(parseIdentityText(d.identityContent).entriesByRule)
  expect(!d.structured.scopedNotRecorded?.some((v) => v.value !== 120) && ['palette.accent-2', 'scales.type.font-size-note', 'scales.radius.radius-7', 'scales.spacingObserved.spacing-18', 'fonts.fancy-face'].every((r) => rules.includes(r)), 'a token source declares them now: recorded on every axis', () => J([rules, d.structured.scopedNotRecorded]))
  const own = project('d-own', 'old', { 'app/tokens.css': `${TOKENS}:root { --h1-font-size: 13px; }\n`, 'app/b.css': '.b { font-size: 13px; }\n' })
  write(own, ID, identity({ type: [entry('small', '13', 'app/a.css')] }))
  expect((await refresh(own)).structured.typeScale.some((s) => s.name === 'step-13'), '… and a token named --h1-font-size counts as a source')

  const wide = project('d-wide', 'old', { 'app/a.css': css('a'), 'app/b.css': `${css('b')}.b2 { color: #123456; }\n`, 'app/B.tsx': '<i className="p-[18px]" />\n' })
  const code = (name, value, note = 'seen 2×') => `${entry(name, value, null, 'from: code, at: 2026-12-01')}   # ${note}`
  write(wide, ID, identity({
    palette: [code('blue-dark', '#123456', 'seen 2× in usage, declared nowhere'), entry('accent', '#123456', 'app/a.css')], type: [code('step-13', '13'), entry('small', '13', 'app/a.css')],
    radius: [code('radius-7', '7'), entry('r7', '7', 'app/a.css')], spacing: [entry('step-18', '18', 'app/a.css')], observed: [code('spacing-18', '18')],
    fonts: [code('fancy-face', 'Fancy Face', 'seen 2× in usage'), entry('fancy', 'Fancy Face', 'app/a.css')],
  }).replace('    - 999px\n', '    - 999px\n    - 120px   # seen 2×\n').replace('  radius:\n', `  radius:\n    ${entry('pill', '120', 'app/a.css')}\n`))
  const w = await refresh(wide)
  const kept = parseIdentityText(w.identityContent)
  expect(!w.structured.scopedNotRecorded && ['palette.blue-dark', 'scales.type.step-13', 'scales.radius.radius-7', 'scales.spacingObserved.spacing-18', 'fonts.fancy-face'].every((r) => r in kept.entriesByRule) && kept.radiusIdioms.includes('120px'), 'the previous identity holds them for every file: each entry stays, on every axis', () => J([Object.keys(kept.entriesByRule), kept.radiusIdioms, w.structured.scopedNotRecorded]))
}

{
  // an entry the refresh writes anew (`from: code`) is no scoped allow, whatever `in` was typed on it: leaving the value out would lose it
  const dir = project('d-code', 'old', { 'app/a.css': '.a { color: #123456; font-size: 13px; }\n' })
  write(dir, ID, identity({ palette: [entry('blue-dark', '#123456', 'app/a.css', 'from: code, at: 2026-12-01')], type: [entry('step-13', '13', 'app/a.css', 'from: code, at: 2026-12-01')] }))
  const r = run(dir, 'start', '--force', '--yes')
  expect(entriesFor(identityOf(dir), (v) => v === '#123456').length === 1 && entriesFor(identityOf(dir), (v) => v === '13').length === 1 && !/some files only/.test(text(r)), 'an entry recorded from the code with an `in` typed on it is recorded, as before', () => identityOf(dir))
}

console.log('\nE. scopes')
{
  const files = { 'app/a.css': '.a { color: #123456; }\n', 'app/b/b.css': '.b { color: #123456; }\n', 'app/c.css': '.c { color: #123456; }\n' }
  const outsideWith = async (...scopes) => {
    const dir = project('e', 'old', files)
    write(dir, ID, identity({ palette: scopes.map((s, i) => entry(`s${i}`, '#123456', s)) }))
    const d = await refresh(dir)
    const v = d.structured.scopedNotRecorded?.[0]
    return { v, d, dir, kept: entriesFor(d.identityContent, (x) => x === '#123456') }
  }
  const two = await outsideWith('app/a.css', 'app/b/')
  expect(J(two.v?.usedOutside) === '["app/c.css"]' && J(two.v?.allowedBy.map((e) => e.rule)) === '["palette.s0","palette.s1"]' && two.kept.length === 2, 'two scoped entries: outside is what neither covers, and both are named and kept', () => J(two.v))
  const r = run(two.dir, 'start', '--force', '--yes')
  const p = paste(two.dir, commandsIn(text(r))[0] ?? 'false')
  expect(p.status === 0 && (await findings(two.dir)).length === 0, '… and the command clears the finding', () => text(r) + text(p))
  const all = await outsideWith('app/')
  expect(J(all.v?.usedOutside) === '[]' && all.kept.length === 1, 'a scope over every use: left out, nothing outside', () => J(all.v))
  const gone = await outsideWith('app/old-name.css')
  expect(gone.v?.usedOutside.length === 3 && gone.kept.length === 1, 'a scope whose file is gone is still a scope', () => J(gone.v))
  const none = await outsideWith('../x.css')
  expect(none.v?.usedOutside.length === 3 && J(none.v.allowedBy[0].in) === '[]', 'an `in` that names no file dna reads covers none', () => J(none.v))
  const star = await outsideWith('*', 'app/a.css')
  expect(!star.v && star.d.structured.observedCovered?.length === 1, 'an entry for every file (`in: "*"`) covers the value, as before', () => J(star.v))
}

console.log('\nF. the rest of the run')
{
  // another observed blue, named before the scoped one was used more often than it
  const dir = project('f', 'old', { 'app/a.css': '.a { color: #123456; }\n', 'app/b.css': '.b { color: #123457; }\n.b2 { color: #123457; }\n' })
  write(dir, ID, identity({ palette: ['blue-dark: { value: "#123457", from: code, at: 2026-12-01 }   # seen 2× in usage, declared nowhere', entry('accent', '#123456', 'app/a.css')] }))
  write(dir, 'app/c.css', '.c { color: #123456; }\n.c2 { color: #123456; }\n')
  expect(parseIdentityText((await refresh(dir)).identityContent).palette['blue-dark']?.value === '#123457', 'another colour keeps its name')

  const ig = project('f-ignore', 'old', { 'app/a.css': '.a { color: #123456; }\n', 'app/b.css': '.b { color: #123456; } /* ds-lint-ignore-line color-family-allowlist — a print rule */\n' })
  write(ig, ID, identity({ palette: [entry('accent', '#123456', 'app/a.css')] }))
  expect(J((await refresh(ig)).structured.scopedNotRecorded?.[0]?.usedOutside) === '[]', 'a use an ignore covers needs nothing, and is not listed')

  const odd = ['app/app/[id]/(group)/page.tsx', "app/it's here.tsx", 'app/$(touch pwned).tsx']
  const o = project('f-odd', 'old', Object.fromEntries([['app/a.css', '.a { color: #123456; }\n'], ['app/z,comma.tsx', use('color: "#123456"')], ...odd.map((f) => [f, use('color: "#123456"')])]))
  write(o, ID, identity({ palette: [entry('accent', '#123456', 'app/a.css')] }))
  const or = text(run(o, 'start', '--force', '--yes', '--all'))
  const op = paste(o, commandsIn(or)[0] ?? 'false')
  const left = await findings(o)
  expect(op.status === 0 && left.length === 1 && left[0].includes('app/z,comma.tsx') && !fs.existsSync(path.join(o, 'pwned')) && /\(not in the command, --in cannot name it: app\/z,comma\.tsx\)/.test(or), 'odd file names are quoted; one `in` cannot hold is said', () => or + text(op) + J(left))

  const many = project('f-many', 'old', { 'app/a.css': '.a { color: #123456; }\n' })
  const colours = Array.from({ length: 7 }, (_, i) => `#12345${i}`)
  for (let i = 0; i < 9; i++) write(many, `app/m${i}.css`, colours.map((c, k) => `.m${k} { color: ${c}; }`).join('\n'))
  write(many, ID, identity({ palette: colours.map((c, i) => entry(`c${i}`, c, 'app/a.css')) }))
  const mr = text(run(many, 'start', '--force', '--yes')), ma = text(run(many, 'start', '--force', '--yes', '--all'))
  expect(commandsIn(mr).length === 5 && /also used in app\/m0\.css, app\/m1\.css, app\/m2\.css and 6 more\n/.test(mr) && /… and 2 more \(`dna start --force --all` lists them all/.test(mr) && commandsIn(ma).length === 7 && /app\/m8\.css\n/.test(ma) && !/and \d+ more/.test(ma.split('some files only and used')[1].split('identity unchanged')[0]), '5 values and 3 files are shown, the rest counted; --all shows every one', () => mr)

  const before = identityOf(many)
  const { startToolGroup } = await import('../mcp/tools/start-tools.mjs')
  let call = null
  startToolGroup.register({ tool: (_n, _d, _s, f) => { call = f } }, async () => ({ root: many }))
  const payload = JSON.parse((await quiet(() => call({ force: true }))).content[0].text)
  expect(payload.scopedNotRecorded?.length === 7 && payload.scopedNotRecorded[0].usedOutside.length === 9 && identityOf(many) === before, 'the MCP preview lists them all and writes nothing', () => J(payload.scopedNotRecorded))
}

console.log('\nG. dna doctor')
{
  const dir = project('g', 'old', { 'app/A.tsx': use('color: "#123456"'), 'app/B.tsx': use('color: "#123456"') })
  const seen = '  blue-dark: { value: "#123456", from: code, at: 2026-12-01 }   # seen 2× in usage, declared nowhere\n'
  const scoped = identity({ palette: [entry('accent', '#123456', 'app/A.tsx')] })
  write(dir, ID, scoped.replace('  accent:', `${seen}  accent:`))
  const docOf = () => { const r = run(dir, 'doctor', '--json'); return { status: r.status, ...JSON.parse(r.stdout) } }
  const d = docOf()
  const row = d.checks.find((c) => c.id === 'allow-scope-pairs')
  expect(d.status === 0 && row?.status === 'ok' && row.fix === null && J(row.allowScopePairs) === J([{ rule: 'palette.accent', value: '#123456', in: ['app/A.tsx'], alsoHeldBy: 'palette.blue-dark' }]) && row.detail.includes('palette.accent and palette.blue-dark (#123456)') && row.detail.includes('writes it again when a token source declares the value, when a token source or the theme config cannot be read, or when the config lists `presets`'), 'names the pair, as information', () => J(row))
  run(dir, 'start', '--force', '--yes')
  expect(J(entriesFor(identityOf(dir), (v) => v === '#123456')) === '["palette.accent","palette.blue-dark"]' && (await findings(dir)).length === 0, 'a refresh keeps both, and what was legal stays legal')
  const two = docOf()
  write(dir, ID, identityOf(dir).split('\n').filter((l) => !l.startsWith('  blue-dark:')).join('\n'))
  run(dir, 'start', '--force', '--yes')
  const e = docOf()
  expect(J(entriesFor(identityOf(dir), (v) => v === '#123456')) === '["palette.accent"]' && !e.checks.some((c) => c.id === 'allow-scope-pairs') && J({ ...e.summary, ok: e.summary.ok + 1 }) === J(two.summary), 'deleted by hand, the second entry is not written again; no warning came or went', () => J([two.summary, e.summary]))
  // a declared token beside a scoped allow is no such pair
  write(dir, ID, scoped.replace('  accent:', '  ink: { value: "#123456", from: code, at: 2026-12-01 }   # declared\n  accent:'))
  expect(!docOf().checks.some((c) => c.id === 'allow-scope-pairs'), 'a declared token beside it is not a pair from usage')
}

console.log('\nH. no scoped allow')
{
  const dir = project('h', 'old', { 'app/a.css': css('a'), 'app/b.css': css('b') })
  write(dir, ID, identity({ palette: [entry('accent', '#123456', '*'), entry('old', '#654321', null)] }))
  const d = await refresh(dir)
  const r = run(dir, 'start', '--force', '--yes')
  expect(!('scopedNotRecorded' in d) && !('scopedNotRecorded' in d.structured) && !/some files only/.test(text(r)) && ['step-13'].every((n) => d.structured.typeScale.some((s) => s.name === n)), 'every value is recorded, and nothing is said', () => text(r))
}

console.log('\nI. any definition in a token source: recorded as before, and never named as "some files only"')
const AXES = {
  color: ['palette', '#123456', 'color: #123456', 'text-[#123456]'], type: ['type', '13', 'font-size: 13px', 'text-[13px]'], radius: ['radius', '7', 'border-radius: 7px', 'rounded-[7px]'],
  pill: ['radius', '120', 'border-radius: 120px', 'rounded-[120px]'], spacing: ['spacing', '18', 'padding: 18px', 'p-[18px]'], font: ['fonts', 'Fancy Face', 'font-family: "Fancy Face", serif', null],
}
const tw = (theme) => ['tailwind.config.cjs', `module.exports = { theme: { extend: ${theme} } }\n`]
const dt = (doc) => ['app/t.tokens.json', J(doc)]
// [axis, label, what the token stylesheet gains, [file, text] of a further token source]
const DECLARED = [
  ['color', 'plain', ':root { --ink: #123456; }'], ['color', 'HSL channels', ':root { --ink: 210 65.4% 20.4%; }'], ['color', 'RGB channels', ':root { --ink: 18 52 86; }'],
  ['color', 'only under .dark', ':root { --ink: #ffffff; }\n.dark { --ink: #123456; }'], ['color', 'a theme selector, first', '[data-theme=x] { --ink: #123456; }\n:root { --ink: #ffffff; }'],
  ['color', '@media', ':root { --ink: #fff; }\n@media (prefers-color-scheme: dark) { :root { --ink: #123456; } }'], ['color', 'light-dark()', ':root { --ink: light-dark(#123456, #fff); }'],
  ['color', 'gradient', ':root { --g: linear-gradient(#123456, #fff); }'], ['color', 'shadow', ':root { --shadow-a: 0 0 4px rgb(18, 52, 86); }'], ['color', 'var() fallback', ':root { --ink: var(--zz, #123456); }'],
  ['color', '@property', '@property --ink { syntax: "<color>"; inherits: true; initial-value: #123456; }'], ['color', '@theme', '@theme { --color-ink: #123456; }'],
  ['color', 'SCSS variable', '', ['app/_v.scss', '$ink: #123456 !default;\n']], ['color', 'SCSS map', '', ['app/_v.scss', '$inks: (dark: #123456, light: #fff);\n']], ['color', 'Less variable', '', ['app/v.less', '@ink: #123456;\n']],
  ['color', 'theme config', '', tw('{ colors: { ink: "#123456" } }')], ['color', 'theme config, a key dna does not read', '', tw('{ boxShadow: { a: "0 0 4px #123456" } }')],
  ['color', 'DTCG', '', dt({ ink: { $type: 'color', $value: { colorSpace: 'srgb', components: [18 / 255, 52 / 255, 86 / 255] } } })], ['color', 'DTCG shadow', '', dt({ s: { $type: 'shadow', $value: { color: { colorSpace: 'srgb', components: [18 / 255, 52 / 255, 86 / 255] }, blur: '4px' } } })],
  ['color', 'a token script', '', ['app/tokens.ts', 'export const ink = "#123456"\n']], ['color', 'a stylesheet that does not parse', '', ['app/bad.css', ':root { --ink: #123456; } }}}\n']],
  ['color', 'the keyword black', ':root { --ink: black; }', null, null, '#000000'], ['color', 'SCSS @use … with', '', ['app/_v.scss', '@use "lib" with ($ink: #123456);\n']],
  ['type', '--text-sm', ':root { --text-sm: 13px; }'], ['type', '--fs-x', ':root { --fs-x: 13px; }'], ['type', 'rem', ':root { --font-size-x: .8125rem; }'], ['type', 'font shorthand', ':root { --body: 400 13px/1.4 serif; }'],
  ['type', 'clamp()', ':root { --font-size-x: clamp(13px, 2vw, 20px); }'], ['type', 'an alias of another axis', ':root { --spacing-s: 13px; --font-size-x: var(--spacing-s); }'], ['type', '@theme', '@theme { --text-x: 13px; }'],
  ['type', 'theme config', '', tw('{ fontSize: { x: "13px" } }')], ['type', 'DTCG alias', '', dt({ spacing: { s: { $type: 'dimension', $value: '13px' } }, 'font-size': { x: { $type: 'dimension', $value: '{spacing.s}' } } })],
  ['radius', 'DTCG $ref', '', dt({ spacing: { s: { $type: 'dimension', $value: '7px' } }, radius: { x: { $type: 'dimension', $value: { $ref: '#/spacing/s/$value' } } } })],
  ['radius', '--radius', ':root { --radius: 7px; }'], ['radius', '--corner', ':root { --corner: 7px; }'], ['radius', '--rounded-x', ':root { --rounded-x: 7px; }'], ['radius', 'calc()', ':root { --spacing-r: 8px; --radius-x: calc(var(--spacing-r) - 1px); }'],
  ['radius', 'calc() on a dark value', ':root { --radius: 10px; --radius-x: calc((var(--radius) + 2px) / 2); }\n.dark { --radius: 12px; }'], ['radius', '@theme', '@theme { --radius-x: 7px; }'], ['radius', 'theme config', '', tw('{ borderRadius: { x: "7px" } }')],
  ['radius', 'theme config calc()', ':root { --spacing-r: 8px; }', tw('{ borderRadius: { x: "calc(var(--spacing" + "-r) - 1px)" } }')], ['radius', 'SCSS arithmetic', '', ['app/_v.scss', '$spacing-r: 3.5px;\n$radius-x: $spacing-r * 2;\n']], ['radius', 'DTCG', '', dt({ borderRadius: { x: { $type: 'dimension', $value: { value: 0.4375, unit: 'rem' } } } })],
  ['pill', '--corner', ':root { --corner: 120px; }'], ['pill', '--radius-x', ':root { --radius-x: 120px; }'],
  ['spacing', '--gutter', ':root { --gutter: 18px; }'], ['spacing', '--space-x in rem', ':root { --space-x: 1.125rem; }'], ['spacing', '--spacing-x under .dark', '.dark { --spacing-x: 18px; }'], ['spacing', 'theme config', '', tw('{ spacing: { x: "18px" } }')],
  ['font', '--font-x', ':root { --font-x: "Fancy Face", serif; }'], ['font', '@theme', '@theme { --font-x: "Fancy Face"; }'], ['font', 'second in the stack', ':root { --font-x: "Plain", "Fancy Face"; }'], ['font', 'font shorthand', ':root { --body: 400 16px/1.4 Fancy Face, serif; }'],
  // what only the loaded config, or a structure, shows
  ['radius', 'DTCG number', '', dt({ corner: { x: { $type: 'number', $value: 7 } } })], ['font', 'DTCG array', '', dt({ f: { x: { $type: 'fontFamily', $value: ['Plain', 'Fancy Face'] } } })],
  ['type', 'theme config fontSize, computed', '', tw('{ fontSize: { x: 12 + 1 + "px" } }')], ['font', 'theme config fontFamily, computed', '', tw('{ fontFamily: { x: ["Plain", "Fancy" + " Face"] } }')],
  ['type', 'a theme fontSize dna reads no px for', ':root { --spacing-r: 15px; }', tw('{ fontSize: { x: "calc(var(--spacing" + "-r) - 2px)" } }')],
  ['radius', 'SCSS $a_b read as $a-b', '', ['app/_v.scss', '$spacing-q_r: 7px;\n$radius-x: $spacing-q-r;\n']], ['radius', 'var() fallback inside calc()', ':root { --radius-x: calc(var(--nope, 8px) - 1px); }'],
  ...Object.entries({ color: 'colors: { ink: "#123456" }', type: 'fontSize: { x: "13px" }', radius: 'borderRadius: { x: "7px" }', pill: 'borderRadius: { x: "120px" }', spacing: 'spacing: { x: "18px" }', font: 'fontFamily: { x: ["Fancy Face"] }' })
    .map(([axis, theme]) => [axis, 'only a preset declares it', '', ['tailwind.config.cjs', 'module.exports = { presets: [require("./preset.cjs")] }\n'], ['preset.cjs', `module.exports = { theme: { extend: { ${theme} } } }\n`]]),
  ['font', 'theme config', '', tw('{ fontFamily: { x: ["Fancy Face"] } }')], ['font', '@font-face', '@font-face { font-family: "Fancy Face"; src: url(x.woff2); }'],
]
// usage, or a definition placed on another axis: the scoped entry still limits the value
const USAGE = [
  ...['module.exports = {}\n', 'module.exports = { presets: [] }\n'].map((config) => ['color', `the preset is not listed: ${config.trim()}`, '', ['tailwind.config.cjs', config], ['preset.cjs', 'module.exports = { theme: { extend: { colors: { ink: "#123456" } } } }\n']]),
  ['color', 'an ordinary rule in the token file', '.card { color: #123456; }'], ['color', 'a property no token source declares', '', null, ['app/other.css', ':root { --ink: #123456; }\n']],
  ['color', 'a url() and a comment', ':root { --i: url(#123456) 4px/* #123456 */4px; }'], ['color', 'a comment in a Less variable', '', ['app/v.less', '@pad: 4px /* #123456 */;\n']], ['type', 'an ordinary rule in the token file', '.h { font-size: 13px; }'],
  ['radius', '--spacing-7', ':root { --spacing-7: 7px; }'], ['radius', '--font-size-7', ':root { --font-size-7: 7px; }'], ['radius', 'theme config spacing', '', tw('{ spacing: { x: "7px" } }')],
  ['radius', 'DTCG spacing', '', dt({ spacing: { x: { $type: 'dimension', $value: '7px' } } })], ['radius', 'DTCG, placed by tokenAxes', '', dt({ gap: { x: { $type: 'dimension', $value: '7px' } } }), null, null, { tokenAxes: [{ path: 'gap.*', axis: 'spacing' }] }], ['radius', 'a neighbour', ':root { --radius: 7.5px; --r: 17px; --p: 7%; }'], ['spacing', '--radius-x', ':root { --radius-x: 18px; }'],
]
async function shape(engine, [axis, , css2, source, other, instead, cfg = {}]) {
  const [block, value, decl, cls] = AXES[axis].map((s) => (instead ? s?.replaceAll('#123456', instead) : s))
  const dir = project('i', engine, { 'app/a.css': `.a { ${decl}; }\n`, 'app/b.css': `.b { ${decl}; }\n`, ...(cls ? { 'app/B.tsx': `export const B = () => <i className="${cls}" />\n` } : {}) })
  write(dir, 'app/tokens.css', `${TOKENS}${css2}\n`)
  for (const f of [source, other]) if (f) write(dir, ...f)
  write(dir, 'ds-lint.config.json', J({ includePaths: ['app'], tokenSources: ['app/tokens.css', ...(source ? [source[0]] : [])], engine, ...cfg }))
  write(dir, ID, identity({ [block]: [entry('kept', value, 'app/a.css')] }))
  const one = await refresh(dir)
  write(dir, ID, one.identityContent)
  // (on the old engine an entry seen in usage never makes `padding: 18px` legal, only the class: not looked at)
  const reported = (await findings(dir)).filter((f) => /app\/(b\.css|B\.tsx):/.test(f) && !(engine === 'old' && f.startsWith('off-grid-spacing app/b.css')))
  return { reported, said: !!one.structured.scopedNotRecorded, still: (await refresh(dir)).identityContent === one.identityContent }
}
for (const engine of ['old', 'learned']) {
  const wrong = { declared: [], usage: [], moved: [] }
  for (const [list, cases] of [['declared', DECLARED], ['usage', USAGE]]) for (const c of cases) {
    const r = await shape(engine, c)
    // (on the learned engine an entry seen in usage makes only a font family or a 100px+ radius legal)
    const green = !r.reported.length || (engine === 'learned' && !['pill', 'font'].includes(c[0]))
    if (list === 'declared' ? !green || r.said : !r.reported.length || !r.said) wrong[list].push([c[0], c[1], r])
    if (!r.still) wrong.moved.push([c[0], c[1]])
  }
  expect(!wrong.declared.length, `[${engine}] ${DECLARED.length} definitions: each value is recorded and none is said to be allowed in some files only`, () => J(wrong.declared))
  expect(!wrong.usage.length, `[${engine}] ${USAGE.length} that are none: outside the scope is reported and named`, () => J(wrong.usage))
  expect(!wrong.moved.length, `[${engine}] a second refresh changes no byte in any of them`, () => J(wrong.moved))
}
{
  const dir = project('i-unread', 'old', { 'app/a.css': '.a { color: #123456; }\n', 'app/b.css': '.b { color: #123456; }\n', 'tailwind.config.cjs': 'throw new Error("not installed")\n' })
  write(dir, 'ds-lint.config.json', J({ includePaths: ['app'], tokenSources: ['app/tokens.css', 'tailwind.config.cjs'], engine: 'old' }))
  write(dir, ID, identity({ palette: [entry('accent', '#123456', 'app/a.css')] }))
  expect(!(await refresh(dir)).structured.scopedNotRecorded, 'a theme config that does not load may declare it: recorded, as before')
  // `presets` is seen with no `darkMode` key (section I's configs), with one, with one that throws, and when the config is loaded in its own process, as `dna mcp` does
  const saidWith = async (config) => {
    const d = project('i-presets', 'old', { 'app/a.css': '.a { color: #123456; }\n', 'app/b.css': '.b { color: #123456; }\n', 'preset.cjs': 'module.exports = { theme: { extend: { colors: { ink: "#123456" } } } }\n', 'tailwind.config.cjs': `module.exports = { ${config} }\n` })
    write(d, 'ds-lint.config.json', J({ includePaths: ['app'], tokenSources: ['app/tokens.css', 'tailwind.config.cjs'], engine: 'old' }))
    write(d, ID, identity({ palette: [entry('accent', '#123456', 'app/a.css')] }))
    return !!(await refresh(d)).structured.scopedNotRecorded
  }
  const list = 'presets: [require("./preset.cjs")]', got = []
  for (const own of [false, true]) {
    loadThemeConfigInItsRoot(own)
    for (const config of [list, `darkMode: "class", ${list}`, `get darkMode() { throw new Error("x") }, ${list}`, 'darkMode: "class"', 'presets: []']) got.push(await saidWith(config))
  }
  loadThemeConfigInItsRoot(false)
  expect(J(got) === J([false, false, false, true, true, false, false, false, true, true]), 'a config that lists presets is seen with or without `darkMode`, in this process and in its own', () => J(got))
  fs.rmSync(path.join(dir, 'tailwind.config.cjs'))
  const outside = temp('outside')
  write(outside, 'v.scss', '$ink: #123456;\n')
  fs.symlinkSync(path.join(outside, 'v.scss'), path.join(dir, 'app/_v.scss'))
  write(dir, 'ds-lint.config.json', J({ includePaths: ['app'], tokenSources: ['app/tokens.css', 'app/_v.scss'], engine: 'old' }))
  expect(!(await refresh(dir)).structured.scopedNotRecorded, '… and so may a token source dna cannot read (a link out of the project)')
}

console.log('\nJ. small guards')
{
  const long = Array.from({ length: 3000 }, (_, i) => `--c${i}: ${i === 2999 ? '100px' : `var(--c${i + 1})`};`).join(' ')
  const big = project('j-big', 'old', { 'app/b.css': '.b { border-radius: 7px; font-family: "Fancy Face"; }\n', 'app/_v.scss': `$icon: url("data:image/png;base64,${'A1b2C3d4+/'.repeat(12000)}");\n$w: ${'a'.repeat(120000)} * 2;\n` })
  write(big, 'ds-lint.config.json', J({ includePaths: ['app'], tokenSources: ['app/tokens.css', 'app/_v.scss'], engine: 'old' }))
  write(big, ID, identity({ radius: [entry('r7', '7', 'app/a.css')], fonts: [entry('fancy', 'Fancy Face', 'app/a.css')] }))
  const t = Date.now()
  declaredInSources({ files: [path.join(big, 'app/_v.scss')], root: big, model: {}, cfg: {} })('font', 'Fancy Face')
  declaredInSources({ files: [path.join(big, 'app/_v.scss')], root: big, model: {}, cfg: {} })('radius', 7)
  const took = Date.now() - t
  const plain = (await refresh(big)).structured.scopedNotRecorded?.length
  write(big, 'app/tokens.css', `${TOKENS}:root { ${long} }\n`)
  const chained = (await refresh(big)).structured.scopedNotRecorded?.map((v) => v.axis)
  expect(plain === 2 && J(chained) === '["font"]' && took < 1500, 'very long text costs no time, and a chain of references too long to follow is in doubt: recorded', () => J([plain, chained, took]))

  const pill = project('j-pill', 'old', { 'app/a.css': '.a { border-radius: 999px; }\n', 'app/b.css': '.b { border-radius: 999px; }\n.b2 { border-radius: 9999px; }\n' })
  write(pill, ID, identity({ radius: [entry('p', '999', 'app/a.css'), entry('q', '9999', 'app/a.css')] }).replace('    - 9999px\n    - 999px\n', ''))
  expect(!(await refresh(pill)).structured.scopedNotRecorded, '999px and 9999px are legal in every file: not named')

  const dash = project('j-dash', 'old', { 'app/a.css': '.a { color: #123456; }\n', '-x/b.css': '.b { color: #123456; }\n' })
  write(dash, 'ds-lint.config.json', J({ includePaths: ['app', '-x'], tokenSources: ['app/tokens.css'], engine: 'old' }))
  write(dash, ID, identity({ palette: [entry('accent', '#123456', 'app/a.css')] }))
  const cmd = commandsIn(text(run(dash, 'start', '--force', '--yes')))[0] ?? 'false'
  expect(/ --in \.\/-x\/b\.css$/.test(cmd) && paste(dash, cmd).status === 0 && (await findings(dash)).length === 0, 'a path that starts with "-" is not read as a flag', () => cmd)
  write(dash, ID, identity({ palette: [entry('accent', '#123456', 'app/a.css')] }))
  const result = await quiet(() => runStart({ root: dash, force: true, yes: true }))
  expect(J(result.scopedNotRecorded?.map((v) => [v.value, v.usedOutside])) === '[["#123456",["-x/b.css"]]]', 'the result of `start` carries `scopedNotRecorded`', () => J(Object.keys(result)))

  const id = parseIdentityText(identity({ palette: ['ink: { value: "var(--base)", resolves: "#123456", from: code, at: 2026-12-01 }', entry('accent', '#123456', 'app/a.css')] }))
  expect(scopedOnlyHolders(id, scopedEntries(id))('palette', '#123456').length === 0, 'an entry for every file that RESOLVES to the value holds it')
}

console.log(failures ? `\n${failures} failure(s)` : '\nall start-force-scope checks passed')
process.exit(failures ? 1 : 0)
