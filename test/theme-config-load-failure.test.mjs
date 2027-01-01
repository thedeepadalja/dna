#!/usr/bin/env node
/**
 * Issue #253 (part 1) — a theme config (`tailwind.config.*`) that cannot be executed is
 * never silent, and never deletes what only it can declare.
 *
 * `buildModel` imported the config inside a `try` whose `catch` swallowed every failure.
 * Since #240 `dna start --force` removes a type step the theme no longer declares, so a
 * config that merely failed to load (a plugin import with dependencies not installed, a
 * syntax error) deleted the whole theme-sourced type scale, the CSS usage scan refilled
 * it with whatever sizes were in use, and `dna check` then printed `✓ ds-lint clean`.
 *
 * Every case that changes the config between two runs goes through the CLI in a child
 * process: Node caches an imported module per process, so an in-process second run would
 * see the first run's config.
 *
 * Covers:
 *   A. the issue's repro — `--force` keeps `body`/`display` (file byte-identical), names
 *      the file and the error, counts and names the carried entries, and adds no
 *      usage-scan steps;
 *   B. `dna check` — never a bare `✓` and never silent (CLI + result object);
 *   C. `dna doctor` — a `theme-config` warn line (text + `--json`), absent when it loads;
 *   D. MCP — `dna_check`, `dna_start_preview`, `dna_doctor` payloads;
 *   E. a fresh `dna start` with an unloadable config says the theme was not read;
 *   F. a config that LOADS and declares no fontSize still removes the steps (#240);
 *   G. a config that loads and drops one step removes that step (#240);
 *   H. a previous scale of `step-<px>` names: the usage scan still runs, and a step it
 *      does not reproduce is CARRIED and flagged, never removed on its name shape —
 *      including the review repro, a theme whose own steps are named `step-16/40/64`;
 *   I. a `.js` config's error names the config, and nothing is left behind beside it;
 *   J. a Node that cannot import `.ts` is the same named bucket with its own wording, and
 *      is not `resolver-unavailable`;
 *   K. once the config loads again the run is an ordinary "identity unchanged";
 *   L. an adopted entry whose value only the theme declares is not stamped "not seen";
 *   M. `dna doctor` never writes, and no command writes a temp copy: a `.js` config this
 *      Node cannot import directly is loaded in memory (#260), so doctor reports what
 *      `dna check` does — no line when it loads, a `warn` when it is broken, never `unknown`;
 *   N. doctor with no identity yet uses wording that applies;
 *   O. `dna_start_preview`'s no-op payload names the unread config.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runLint, runDoctor, computeIdentity } from '../core/index.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'
import { doctorToolGroup } from '../mcp/tools/doctor-tools.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ntheme-config-load-failure (issue #253) — an unloadable tailwind.config.* is named everywhere and deletes nothing')

const OK_THEME = `export default { theme: { extend: { fontSize: { body: ['16px', { lineHeight: '24px' }], display: '40px' }, spacing: { gutter: '12px', wide: '28px' }, colors: { brand: '#123456' } } } }\n`
const BROKEN = `import plugin from 'not-installed-plugin'\n` + OK_THEME
const CSS = ':root { --ink: #111111; }\n.a { color: var(--ink); font-size: 16px; padding: 12px; }\n'

function mktmp(name, { configName = 'tailwind.config.mjs', config = OK_THEME, css = CSS } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-themecfg-${name}-`)))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), css)
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['styles'], tokenSources: ['styles/app.css', 'tailwind.config.*'] }))
  if (config != null) fs.writeFileSync(path.join(tmp, configName), config)
  return tmp
}
const dna = (tmp, args, nodeArgs = []) => {
  const r = spawnSync(process.execPath, [...nodeArgs, DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8' })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
const identity = (tmp) => fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
function typeBlock(text) {
  const lines = text.split('\n')
  const i = lines.indexOf('  type:')
  const out = []
  for (let k = i + 1; k < lines.length && lines[k].startsWith('    '); k++) out.push(lines[k].trim().split(':')[0])
  return out
}
async function quiet(fn) {
  const o = console.log, e = console.error
  console.log = () => {}; console.error = () => {}
  try { return await fn() } finally { console.log = o; console.error = e }
}
function fakeServer() {
  const tools = {}
  return { tools, tool: (name, _d, _s, handler) => { tools[name] = handler } }
}
const payloadOf = (res) => JSON.parse(res.content[0].text)

// ── A. the repro ────────────────────────────────────────────────────────────────
{
  const tmp = mktmp('repro')
  const first = dna(tmp, ['start'])
  expect(first.code === 0 && typeBlock(identity(tmp)).join(',') === 'body,display', `[repro] the identity starts with the theme's two steps (got ${typeBlock(identity(tmp))})`)
  const before = identity(tmp)
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), BROKEN)
  const { out, code } = dna(tmp, ['start', '--force'])
  expect(code === 0, '[repro] --force still exits 0')
  expect(identity(tmp) === before, `[repro] identity.yaml is byte-identical — body and display kept, no usage-scan steps added (type block: ${typeBlock(identity(tmp))})`)
  expect(/^⚠ identity re-extracted/m.test(out) && !/^✓ identity re-extracted/m.test(out), `[repro] the headline is ⚠, never ✓ (got: ${out.split('\n')[0]})`)
  expect(/⚠ config-load-error: tailwind\.config\.mjs — .*not-installed-plugin.* — its theme \(colours, radius, type scale, spacing scale\) was not read/.test(out), `[repro] the failure is named by file and error (got:\n${out})`)
  expect(/1 file\(s\) skipped \(1 config-load-error\) — see warnings/.test(out), '[repro] ...and counted on the summary line as a named skip')
  expect(/type scale: 2 step\(s\) \(2 carried forward, not re-verified — tailwind\.config\.mjs not loaded\)/.test(out), '[repro] the summary line counts the carried type steps beside the axis')
  expect(/spacing scale: \[12, 28\] \(2 carried forward, not re-verified — tailwind\.config\.mjs not loaded\)/.test(out), '[repro] ...and the carried spacingScale values')
  expect(/⚠ carried forward, not re-verified: 2 scales\.type steps \(body, display\) and 2 scales\.spacingScale values \(12, 28\) and 1 palette entry \(brand\) — tailwind\.config\.mjs could not be loaded/.test(out), `[repro] every carried entry is named on a ⚠ line (got:\n${out})`)
  expect(/NOT confirmed against the current config/.test(out), '[repro] ...which says they are not confirmed')
  expect(!/- body|- display|\+ step-16/.test(out), '[repro] the diff removes nothing and adds no step-<px>')
  expect(out.indexOf('carried forward, not re-verified:') > out.indexOf('identity unchanged'), '[repro] the carried line sits directly under the "identity unchanged" claim it qualifies')

  // ── B. dna check ──
  const chk = dna(tmp, ['check', '--audit', '--only=lint'])
  expect(!/✓ ds-lint clean/.test(chk.out), `[check] no bare ✓ over an unread theme (got:\n${chk.out})`)
  expect(/^⚠ ds-lint clean — .* · 1 theme config not loaded$/m.test(chk.out), '[check] the clean headline is ⚠ and says a theme config was not loaded')
  expect(/⚠ config-load-error: tailwind\.config\.mjs — .*not-installed-plugin.*\(theme config: its colours, type scale and spacing scale were not read/.test(chk.out), '[check] the file and error are named, with what was not read')
  const lint = await quiet(() => runLint({ root: tmp, audit: true, base: 'HEAD' }))
  expect(lint.skipped?.configLoadCount === 1 && lint.skipped.configLoad[0].file === 'tailwind.config.mjs' && lint.skipped.configLoad[0].reason === 'config-load-error' && /not-installed-plugin/.test(lint.skipped.configLoad[0].detail), `[check] the result object carries skipped.configLoad (got ${JSON.stringify(lint.skipped)})`)
  expect(lint.skipped.count === 0 && lint.coverage.skipped === 0, '[check] ...outside the file-coverage reconciliation (count stays 0)')

  // ── C. dna doctor ──
  const doc = dna(tmp, ['doctor'])
  expect(/^ {2}⚠ theme-config: tailwind\.config\.mjs could not be loaded \(config-load-error\) — .*not-installed-plugin/m.test(doc.out), `[doctor] a ⚠ theme-config line names the file and the error (got:\n${doc.out})`)
  expect(/^ {6}fix: make tailwind\.config\.mjs importable/m.test(doc.out), '[doctor] ...with a fix line')
  const json = JSON.parse(dna(tmp, ['doctor', '--json']).out)
  const tc = json.checks.find((c) => c.id === 'theme-config')
  expect(tc?.status === 'warn' && tc.themeConfig?.file === 'tailwind.config.mjs' && tc.themeConfig.reason === 'config-load-error' && /not-installed-plugin/.test(tc.themeConfig.detail), `[doctor] --json carries the check and its structured themeConfig (got ${JSON.stringify(tc)})`)
  expect(json.summary.warn >= 1 && json.checks.length === 10, '[doctor] ...counted in the summary, as a tenth check (#330: nine ordinary ones)')

  // ── D. MCP ──
  const server = fakeServer()
  for (const g of [checkToolGroup, startToolGroup, doctorToolGroup]) g.register(server, async () => ({ root: tmp }))
  const check = payloadOf(await quiet(() => server.tools.dna_check({ audit: true, cwd: tmp, only: ['lint'] })))
  expect(check.skipped?.configLoad?.[0]?.file === 'tailwind.config.mjs' && /not-installed-plugin/.test(check.skipped.configLoad[0].detail), `[mcp] dna_check forwards skipped.configLoad (got ${JSON.stringify(check.skipped)})`)
  const preview = payloadOf(await quiet(() => server.tools.dna_start_preview({ cwd: tmp, force: true })))
  expect(preview.themeConfigNotLoaded?.file === 'tailwind.config.mjs' && preview.themeConfigNotLoaded.reason === 'config-load-error', `[mcp] dna_start_preview carries themeConfigNotLoaded (got ${JSON.stringify(preview.themeConfigNotLoaded)})`)
  expect(JSON.stringify(preview.carriedForward) === JSON.stringify([
    { rule: 'scales.type.body', axis: 'type', name: 'body', value: 16 },
    { rule: 'scales.type.display', axis: 'type', name: 'display', value: 40 },
    { rule: 'scales.spacingScale', axis: 'spacing', name: null, value: 12 },
    { rule: 'scales.spacingScale', axis: 'spacing', name: null, value: 28 },
    { rule: 'palette.brand', axis: 'palette', name: 'brand', value: '#123456' }, // #663: the theme's colour is an entry
  ]), `[mcp] ...and carriedForward, one record per entry (got ${JSON.stringify(preview.carriedForward)})`)
  expect(preview.typeScale.length === 2 && preview.typeScale.every((t) => t.carried === true), '[mcp] ...and each carried typeScale entry is flagged carried: true')
  expect(/carried forward, not re-verified/.test(preview.summary), '[mcp] ...and the summary string says so')
  const doctor = payloadOf(await server.tools.dna_doctor({ cwd: tmp }))
  expect(doctor.checks.some((c) => c.id === 'theme-config' && c.status === 'warn'), '[mcp] dna_doctor carries the theme-config warn check')

  // ── K. config restored ──
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), OK_THEME)
  const again = dna(tmp, ['start', '--force'])
  expect(/^✓ identity re-extracted/m.test(again.out) && /identity unchanged/.test(again.out) && !/carried forward|config-load-error/.test(again.out), `[restored] once the config loads the run is an ordinary "identity unchanged" (got:\n${again.out})`)
  expect(identity(tmp) === before, '[restored] ...and the file is still byte-identical')
  const docOk = JSON.parse(dna(tmp, ['doctor', '--json']).out)
  expect(docOk.checks.length === 9 && !docOk.checks.some((c) => c.id === 'theme-config'), '[restored] doctor has no theme-config line when the config loads')
  const chkOk = dna(tmp, ['check', '--audit', '--only=lint'])
  expect(/^✓ ds-lint clean/m.test(chkOk.out) && !/theme config/.test(chkOk.out), '[restored] check is a plain ✓ again')
}

// ── E. fresh start, unloadable config ────────────────────────────────────────────
{
  const tmp = mktmp('fresh', { config: BROKEN })
  const { out, code } = dna(tmp, ['start'])
  expect(code === 0 && /^⚠ identity created/m.test(out), `[fresh] headline is ⚠ (got: ${out.split('\n')[0]})`)
  expect(/⚠ config-load-error: tailwind\.config\.mjs — .*not-installed-plugin.*was not read; nothing it declares is in this extraction/.test(out), `[fresh] the run says the theme could not be read (got:\n${out})`)
  expect(!/carried forward/.test(out), '[fresh] nothing is carried — there was no previous identity')
  const draft = await quiet(() => computeIdentity({ root: tmp, force: true }))
  expect(draft.themeConfigNotLoaded?.file === 'tailwind.config.mjs' && draft.structured.themeConfigNotLoaded?.reason === 'config-load-error', '[fresh] the draft and its structured view carry themeConfigNotLoaded')
}

// ── F/G. a config that LOADS behaves as before (#240) ────────────────────────────
{
  const tmp = mktmp('loaded-nofont')
  dna(tmp, ['start'])
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), `export default { theme: { extend: { colors: { brand: '#123456' } } } }\n`)
  const { out } = dna(tmp, ['start', '--force'])
  expect(/- body: 16/.test(out) && /- display: 40/.test(out), `[loaded-no-fontSize] a config that loads and declares no fontSize removes the steps (got:\n${out})`)
  expect(!/config-load-error|carried forward/.test(out), '[loaded-no-fontSize] ...and is not reported as a load failure')
  expect(!typeBlock(identity(tmp)).includes('body'), '[loaded-no-fontSize] ...and they are gone from the file')
  const doc = await runDoctor({ root: tmp })
  expect(!doc.checks.some((c) => c.id === 'theme-config'), '[loaded-no-fontSize] doctor adds no theme-config line')
}
{
  const tmp = mktmp('loaded-drop')
  dna(tmp, ['start'])
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), OK_THEME.replace(`, display: '40px'`, ''))
  const { out } = dna(tmp, ['start', '--force'])
  expect(/type: 0 added, 1 removed/.test(out) && /- display: 40/.test(out) && typeBlock(identity(tmp)).join(',') === 'body', `[loaded-drop] a loaded config that no longer declares a step removes it (got ${typeBlock(identity(tmp))})`)
  expect(/^✓ identity re-extracted/m.test(out), '[loaded-drop] ...under a ✓ headline')
}

// ── H. a previous scale of `step-<px>` names: scan runs, nothing removed on name shape ──
{
  const tmp = mktmp('usage', { config: `export default { theme: { extend: { colors: { brand: '#123456' } } } }\n` })
  dna(tmp, ['start'])
  expect(typeBlock(identity(tmp)).join(',') === 'step-16', `[usage] with no theme fontSize the scale comes from CSS usage (got ${typeBlock(identity(tmp))})`)
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), BROKEN)
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), CSS.replace('font-size: 16px', 'font-size: 20px'))
  const { out } = dna(tmp, ['start', '--force'])
  expect(typeBlock(identity(tmp)).join(',') === 'step-16,step-20' && /\+ step-20: 20/.test(out), `[usage] the usage scan still runs — step-20 is added (got ${typeBlock(identity(tmp))})`)
  expect(!/- step-16/.test(out), '[usage] step-16 is NOT removed: with the config unread it cannot be told from a theme step')
  expect(/type scale: 2 step\(s\) \(1 carried forward, not re-verified/.test(out) && /⚠ carried forward, not re-verified: 1 scales\.type step \(step-16\) and 1 palette entry \(brand\) — /.test(out), `[usage] ...it is counted and named as carried (got:\n${out})`)
  expect(/an entry that is simply no longer used is kept as well until the config loads/.test(out), '[usage] ...and the line says a merely-unused step is kept too')
  // once the config loads (and declares no fontSize) the stale step goes, as on any run
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), `export default { theme: { extend: { colors: { brand: '#123456' } } } }\n`)
  const ok = dna(tmp, ['start', '--force'])
  expect(typeBlock(identity(tmp)).join(',') === 'step-20' && /- step-16: 16/.test(ok.out) && !/carried forward/.test(ok.out), `[usage] with the config loading again the stale step is removed normally (got ${typeBlock(identity(tmp))})`)
}
{
  // review repro: the THEME's own steps carry the usage scan's name shape
  const theme = `export default { theme: { extend: { fontSize: { 'step-16': '16px', 'step-40': '40px', 'step-64': '64px' } } } }\n`
  const tmp = mktmp('theme-step-names', { config: theme, css: ':root { --ink: #111111; }\n.a { color: var(--ink); font-size: 16px; }\n.b { font-size: 13px; }\n' })
  dna(tmp, ['start'])
  expect(typeBlock(identity(tmp)).join(',') === 'step-16,step-40,step-64', `[theme-step-names] the theme's steps are the scale (got ${typeBlock(identity(tmp))})`)
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), `import plugin from 'not-installed-plugin'\n` + theme)
  const { out } = dna(tmp, ['start', '--force'])
  expect(!/- step-\d+/.test(out), `[theme-step-names] no theme step is removed (got:\n${out})`)
  expect(typeBlock(identity(tmp)).join(',') === 'step-13,step-16,step-40,step-64', `[theme-step-names] step-40 and step-64 are kept; the scan adds the 13px it saw (got ${typeBlock(identity(tmp))})`)
  expect(/⚠ carried forward, not re-verified: 2 scales\.type steps \(step-40, step-64\) — /.test(out) && /type scale: 4 step\(s\) \(2 carried forward, not re-verified/.test(out), '[theme-step-names] the two steps the scan did not reproduce are counted and named as carried')
  const draft = await quiet(() => computeIdentity({ root: tmp, force: true }))
  expect(JSON.stringify(draft.structured.typeScale.filter((t) => t.carried).map((t) => t.name)) === '["step-40","step-64"]', '[theme-step-names] ...and flagged carried: true in the structured view, the scanned steps not')
}

// ── I. a `.js` config: the error names the config, and nothing is left beside it ──
{
  const JS_CONFIG = ['tailwind', 'config', 'js'].join('.') // a plain .js theme config: the one extension Node may refuse to import directly
  const tmp = mktmp('js', { configName: JS_CONFIG })
  dna(tmp, ['start'])
  const before = identity(tmp)
  fs.writeFileSync(path.join(tmp, JS_CONFIG), BROKEN)
  const { out } = dna(tmp, ['start', '--force'])
  expect(/config-load-error: tailwind\.config\.js — .*not-installed-plugin/.test(out) && !/\.dna-tmp-/.test(out), `[js] the error names tailwind.config.js, not a temp copy (got:\n${out.split('\n').filter((l) => l.includes('config-load-error')).join('\n')})`)
  expect(identity(tmp) === before, '[js] the identity is carried byte-identical')
  expect(!fs.readdirSync(tmp).some((f) => f.startsWith('.dna-tmp-')), '[js] no temp copy is left in the project')
  expect(!out.includes(tmp), '[js] the message carries no absolute project path')
}

// ── J. a Node that cannot import .ts — same bucket, its own words ────────────────
// #524 (a): the Node version is whatever `process.version` prints, a prerelease or a build tag included
const TS_REASON = /config-load-error: tailwind\.config\.ts — this Node \(v\d+\.\d+\.\d+[^)\s]*\) cannot import a \.ts file .*the config itself was not evaluated/
for (const v of ['v22.11.0', 'v26.0.0-pre', 'v24.0.0-rc.1', 'v25.1.0-nightly20250101abc', 'v22.0.0+build.5']) {
  expect(TS_REASON.test(`  config-load-error: tailwind.config.ts — this Node (${v}) cannot import a .ts file (x) — the config itself was not evaluated; run dna`), `[ts] the version pattern accepts ${v}`)
}
{
  const tmp = mktmp('ts', { configName: 'tailwind.config.mjs' })
  dna(tmp, ['start'])
  const before = identity(tmp)
  fs.rmSync(path.join(tmp, 'tailwind.config.mjs'))
  const TS_CONFIG = ['tailwind', 'config', 'ts'].join('.')
  fs.writeFileSync(path.join(tmp, TS_CONFIG), `import type { Config } from 'tailwindcss'\nconst config: Config = ${OK_THEME.replace('export default ', '').trim()}\nexport default config\n`)
  // A Node with native type stripping imports this file; turn that off to reach the case.
  // A Node without it (the package's 18.17 floor) is already in it.
  const nodeArgs = process.features?.typescript ? ['--no-experimental-strip-types'] : []
  const r = dna(tmp, ['start', '--force'], nodeArgs)
  if (r.code !== 0 && /bad option/.test(r.err)) {
    console.log(`  • [ts] NOT EXERCISED on ${process.version}: this Node has no --no-experimental-strip-types switch, so a .ts import cannot be made to fail here`)
  } else {
    expect(TS_REASON.test(r.out), `[ts] the reason says this Node cannot import the file type (got:\n${r.out.split('\n').filter((l) => l.includes('config-load-error')).join('\n')})`)
    expect(!/resolver-unavailable/.test(r.out), '[ts] it is not reported as resolver-unavailable')
    expect(identity(tmp) === before && /2 scales\.type steps \(body, display\)/.test(r.out), '[ts] the theme steps are carried, exactly as for any other load failure')
    const chk = dna(tmp, ['check', '--audit', '--only=lint'], nodeArgs)
    expect(/1 theme config not loaded/.test(chk.out) && !/resolver-unavailable/.test(chk.out), '[ts] check names it as a theme config not loaded, not as an unavailable resolver')
  }
  if (process.features?.typescript) {
    const ok = dna(tmp, ['start', '--force'])
    expect(/^✓ identity re-extracted/m.test(ok.out) && !/config-load-error/.test(ok.out), '[ts] the same .ts config loads on a Node that strips types (no failure reported)')
  }
}

// ── L. an adopted entry whose value only the theme declares ──────────────────────
{
  const tmp = mktmp('adopted')
  dna(tmp, ['start'])
  // hand-recorded, non-code provenance, holding the theme's 40px under another name
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), identity(tmp).replace(/^( {4}display: .*)$/m, '$1\n    hero: { value: "40", from: "figma", at: 2026-01-02 }'))
  const settle = dna(tmp, ['start', '--force'])
  const before = identity(tmp)
  expect(/^ {4}hero: \{ value: "40", from: "figma", at: 2026-01-02 \}$/m.test(before), `[adopted] with the theme loaded, the adopted 40px entry is observed and carries no note (got:\n${settle.out})`)
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), BROKEN)
  const { out } = dna(tmp, ['start', '--force'])
  expect(identity(tmp) === before, `[adopted] with the theme unread it is NOT stamped "not seen by the static scan" — the file is byte-identical (got:\n${out})`)
}

// ── M. doctor never writes ───────────────────────────────────────────────────────
{
  // `"type": "commonjs"` switches off Node's module-syntax detection, so on EVERY Node the
  // direct import of this ESM-syntax `.js` config fails the way it does on the 18.17 floor.
  // Until #260 only a temp `.mjs` copy written beside the config could import it, which
  // doctor declined to write and reported as `unknown`. The loader now writes nothing
  // (test/config-import-no-write.test.mjs covers it in full), so doctor answers.
  const JS_CONFIG = ['tailwind', 'config', 'js'].join('.')
  const tmp = mktmp('doctor-nowrite', { configName: JS_CONFIG })
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ type: 'commonjs' }))
  const SPY = ['--require', path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fs-write-spy.cjs')]
  const writes = (r) => r.err.split('\n').filter((l) => l.startsWith('FS-WRITE '))
  const start = dna(tmp, ['start'], SPY)
  expect(!writes(start).some((l) => /\.dna-tmp-|\.mjs$/.test(l)) && typeBlock(identity(tmp)).join(',') === 'body,display', `[doctor-nowrite] \`dna start\` loads this config with no temp copy (writes: ${writes(start).filter((l) => /\.dna-tmp-|\.mjs$/.test(l)).join(' | ') || 'none'}; type: ${typeBlock(identity(tmp))})`)
  const check = dna(tmp, ['check', '--audit', '--only=lint'], SPY)
  expect(!writes(check).some((l) => /\.dna-tmp-|\.mjs$/.test(l)) && /^✓ ds-lint clean/m.test(check.out), '[doctor-nowrite] `dna check` loads it too — a plain ✓, no temp copy')
  const listing = () => fs.readdirSync(tmp).sort().join(',')
  const beforeListing = listing()
  for (const args of [['doctor'], ['doctor', '--json']]) {
    const r = dna(tmp, args, SPY)
    expect(writes(r).length === 0, `[doctor-nowrite] \`dna ${args.join(' ')}\` makes no fs write call at all (got: ${writes(r).join(' | ') || 'none'})`)
    expect(listing() === beforeListing, `[doctor-nowrite] ...and the project root listing is unchanged after \`dna ${args.join(' ')}\``)
  }
  const text = dna(tmp, ['doctor']).out
  expect(!/theme-config/.test(text), `[doctor-nowrite] a config that loads has no theme-config line — not "unknown" (got:\n${text.split('\n').filter((l) => l.includes('theme-config')).join('\n')})`)
  const loaded = JSON.parse(dna(tmp, ['doctor', '--json']).out)
  expect(loaded.checks.length === 9 && !loaded.checks.some((c) => c.id === 'theme-config'), '[doctor-nowrite] --json: the nine ordinary checks (#330: + typescript), no theme-config')
  // a config that is genuinely broken behind the same wall: doctor names its real error
  fs.writeFileSync(path.join(tmp, JS_CONFIG), BROKEN)
  const r2 = dna(tmp, ['doctor'], SPY)
  expect(writes(r2).length === 0 && /⚠ theme-config: tailwind\.config\.js could not be loaded \(config-load-error\) — .*not-installed-plugin/.test(r2.out) && !/theme-config: unknown/.test(r2.out), `[doctor-nowrite] a broken config is a ⚠ naming the error, still with no write (got:\n${r2.out.split('\n').filter((l) => l.includes('theme-config')).join('\n')})`)
  const tc = JSON.parse(dna(tmp, ['doctor', '--json']).out).checks.find((c) => c.id === 'theme-config')
  expect(tc?.status === 'warn' && tc.themeConfig?.reason === 'config-load-error' && !('undetermined' in tc.themeConfig), `[doctor-nowrite] --json: status warn, themeConfig.reason, no \`undetermined\` (got ${JSON.stringify(tc)})`)
  expect(/config-load-error: tailwind\.config\.js — .*not-installed-plugin/.test(dna(tmp, ['check', '--audit', '--only=lint']).out), '[doctor-nowrite] ...the same error `dna check` names')
}

// ── N. doctor, no identity yet ───────────────────────────────────────────────────
{
  const tmp = mktmp('doctor-noidentity', { config: BROKEN })
  const { out } = dna(tmp, ['doctor'])
  expect(/⚠ theme-config: tailwind\.config\.mjs could not be loaded \(config-load-error\) — .*not-installed-plugin.*there is no identity yet, and `dna start` would extract one without anything this config declares/.test(out), `[doctor-noidentity] the warn uses wording that applies before \`dna start\` (got:\n${out})`)
  expect(!/identity\.yaml already records|start --force/.test(out.split('\n').filter((l) => l.includes('theme-config')).join('\n')) && /fix: make tailwind\.config\.mjs importable .* then re-run `dna start`/.test(out), '[doctor-noidentity] ...and does not talk about an identity.yaml or --force that do not exist')
}

// ── O. dna_start_preview no-op payload ───────────────────────────────────────────
{
  const tmp = mktmp('preview-noop', { config: BROKEN, css: '.a { display: block; }\n' })
  const server = fakeServer()
  startToolGroup.register(server, async () => ({ root: tmp }))
  const p = payloadOf(await quiet(() => server.tools.dna_start_preview({ cwd: tmp })))
  expect(p.status === 'no-op' && p.themeConfigNotLoaded?.file === 'tailwind.config.mjs' && p.themeConfigNotLoaded.reason === 'config-load-error', `[preview-noop] "nothing to extract" still names the config that was not read (got ${JSON.stringify(p)})`)
}

console.log(failures ? `\n✗ theme-config-load-failure: ${failures} failure(s).` : '\n✓ theme-config-load-failure: all checks pass.')
process.exit(failures ? 1 : 0)
