#!/usr/bin/env node
/**
 * Issue #330 — a global or `npx` dna must use the PROJECT's typescript, and `dna start`
 * must name every JS/TS file it does not read.
 *
 * A global install is simulated the way the issue suggests: dna's files are copied into a
 * temp `node_modules/@calibrate-ds/dna` whose `node_modules` has every dependency EXCEPT
 * typescript (a broken install since #753, which made it a dependency), so a bare `import('typescript')` from
 * dna's own files resolves nothing. The project gets `node_modules/typescript`, a link to
 * the real copy. Everything runs as child processes with a deadline.
 *
 *   A. global dna, project with typescript: check, start, inventory, similar, doctor and
 *      the MCP tools (given the project as `cwd`, process cwd elsewhere) all read JS/TS
 *      with the project's copy; `dna doctor` / the `dna_check` payload say which.
 *   B. global dna, project without typescript: the one "not found" reason with the
 *      install hint in check, start and doctor; start names every JS/TS file under
 *      `resolver-unavailable`, its counts reconcile, and the starter config still
 *      includes the TS-only `app/` and `app/components`.
 *   C. dna's own typescript usable, project typescript incompatible (a 7.x stub): dna's
 *      copy is used and check, start and doctor SAY so on an ℹ line, naming both versions.
 *   D. global dna (no typescript) + incompatible project typescript: unavailable, with
 *      both reasons.
 *   E. a JS/TS file whose resolver throws is named `parse-error` by `dna start`.
 *   F. in-process: the lookup is kept per root, and notices a typescript installed later.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { getTypescript, TS_NOT_FOUND_REASON } from '../core/ts-capability.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DNA = path.join(__dirname, '..')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      ${String(typeof detail === 'function' ? detail() : detail).slice(0, 900)}` : ''}`) } else console.log(`  ✓ ${msg}`) }
const J = JSON.stringify
const link = (target, at) => fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir')
const write = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }

console.log('\nts-project-resolution (issue #330) — the project\'s own typescript, and every unread JS/TS file named')

const req = createRequire(import.meta.url)
let tsPkgDir = null, tsVersion = null
try { tsPkgDir = path.dirname(req.resolve('typescript/package.json')); tsVersion = JSON.parse(fs.readFileSync(path.join(tsPkgDir, 'package.json'), 'utf8')).version } catch { /* below */ }
if (!tsPkgDir) {
  console.log('  ✗ typescript (a dependency of this package) does not resolve here — run `npm ci`')
  process.exit(1)
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-ts-resolution-'))
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))

// ── the simulated global install ──────────────────────────────────────────────────────
/** A copy of dna in `<nodeModules>/@calibrate-ds/dna`, every dependency but typescript linked beside it. */
function installDnaCopy(nodeModules) {
  const at = path.join(nodeModules, '@calibrate-ds', 'dna')
  fs.mkdirSync(at, { recursive: true })
  for (const entry of ['bin', 'core', 'render', 'figma', 'mcp', 'index.mjs', 'package.json']) fs.cpSync(path.join(DNA, entry), path.join(at, entry), { recursive: true })
  for (const dep of fs.readdirSync(path.join(DNA, 'node_modules'))) {
    if (dep === 'typescript' || dep.startsWith('.')) continue
    const from = path.join(DNA, 'node_modules', dep)
    if (dep.startsWith('@')) {
      fs.mkdirSync(path.join(nodeModules, dep), { recursive: true })
      for (const sub of fs.readdirSync(from)) if (!(dep === '@calibrate-ds' && sub === 'dna')) link(path.join(from, sub), path.join(nodeModules, dep, sub))
    } else link(from, path.join(nodeModules, dep))
  }
  return at
}
const globalDna = installDnaCopy(path.join(tmp, 'global', 'node_modules'))
const GLOBAL_BIN = path.join(globalDna, 'bin', 'dna.mjs')
const OWN_BIN = path.join(DNA, 'bin', 'dna.mjs')
// The premise: from the copy, typescript does not resolve (else this test proves nothing).
const probe = spawnSync(process.execPath, ['--input-type=module', '-e', "import('typescript').then(() => console.log('resolves'), () => console.log('absent'))"], { cwd: globalDna, encoding: 'utf8', timeout: 30000 })
expect(probe.stdout.trim() === 'absent', '[setup] typescript does not resolve from the simulated global install', () => probe.stdout + probe.stderr)

const dna = (bin, cwd, args) => {
  const r = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', timeout: 120000 })
  return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? ''), stdout: r.stdout ?? '' }
}

/** A TS-only `app/` (stylesheets live in `styles/`), a hard-coded colour in a component. */
function project(name, { ts = 'real' } = {}) {
  const root = path.join(tmp, name)
  write(root, 'package.json', '{ "name": "p", "private": true }\n')
  write(root, 'app/components/Button.tsx', "export function Button() { return <button style={{ color: '#ff8800' }}>go</button> }\n")
  write(root, 'app/components/Card.tsx', 'export function Card() { return <div className="p-4">card</div> }\n')
  write(root, 'app/app.ts', "export const accent = { color: '#00aa55' }\n")
  write(root, 'styles/app.css', ':root { --brand: #3366ff; }\n.a { color: var(--brand); }\n')
  fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true })
  if (ts === 'real') link(tsPkgDir, path.join(root, 'node_modules', 'typescript'))
  if (ts === 'v7') {
    write(root, 'node_modules/typescript/package.json', '{ "name": "typescript", "version": "7.0.0", "main": "index.js" }\n')
    write(root, 'node_modules/typescript/index.js', "module.exports = { version: '7.0.0' }\n") // TypeScript 7's shape: no createSourceFile
  }
  return root
}
// a library component's JSX, and a page that rebuilds it by hand, for `dna similar` to catch
const PANEL = '<div className="rounded-lg border p-4 shadow"><h2 className="text-lg font-bold">t</h2><p className="text-sm leading-6">b</p><button className="px-3 py-1 rounded">go</button></div>'
const configOf = (root) => JSON.parse(fs.readFileSync(path.join(root, 'ds-lint.config.json'), 'utf8'))
const identityOf = (root) => fs.readFileSync(path.join(root, '.dna', 'identity.yaml'), 'utf8')
const doctorTs = (bin, root) => JSON.parse(dna(bin, root, ['doctor', '--json']).stdout).checks.find((c) => c.id === 'typescript')

// ── A. global dna, project with its own typescript ───────────────────────────────────
{
  const root = project('with-ts')
  const start = dna(GLOBAL_BIN, root, ['start', '--yes'])
  expect(start.code === 0 && !/resolver-unavailable|not read/.test(start.out), '[A] dna start reads the .tsx/.ts files (nothing unread)', () => start.out)
  expect(/#ff8800/.test(identityOf(root)) && /#00aa55/.test(identityOf(root)), '[A] ...the colours used in them are in the identity', () => identityOf(root))
  expect(J(configOf(root).includePaths) === J(['app', 'styles']) && J(configOf(root).inventory?.dirs) === J(['app/components']), '[A] ...and the starter config has app and app/components', () => J(configOf(root)))
  write(root, 'app/components/Badge.tsx', "export function Badge() { return <span style={{ color: '#123456' }}>b</span> }\n")
  // a library component and a page that rebuilds it by hand, for `dna similar` to catch
  write(root, 'app/components/Panel.tsx', `export function Panel() { return ${PANEL} }\n`)
  write(root, 'app/pages/Home.tsx', `export function Home() { return <main>${PANEL}</main> }\n`)
  const check = dna(GLOBAL_BIN, root, ['check', '--audit', '--only=lint'])
  expect(!/resolver unavailable|skipped [1-9]/.test(check.out) && /app\/components\/Badge\.tsx:1/.test(check.out), '[A] dna check lints the JS/TS files (a new hard-coded colour is found)', () => check.out)
  const inv = dna(GLOBAL_BIN, root, ['inventory', '--json'])
  expect(/"Button"/.test(inv.stdout) && /"Card"/.test(inv.stdout), '[A] dna inventory lists the components', () => inv.out)
  const sim = dna(GLOBAL_BIN, root, ['similar', '--audit'])
  expect(/app\/pages\/Home\.tsx.*Panel/.test(sim.out), '[A] dna similar parses the JSX (the hand-rebuilt Panel is found)', () => sim.out)
  const doc = doctorTs(GLOBAL_BIN, root)
  expect(doc?.status === 'ok' && doc.typescript.origin === 'project' && doc.typescript.version === tsVersion && doc.detail.startsWith(`typescript ${tsVersion} (project)`), '[A] dna doctor: typescript <version> (project)', () => J(doc))
  // MCP — the tools of the global copy, given the project as `cwd` from another process cwd
  const r = spawnSync(process.execPath, [path.join(__dirname, 'fixtures', 'ts-resolution-driver.mjs'), globalDna, root], { cwd: tmp, encoding: 'utf8', timeout: 120000 })
  let m = {}
  try { m = JSON.parse(r.stdout) } catch { m = { threw: r.stdout + r.stderr } }
  expect(!m.threw, '[A/mcp] the tool calls ran', () => m.threw)
  expect(m.check?.typescript?.origin === 'project' && m.check.typescript.version === tsVersion && !m.check.skipped && m.check.findings?.some((f) => f.file === 'app/components/Badge.tsx'), '[A/mcp] dna_check reads JS/TS with the project\'s typescript, and says so', () => J(m.check).slice(0, 900))
  expect(J(m.checkAgain?.typescript) === J(m.check?.typescript) && m.sameState === true, '[A/mcp] a second call for the same root gets the same lookup, not a reload')
  expect(m.inventory?.count === 4, '[A/mcp] dna_inventory lists the components', () => J(m.inventory))
  expect(m.similar?.findings?.some((f) => f.file === 'app/pages/Home.tsx'), '[A/mcp] dna_similar finds the rebuild', () => J(m.similar))
  expect(m.doctor?.checks?.find((c) => c.id === 'typescript')?.typescript?.origin === 'project', '[A/mcp] dna_doctor names the project copy')
  expect(m.preview?.status === 'draft' && !m.preview.skipped && /#ff8800/.test(m.preview.identityContent), '[A/mcp] dna_start_preview reads the JS/TS files', () => J(m.preview).slice(0, 600))
}

// ── B. global dna, no typescript anywhere ───────────────────────────────────────────
{
  const root = project('no-ts', { ts: 'none' })
  const start = dna(GLOBAL_BIN, root, ['start', '--yes'])
  const files = ['app/app.ts', 'app/components/Button.tsx', 'app/components/Card.tsx']
  expect(start.out.includes(`⚠ 3 JS/TS files not read (${TS_NOT_FOUND_REASON}) — nothing used in them is in this identity:`), '[B] dna start: one headline line with the count and the reason (with the install hint)', () => start.out)
  expect(files.every((f) => start.out.includes(`  ⚠ resolver-unavailable: ${f}\n`)), '[B] ...every unread JS/TS file named under resolver-unavailable', () => start.out)
  expect(/^⚠ identity created/m.test(start.out) && /3 file\(s\) skipped \(3 resolver-unavailable\)/.test(start.out), '[B] ...the identity is not presented as complete, and the counts reconcile (3 matched, 3 named)', () => start.out)
  expect(!/#ff8800/.test(identityOf(root)) && /#3366ff/.test(identityOf(root)), '[B] ...(the stylesheet value is read; the unread files contribute nothing)')
  expect(J(configOf(root).includePaths) === J(['app', 'styles']) && J(configOf(root).inventory?.dirs) === J(['app/components']), '[B] the starter config still has the TS-only app and app/components', () => J(configOf(root)))
  const check = dna(GLOBAL_BIN, root, ['check', '--audit', '--only=lint'])
  expect(check.out.includes(`⚠ JS/TS resolver unavailable: ${TS_NOT_FOUND_REASON}`) && /skipped 3 \(3 resolver-unavailable\)/.test(check.out), '[B] dna check: the same reason, from the same source, and the same 3 files', () => check.out)
  const doc = doctorTs(GLOBAL_BIN, root)
  expect(doc?.status === 'missing' && doc.detail.startsWith(TS_NOT_FOUND_REASON) && doc.typescript.reason === TS_NOT_FOUND_REASON, '[B] dna doctor: the same reason', () => J(doc))
  expect(TS_NOT_FOUND_REASON === 'typescript not found in this project or next to dna — install dna again: it brings its own typescript 5', '[B] ...which says where dna looked and what to install', () => TS_NOT_FOUND_REASON)
  const inv = dna(GLOBAL_BIN, root, ['inventory'])
  expect(inv.out.includes(`inventory — nothing to list (${TS_NOT_FOUND_REASON})`), '[B] dna inventory gives the same reason, with the install hint', () => inv.out)
  const sim = dna(GLOBAL_BIN, root, ['similar', '--audit'])
  expect(sim.out.includes(`similar — nothing to check (${TS_NOT_FOUND_REASON})`), '[B] dna similar too', () => sim.out)
}

// ── B2. global dna, no typescript, and no JS/TS files in scope: not needed, not missing ─
{
  const root = path.join(tmp, 'css-only')
  write(root, 'package.json', '{ "name": "p", "private": true }\n')
  write(root, 'styles/app.css', ':root { --brand: #3366ff; }\n.a { color: var(--brand); }\n')
  dna(GLOBAL_BIN, root, ['start', '--yes'])
  const doc = doctorTs(GLOBAL_BIN, root)
  expect(doc?.status === 'ok' && doc.detail === 'typescript not found; not needed: no JS/TS files in scope' && doc.fix === null, '[B2] dna doctor on a CSS-only project: ok, typescript not needed', () => J(doc))
  write(root, 'styles/widget.ts', "export const w = { color: '#123456' }\n") // a JS/TS file now in scope
  const doc2 = doctorTs(GLOBAL_BIN, root)
  expect(doc2?.status === 'missing' && doc2.detail.startsWith(TS_NOT_FOUND_REASON), '[B2] ...and missing, with the install hint, once a JS/TS file is in scope', () => J(doc2))
}

// ── C. dna's own typescript usable, the project's incompatible ───────────────────────
{
  const root = project('ts7-own', { ts: 'v7' })
  const note = `JS/TS is read with dna's own typescript ${tsVersion}: project typescript 7.0.0 has no compiler API dna can use`
  const start = dna(OWN_BIN, root, ['start', '--yes'])
  expect(start.out.includes(`  ℹ ${note}\n`) && !/resolver-unavailable/.test(start.out) && /#ff8800/.test(identityOf(root)), '[C] dna start uses dna\'s copy and says so, naming both versions', () => start.out)
  const check = dna(OWN_BIN, root, ['check', '--audit', '--only=lint'])
  expect(check.out.includes(`  ℹ ${note}\n`) && !/resolver unavailable/.test(check.out), '[C] dna check says so too', () => check.out)
  const doc = doctorTs(OWN_BIN, root)
  expect(doc?.status === 'ok' && doc.fix === null && doc.typescript.origin === 'dna install' && doc.typescript.note === note && doc.detail.includes(note), '[C] dna doctor: ok with no fix, origin "dna install", the note', () => J(doc))
  const inv = dna(OWN_BIN, root, ['inventory'])
  expect(inv.out.includes(`  ℹ ${note}\n`) && /Button/.test(inv.out), '[C] dna inventory says so too (and lists the components)', () => inv.out)
  const sim = dna(OWN_BIN, root, ['similar', '--audit'])
  expect(sim.out.includes(`  ℹ ${note}\n`), '[C] dna similar says so too', () => sim.out)
  const r = spawnSync(process.execPath, [path.join(__dirname, 'fixtures', 'ts-resolution-driver.mjs'), DNA, root], { cwd: tmp, encoding: 'utf8', timeout: 120000 })
  let m = {}
  try { m = JSON.parse(r.stdout) } catch { m = { threw: r.stdout + r.stderr } }
  expect(m.inventory?.typescriptNote === note && m.similar?.typescriptNote === note && m.check?.typescript?.note === note, '[C/mcp] dna_inventory, dna_similar and dna_check carry the note', () => J({ threw: m.threw, inv: m.inventory, sim: m.similar }).slice(0, 600))
}

// ── C2. a LOCAL install (dna inside the project) whose project typescript is incompatible ─
// dna's own copy IS the project's file: one copy, one reason.
{
  const root = project('ts7-local', { ts: 'v7' })
  const localBin = path.join(installDnaCopy(path.join(root, 'node_modules')), 'bin', 'dna.mjs')
  const reason = 'project typescript 7.0.0 has no compiler API dna can use, and no other typescript was found next to dna — install dna again: it brings its own typescript 5'
  const start = dna(localBin, root, ['start', '--yes'])
  expect(start.out.includes(`  ⚠ 3 JS/TS files not read (${reason}) — nothing used in them is in this identity:`), '[C2] local install: the reason names the project copy and dna\'s missing one', () => start.out)
  const check = dna(localBin, root, ['check', '--audit', '--only=lint'])
  expect(check.out.includes(`  ⚠ JS/TS resolver unavailable: ${reason}\n`), '[C2] ...in dna check too', () => check.out)
}

// ── C3. the package root, imported the way a library consumer does ─────────────────────
{
  const root = project('library', { ts: 'real' })
  write(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['app', 'styles'], inventory: { dirs: ['app/components'] } }) + '\n')
  write(root, 'app/components/Panel.tsx', `export function Panel() { return ${PANEL} }\n`)
  write(root, 'app/pages/Home.tsx', `export function Home() { return <main>${PANEL}</main> }\n`)
  // a structural manifest whose page holds the one section it lists (check:manifest parses JSX)
  write(root, 'app/pages/Hero.tsx', 'export function Hero() { return <section data-section="hero">hi</section> }\n')
  write(root, 'manifest.config.json', JSON.stringify({ manifestDir: 'manifests' }) + '\n')
  write(root, 'manifests/hero.json', JSON.stringify({ screen: 'hero', page: 'app/pages/Hero.tsx', sections: ['hero'] }) + '\n')
  dna(OWN_BIN, root, ['start', '--yes'])
  fs.mkdirSync(path.join(root, 'node_modules', '@calibrate-ds'), { recursive: true })
  link(DNA, path.join(root, 'node_modules', '@calibrate-ds', 'dna'))
  write(root, 'consumer.mjs', `import * as dna from '@calibrate-ds/dna'
const root = process.argv[2]
const out = {}
const silent = console.log; console.log = () => {}
const inv = dna.runInventory({ root, json: true })
out.inventoryIsPromise = inv instanceof Promise
out.inventory = (await inv).count
out.similar = (await dna.runSimilar({ root, audit: true })).status
out.manifest = (await dna.runCheckManifest({ root })).status
console.log = silent
out.before = { keys: Object.keys(dna.RESOLVERS), tsx: !!dna.resolverFor('app/x.tsx', { resolvers: 'auto' }) }
const state = await dna.loadDefaultTypescript(root)
out.after = { keys: Object.keys(dna.RESOLVERS), tsx: !!dna.resolverFor('app/x.tsx', { resolvers: 'auto' }), origin: state.origin }
out.exported = ['loadDefaultTypescript', 'getTypescript', 'withProjectTypescript', 'TS_NOT_FOUND_REASON'].every((k) => k in dna)
process.stdout.write(JSON.stringify(out))
`)
  const r = spawnSync(process.execPath, ['consumer.mjs', root], { cwd: root, encoding: 'utf8', timeout: 120000 })
  let c = {}
  try { c = JSON.parse(r.stdout) } catch { c = { threw: r.stdout + r.stderr } }
  expect(c.inventoryIsPromise === true && c.inventory === 3 && c.similar === 'findings' && c.manifest === 'pass', '[C3] runInventory / runSimilar / runCheckManifest from the package root look typescript up themselves (no extra call)', () => J(c))
  expect(J(c.before?.keys) === J(['postcss']) && c.before.tsx === false, '[C3] the readers outside a command: no JS/TS until a lookup', () => J(c))
  expect(J(c.after?.keys) === J(['jsts', 'postcss']) && c.after.tsx === true && c.after.origin === 'project' && c.exported === true, '[C3] ...and after `await loadDefaultTypescript(root)` (exported from the package root) JS/TS resolution is back', () => J(c))
}

// ── D. global dna (no typescript) and an incompatible project typescript ─────────────
{
  const root = project('ts7-global', { ts: 'v7' })
  const start = dna(GLOBAL_BIN, root, ['start', '--yes'])
  expect(/⚠ 3 JS\/TS files not read \(project typescript 7\.0\.0 has no compiler API dna can use, and no other typescript was found next to dna/.test(start.out), '[D] dna start: unavailable, with both reasons', () => start.out)
  const check = dna(GLOBAL_BIN, root, ['check', '--audit', '--only=lint'])
  expect(/⚠ JS\/TS resolver unavailable: project typescript 7\.0\.0 has no compiler API dna can use, and no other typescript was found next to dna/.test(check.out), '[D] dna check: the same', () => check.out)
}

// ── E. a JS/TS file the resolver cannot parse is named by dna start ──────────────────
{
  const root = project('broken', { ts: 'real' })
  write(root, 'app/components/Broken.tsx', 'export function Broken() {\n  const x = ;\n  return <div />\n}\n')
  const start = dna(GLOBAL_BIN, root, ['start', '--yes'])
  expect(/ {2}⚠ parse-error: app\/components\/Broken\.tsx — app\/components\/Broken\.tsx: \d+ syntax error/.test(start.out) && /^⚠ identity created/m.test(start.out), '[E] dna start names the file under parse-error', () => start.out)
}

// ── F. the lookup is kept per root, and sees a typescript installed later ────────────
{
  const root = path.join(tmp, 'late')
  write(root, 'package.json', '{}\n')
  const before = await getTypescript(root)
  expect(before === await getTypescript(root), '[F] the same root gets the same answer, not a second lookup')
  expect(before.origin !== 'project', `[F] before: not the project's (${before.origin ?? before.reason})`)
  fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true })
  link(tsPkgDir, path.join(root, 'node_modules', 'typescript'))
  const after = await getTypescript(root)
  expect(after.origin === 'project' && after.version === tsVersion, '[F] after `npm i -D typescript` the project copy is found (a long-lived dna mcp sees it)', () => J({ origin: after.origin, reason: after.reason }))
}

console.log(failures ? `\n✗ ts-project-resolution: ${failures} failure(s)` : '\n✓ ts-project-resolution: all checks passed')
process.exit(failures ? 1 : 0)
