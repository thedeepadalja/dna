#!/usr/bin/env node
/**
 * Issue #260 — loading a theme config never writes outside `.dna/`.
 *
 * An ESM-syntax `.js` theme config in a package Node resolves as CommonJS cannot be
 * imported directly on a Node without module-syntax detection (the 18.17 floor). dna used
 * to copy it to a `.dna-tmp-*.mjs` file BESIDE the config, import the copy and remove it:
 * a write in the project root, an EACCES in a read-only project, a stray file when the
 * process died mid-import, and a `dna doctor` that had to answer `unknown`. The config is
 * now evaluated in memory (core/config-import.mjs).
 *
 * `"type": "commonjs"` in the fixture's package.json switches Node's module-syntax
 * detection off, so EVERY Node takes the path 18.17 takes. Every command runs in a child
 * process with the fs-write spy preloaded: a transient file leaves nothing behind to
 * find, so "wrote nothing" can only be asserted at the call.
 *
 * Covers:
 *   A. a config with a relative import, a `../`-style import of an `.mjs` file, a package
 *      import that resolves through `exports` (the `import` condition, not `require`), a
 *      namespace import, a CommonJS plugin, a JSON import, a dynamic import and
 *      `import.meta.url` loads, with the right theme values — under `start`, `check`,
 *      `doctor`, and the MCP tools that build the model — and no write outside `.dna/`;
 *   B. a read-only project directory: the config still loads;
 *   C. no identity: the seed message, exit 0, zero writes; and with a ds-lint config but
 *      no identity, nothing is written outside `.dna/`;
 *   D. `dna doctor` reports the real result: no line when the config loads, a `warn`
 *      naming the real error when it does not — never `unknown`, never a write;
 *   E. errors name the config, never a `data:` URL; a syntax error is V8's own message;
 *      line numbers are the config's own; the config's code runs once per load;
 *   F. a process killed while the config is loading leaves nothing behind;
 *   G. several dna processes loading the same config at once all succeed;
 *   H. a config that imports directly never loads the fallback (or its lexer) at all;
 *   I. in one process the same bytes are evaluated once, changed bytes again, and a
 *      failed load is not remembered;
 *   J. a re-export-only config, a hashbang, a config that already uses the rewrite's own
 *      helper names, import.meta.resolve / import.meta.main;
 *   K. with `Module.prototype._compile` unusable: the vm route where Node has it, a named
 *      load failure where it does not;
 *   L. with no WebAssembly (`node --jitless`).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as nodeModule from 'node:module'
import { loadTokenConfig } from '../core/model.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DNA_BIN = path.join(HERE, '..', 'bin', 'dna.mjs')
const SPY = ['--require', path.join(HERE, 'fixtures', 'fs-write-spy.cjs')]
const DRIVER = path.join(HERE, 'fixtures', 'model-tools-driver.mjs')
const JS_CONFIG = ['tailwind', 'config', 'js'].join('.') // the one extension the fallback exists for
const MJS_CONFIG = ['tailwind', 'config', 'mjs'].join('.')

let failures = 0
// `detail` (a function) is only evaluated, and only printed, when the check fails.
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${String(detail()).split('\n').join('\n           ')}` : ''}`) } else console.log(`  ✓ ${msg}`) }
const noSpy = (text) => text.split('\n').filter((l) => !l.startsWith('FS-WRITE')).join('\n')
// A section that cannot be observed on this platform/Node is a NAMED outcome (#280): it is
// printed where it happens, and counted in the final line, so a green run says how much of it
// was not exercised instead of looking like a full pass.
const notExercised = []
const notRun = (tag, why) => { notExercised.push(tag); console.log(`  • [${tag}] NOT EXERCISED${why.startsWith('on ') ? ' ' : ': '}${why}`) }

console.log('\nconfig-import-no-write (issue #260) — a theme config is loaded without writing outside .dna/')

// `with { type: 'json' }` where this Node parses it, `assert { … }` where it only parses that.
const jsonKeyword = await import(`data:text/javascript,import x from "data:application/json,1" with { type: "json" }`).then(() => 'with', () => 'assert')

const CSS = ':root { --ink: #111111; }\n.a { color: var(--ink); font-size: 16px; padding: 12px; }\n'
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }

/** A project whose theme config Node cannot import directly. `files` are added or replace
 *  the defaults; a `null` value leaves that default out. */
function mkproject(name, files = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-cfgimport-${name}-`)))
  const all = {
    'package.json': JSON.stringify({ type: 'commonjs' }),
    'styles/app.css': CSS,
    'ds-lint.config.json': JSON.stringify({ engine: 'old', includePaths: ['styles'], tokenSources: ['styles/app.css', 'tailwind.config.*'] }),
    ...files,
  }
  for (const [rel, text] of Object.entries(all)) if (text != null) write(path.join(tmp, rel), text)
  return tmp
}

// Everything a config can import, each contributing one theme value that only arrives if
// that import resolved from the config's REAL location and to the right file.
const RICH = {
  'tokens.js': `module.exports = { body: ['16px', { lineHeight: '24px' }] }\n`,                       // relative, CommonJS
  'shared/space.mjs': `export const gutter = '12px'\n`,                                              // relative, in a subdirectory
  'sizes.json': JSON.stringify({ display: '40px' }),                                                 // JSON import
  'late.mjs': `export const late = '64px'\n`,                                                        // dynamic import
  'node_modules/scale-pkg/package.json': JSON.stringify({ name: 'scale-pkg', exports: { '.': { import: './esm.mjs', require: './cjs.cjs' }, './colors': './colors.mjs' } }),
  'node_modules/scale-pkg/esm.mjs': `export default { step: '20px' }\nexport const wide = '28px'\n`, // the build an import must get
  'node_modules/scale-pkg/cjs.cjs': `module.exports = { step: '999px', wide: '999px' }\n`,           // the build a require would get
  'node_modules/scale-pkg/colors.mjs': `export const brand = '#123456'\nexport const ink = { DEFAULT: '#111111', soft: '#222222' }\n`,
  'node_modules/cjs-plugin/package.json': JSON.stringify({ name: 'cjs-plugin', main: 'index.js' }),
  'node_modules/cjs-plugin/index.js': `module.exports = function plugin(fn) { return { handler: fn } }\n`,
  [JS_CONFIG]: [
    `import tokens from './tokens.js'`,
    `import { gutter } from "./shared/space.mjs"`,
    `import scale, { wide } from 'scale-pkg'`,
    `import * as colors from 'scale-pkg/colors'`,
    `import plugin from 'cjs-plugin'`,
    `import sizes from './sizes.json' ${jsonKeyword} { type: 'json' }`,
    `import path from 'node:path'`,
    `import { fileURLToPath } from 'node:url'`,
    `// import nothing from './not-a-real-import.js'`,
    `const text = "import('./not-a-real-import.js') import.meta.url"`,
    `const self = fileURLToPath(import.meta.url)`,
    `if (path.basename(self) !== ${JSON.stringify(JS_CONFIG)}) throw new Error('import.meta.url is ' + import.meta.url)`,
    `const { late } = await import('./late.mjs')`,
    `export default {`,
    `  plugins: [plugin(() => {})],`,
    `  theme: { extend: { fontSize: { ...tokens, ...sizes, late, step: scale.step }, spacing: { gutter, wide }, colors } },`,
    `}`,
    '',
  ].join('\n'),
}
const OK_THEME = `export default { theme: { extend: { fontSize: { body: '16px', display: '40px' }, spacing: { gutter: '12px' } } } }\n`

const run = (tmp, args, { spy = true, script = DNA_BIN, nodeArgs = [] } = {}) => {
  const r = spawnSync(process.execPath, [...nodeArgs, ...(spy ? SPY : []), script, ...args], { cwd: tmp, encoding: 'utf8' })
  const writes = r.stderr.split('\n').filter((l) => l.startsWith('FS-WRITE ')).map((l) => l.split(' ').slice(2).join(' '))
  return { out: r.stdout, err: r.stderr, code: r.status, writes }
}
const dnaDir = (tmp) => path.join(tmp, '.dna')
const inDna = (tmp, p) => path.resolve(tmp, p) === dnaDir(tmp) || path.resolve(tmp, p).startsWith(dnaDir(tmp) + path.sep)
const outside = (tmp, r, alsoAllowed = []) => r.writes.filter((p) => !inDna(tmp, p) && !alsoAllowed.includes(path.relative(tmp, path.resolve(tmp, p))))
const listing = (tmp) => fs.readdirSync(tmp).sort().join(',')
const identity = (tmp) => fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
function typeBlock(text) {
  const lines = text.split('\n')
  const out = {}
  for (let k = lines.indexOf('  type:') + 1; k < lines.length && lines[k].startsWith('    '); k++) out[lines[k].trim().split(':')[0]] = Number(/value: "([\d.]+)"/.exec(lines[k])?.[1])
  return out
}
const RICH_TYPE = JSON.stringify({ body: 16, display: 40, late: 64, step: 20 })

// ── A. every import form, every command, no write outside .dna/ ─────────────────────
{
  const tmp = mkproject('rich', RICH)
  const before = listing(tmp)
  const start = run(tmp, ['start'])
  // `dna start` may write two files of its own outside .dna/ (the agent-instruction block and
  // the .gitignore entries), nothing to do with loading the config — and since #329 only
  // with a yes or `--yes`: this run is not interactive, so it proposes them and writes neither.
  const STARTS_OWN = ['CLAUDE.md', '.gitignore']
  expect(start.code === 0 && /^✓ identity created/m.test(start.out) && !/config-load-error/.test(start.out), `[rich] \`dna start\` loads the config`, () => `\n${start.out}${start.err.split('\n').filter((l) => !l.startsWith('FS-WRITE')).join('\n')}`)
  expect(JSON.stringify(typeBlock(identity(tmp))) === RICH_TYPE, `[rich] the type scale carries one value per import form: relative CJS (body 16), JSON (display 40), dynamic (late 64), package via the \`import\` condition (step 20, not the require build's 999)`, () => `${JSON.stringify(typeBlock(identity(tmp)))}`)
  expect(/^ {2}spacingScale: \[12, 28\]$/m.test(identity(tmp)), '[rich] the spacing scale carries the subdirectory .mjs import (12) and the package\'s named export (28)')
  expect(start.writes.length > 0 && outside(tmp, start, STARTS_OWN).length === 0, `[rich] \`dna start\` writes nothing outside .dna/ but its own two files`, () => `${outside(tmp, start, STARTS_OWN).join(' | ') || 'none'}`)
  expect(listing(tmp) === [...before.split(','), '.dna'].sort().join(','), `[rich] ...and the project root holds exactly what it did, plus .dna (#329: not interactive, so CLAUDE.md/.gitignore are only proposed)`, () => `${listing(tmp)}`)

  const afterStart = listing(tmp)
  const check = run(tmp, ['check', '--record', '--audit', '--only=lint'])
  expect(check.code === 0 && /^✓ ds-lint clean/m.test(check.out) && !/theme config/.test(check.out), `[rich] \`dna check\` is a plain ✓ — the theme was read`, () => `\n${check.out}`)
  expect(check.writes.length > 0 && outside(tmp, check).length === 0, `[rich] \`dna check\` writes nothing outside .dna/`, () => `${outside(tmp, check).join(' | ') || 'none'}`)
  const force = run(tmp, ['start', '--force'])
  expect(/identity unchanged/.test(force.out) && outside(tmp, force, STARTS_OWN).length === 0, `[rich] \`dna start --force\` re-derives the same identity, with no write outside .dna/`, () => `${outside(tmp, force, STARTS_OWN).join(' | ') || 'none'}`)

  for (const args of [['doctor'], ['doctor', '--json']]) {
    const r = run(tmp, args)
    expect(r.writes.length === 0, `[rich] \`dna ${args.join(' ')}\` makes no fs write call at all`, () => `${r.writes.join(' | ') || 'none'}`)
  }
  const doc = run(tmp, ['doctor'], { spy: false })
  expect(!/theme-config/.test(doc.out), `[rich] doctor has no theme-config line: the config loads, and doctor can tell`, () => `\n${doc.out}`)
  const json = JSON.parse(run(tmp, ['doctor', '--json'], { spy: false }).out)
  expect(json.checks.length === 9 && !json.checks.some((c) => c.id === 'theme-config'), '[rich] ...and --json has the nine ordinary checks (#330: + typescript), no theme-config')

  // the MCP tools that build the model, and buildModel itself
  const mcp = run(tmp, [tmp], { script: DRIVER })
  let res = null
  try { res = JSON.parse(mcp.out) } catch { /* reported below */ }
  expect(res != null, `[rich] the MCP driver ran`, () => `${mcp.err.split('\n').filter((l) => !l.startsWith('FS-WRITE')).slice(-3).join(' / ')}`)
  if (res) {
    expect(outside(tmp, mcp).length === 0, `[rich] dna_check + dna_start_preview + dna_doctor + dna_resolve write nothing outside .dna/`, () => `${outside(tmp, mcp).join(' | ') || 'none'}`)
    expect(!res.check.skipped?.configLoadCount && res.check.status !== 'no-identity', `[rich] dna_check read the theme`, () => `${JSON.stringify(res.check.skipped)}`)
    expect(!res.preview.themeConfigNotLoaded && JSON.stringify(Object.fromEntries(res.preview.typeScale.map((t) => [t.name, t.px]))) === RICH_TYPE, `[rich] dna_start_preview derives the same type scale`, () => `${JSON.stringify(res.preview.typeScale)}`)
    expect(!res.doctor.checks.some((c) => c.id === 'theme-config'), '[rich] dna_doctor has no theme-config check')
    expect(JSON.stringify(res.resolve).includes('step'), `[rich] dna_resolve finds the package-declared 20px step`, () => `${JSON.stringify(res.resolve).slice(0, 200)}`)
    expect(res.model.tokenConfig?.loaded === true && res.model.fontTokens.step === 20 && JSON.stringify(res.model.spacingScale) === '[12,28]', `[rich] buildModel: the config is loaded, with its fontSize and spacing`, () => `${JSON.stringify(res.model.tokenConfig)}`)
    expect(['brand', 'ink', 'ink-soft'].every((c) => res.model.colorTokens.includes(c)), `[rich] buildModel: a namespace import's exports are the theme colours`, () => `${res.model.colorTokens.join(',')}`)
  }
  expect(listing(tmp) === afterStart, '[rich] after all of it the project root listing is unchanged')
}

// ── B. a read-only project directory ────────────────────────────────────────────────
{
  const tmp = mkproject('readonly', RICH)
  run(tmp, ['start'], { spy: false })
  fs.chmodSync(tmp, 0o555)
  let enforced = false
  try { fs.writeFileSync(path.join(tmp, 'probe'), ''); fs.rmSync(path.join(tmp, 'probe')) } catch { enforced = true }
  if (!enforced) {
    notRun('readonly', 'this platform/user can still create files in a 0555 directory, so a read-only project cannot be made here')
  } else {
    const check = run(tmp, ['check', '--record', '--audit', '--only=lint'])
    expect(check.code === 0 && /^✓ ds-lint clean/m.test(check.out) && !/config-load-error|EACCES|EPERM/.test(check.out + check.err), `[readonly] \`dna check\` loads the config in a project root it cannot write to`, () => `\n${check.out}${check.err.split('\n').filter((l) => !l.startsWith('FS-WRITE')).join('\n')}`)
    expect(outside(tmp, check).length === 0, '[readonly] ...attempting no write outside .dna/')
    const force = run(tmp, ['start', '--force'])
    expect(!/config-load-error|carried forward/.test(force.out) && JSON.stringify(typeBlock(identity(tmp))) === RICH_TYPE, `[readonly] \`dna start --force\` reads the theme too`, () => `\n${force.out.split('\n').slice(0, 4).join('\n')}`)
    const doc = run(tmp, ['doctor'])
    expect(doc.writes.length === 0 && !/theme-config/.test(doc.out), '[readonly] doctor: no write, no theme-config line')
  }
  fs.chmodSync(tmp, 0o755)
}

// ── C. no identity ──────────────────────────────────────────────────────────────────
{
  // no identity and no ds-lint config: the seed message, exit 0, zero writes
  const tmp = mkproject('seed', { ...RICH, 'ds-lint.config.json': null })
  const before = listing(tmp)
  const r = run(tmp, ['check'])
  expect(r.code === 0 && /^No identity found — nothing to check\./m.test(r.out), `[no-identity] the seed message, exit 0`, () => `\n${r.out}`)
  expect(r.writes.length === 0 && listing(tmp) === before && !fs.existsSync(dnaDir(tmp)), `[no-identity] zero writes — not even .dna/`, () => `${r.writes.join(' | ') || 'none'}`)
  const doc = run(tmp, ['doctor'])
  expect(doc.writes.length === 0 && !/theme-config/.test(doc.out) && listing(tmp) === before, '[no-identity] doctor: zero writes, and no theme-config line')
}
{
  // a ds-lint config but no identity, in a git repository: `dna check` runs, and builds the model
  const tmp = mkproject('noidentity-config', RICH)
  const git = (...a) => spawnSync('git', ['-c', 'user.email=dna@example.invalid', '-c', 'user.name=dna', ...a], { cwd: tmp, encoding: 'utf8' })
  git('init', '-q', '.'); git('config', 'maintenance.auto', 'false'); git('config', 'gc.auto', '0'); git('add', '-A'); git('commit', '-q', '-m', 'init')
  const before = listing(tmp)
  const r = run(tmp, ['check'])
  expect(r.code === 0 && r.writes.length > 0 && outside(tmp, r).length === 0, `[no-identity+config] \`dna check\` (exit ${r.code}) writes only under .dna/`, () => `${outside(tmp, r).join(' | ') || 'none'}`)
  expect(listing(tmp) === [...before.split(','), '.dna'].sort().join(','), '[no-identity+config] ...and the project root gains .dna/ and nothing else')
  expect(['', '?? .dna/'].includes(git('status', '--short').stdout.trim()), `[no-identity+config] ...which is all git sees (#665: a check no longer writes the ledger, so usually nothing)`, () => `${git('status', '--short').stdout.trim()}`)
}

// ── D. doctor reports the real result ───────────────────────────────────────────────
{
  const tmp = mkproject('doctor', { [JS_CONFIG]: OK_THEME })
  run(tmp, ['start'], { spy: false })
  const ok = JSON.parse(run(tmp, ['doctor', '--json'], { spy: false }).out)
  expect(!ok.checks.some((c) => c.id === 'theme-config') && ok.checks.every((c) => !/temporary copy/.test(c.detail)), `[doctor] a config that loads: no theme-config check, and no "unknown … temporary copy"`, () => `${JSON.stringify(ok.checks.find((c) => c.id === 'theme-config'))}`)
  // the same file, now genuinely broken: doctor says so itself, with the real error
  fs.writeFileSync(path.join(tmp, JS_CONFIG), `import plugin from 'not-installed-plugin'\n` + OK_THEME)
  const bad = run(tmp, ['doctor'])
  expect(bad.writes.length === 0, `[doctor] a broken config: still no write`, () => `${bad.writes.join(' | ') || 'none'}`)
  expect(/^ {2}⚠ theme-config: tailwind\.config\.js could not be loaded \(config-load-error\) — Cannot find package 'not-installed-plugin' imported from tailwind\.config\.js\./m.test(bad.out), `[doctor] ...and a ⚠ line naming the file and Node's own error`, () => `\n${bad.out}`)
  const tc = JSON.parse(run(tmp, ['doctor', '--json'], { spy: false }).out).checks.find((c) => c.id === 'theme-config')
  expect(tc?.status === 'warn' && tc.themeConfig?.reason === 'config-load-error' && !('undetermined' in tc.themeConfig) && typeof tc.fix === 'string', `[doctor] --json: status warn, a fix, themeConfig.reason — no \`undetermined\``, () => `${JSON.stringify(tc)}`)
  const chk = run(tmp, ['check', '--record', '--audit', '--only=lint'], { spy: false })
  expect(/config-load-error: tailwind\.config\.js — Cannot find package 'not-installed-plugin' imported from tailwind\.config\.js /.test(chk.out), '[doctor] ...the same error `dna check` reports')
}

// ── E. what an error says ───────────────────────────────────────────────────────────
{
  const cases = {
    'a missing relative import': [`import x from './missing-tokens.mjs'\n` + OK_THEME, /Cannot find module .*missing-tokens\.mjs.* imported from tailwind\.config\.js/],
    'a syntax error': [`import x from 'node:path'\nexport default { theme: { extend: { fontSize: { display: '40px' } }\n`, /config-load-error: tailwind\.config\.js — Unexpected end of input /],
    'a config that throws': [`const boom = () => { throw new Error('boom at ' + new Error().stack.split('\\n')[1].replace(/^.*:(\\d+):\\d+\\)?$/, 'line $1')) }\n\nexport default { theme: boom() }\nvoid import.meta.url\n`, /config-load-error: tailwind\.config\.js — boom at line 1 /],
    'an export the module does not have': [`import { nope } from './tokens.js'\n` + OK_THEME, /config-load-error: tailwind\.config\.js — The requested module '\.\/tokens\.js' does not provide an export named 'nope' /],
  }
  for (const [what, [config, re]] of Object.entries(cases)) {
    const tmp = mkproject('error', { [JS_CONFIG]: config, 'tokens.js': RICH['tokens.js'] })
    const r = run(tmp, ['start'])
    expect(re.test(r.out), `[errors] ${what}: named as the config's own error`, () => `${r.out.split('\n').find((l) => l.includes('config-load-error'))}`)
    expect(!/data:/.test(r.out) && !r.out.includes(tmp) && outside(tmp, r, ['CLAUDE.md', '.gitignore']).length === 0, `[errors] ${what}: no data: URL, no absolute path, no write outside .dna/`)
  }
}

{
  // the config's own code runs once per load — the syntax check before it evaluates nothing
  const tmp = mkproject('once', { [JS_CONFIG]: `import 'node:path'\nprocess.stderr.write('EVALUATED\\n')\n` + OK_THEME })
  const r = run(tmp, ['doctor'])
  expect(r.err.split('\n').filter((l) => l === 'EVALUATED').length === 1, '[errors] a config with a side effect is evaluated exactly once by `dna doctor`', () => r.err)
}

// ── F. killed mid-load ──────────────────────────────────────────────────────────────
{
  const tmp = mkproject('killed', { [JS_CONFIG]: `import 'node:path'\nprocess.stderr.write('IN-CONFIG\\n')\nawait new Promise((resolve) => setTimeout(resolve, 60000))\n` + OK_THEME })
  const before = listing(tmp)
  const reached = await new Promise((resolve) => {
    const child = spawn(process.execPath, [DNA_BIN, 'start'], { cwd: tmp, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = '', inConfig = false
    const giveUp = setTimeout(() => child.kill('SIGKILL'), 30000)
    child.stderr.on('data', (d) => { err += d; if (!inConfig && err.includes('IN-CONFIG')) { inConfig = true; child.kill('SIGKILL') } })
    child.on('exit', () => { clearTimeout(giveUp); resolve(inConfig) })
  })
  expect(reached, '[killed] fixture: the process was killed while the config was being evaluated')
  expect(listing(tmp) === before, `[killed] nothing is left behind in the project`, () => `${before} — after: ${listing(tmp)}`)
}

// ── G. concurrent loads ─────────────────────────────────────────────────────────────
{
  const tmp = mkproject('concurrent', RICH)
  run(tmp, ['start'], { spy: false })
  const before = listing(tmp)
  const results = await Promise.all(Array.from({ length: 6 }, () => new Promise((resolve) => {
    const child = spawn(process.execPath, [DNA_BIN, 'doctor', '--json'], { cwd: tmp, stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.setEncoding('utf8') // a character split across chunks stays whole
    child.stdout.on('data', (d) => { out += d })
    child.on('exit', (code) => resolve({ code, out }))
  })))
  expect(results.every((r) => r.code === 0 && !JSON.parse(r.out).checks.some((c) => c.id === 'theme-config')), `[concurrent] six processes loading the same config at once all load it`, () => `${results.map((r) => r.code)}`)
  expect(listing(tmp) === before, '[concurrent] ...and leave the project root as it was')
}

// ── H. a config that imports directly never reaches the fallback ────────────────────
{
  // The fallback (core/config-import.mjs) and its lexer are loaded on demand, so on a config
  // Node imports directly neither may be loaded. The control is the forced fixture, where both
  // must be. Loading is observed one of two ways, because no single way works on every Node:
  //   - where the Node has `module.registerHooks` (22.15+, Node 26 included): a load hook, in a
  //     --import preload, that names every module Node loads, on stderr. NODE_DEBUG=esm stopped
  //     naming loaded modules on Node 26 (#280), which is why this exists;
  //   - on the Nodes without it (18, 20): NODE_DEBUG=esm.
  // If the control does not show the fallback by either, the claim cannot be observed here and
  // the section says so by name (counted in the final line), never a silent pass.
  // (NODE_DEBUG=esm on Node 26 dumps module SOURCE to stderr, and that source names the fallback
  // in comments: so the hook's own lines are the only thing read there, and NODE_DEBUG is not set.)
  const HOOK_RE = /^dna-test-module-load .*(core\/config-import\.mjs|es-module-lexer)/m
  const DEBUG_RE = /core[\\/]config-import\.mjs|es-module-lexer/
  const hookProbe = typeof nodeModule.registerHooks === 'function'
    ? (() => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-load-probe-'))
        const file = path.join(dir, 'probe.mjs')
        fs.writeFileSync(file, "import { registerHooks } from 'node:module'\nregisterHooks({ load(url, context, nextLoad) { process.stderr.write('dna-test-module-load ' + url + '\\n'); return nextLoad(url, context) } })\n")
        return ['--import', pathToFileURL(file).href]
      })()
    : []
  const FALLBACK_RE = hookProbe.length ? HOOK_RE : DEBUG_RE
  const loads = (tmp, args) => spawnSync(process.execPath, [...hookProbe, DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8', env: hookProbe.length ? process.env : { ...process.env, NODE_DEBUG: 'esm' } })
  const forced = mkproject('direct-control', { [JS_CONFIG]: OK_THEME })
  const control = loads(forced, ['start'])
  if (!FALLBACK_RE.test(control.stderr)) {
    notRun('direct', `on ${process.version}: neither a module.registerHooks load hook (${hookProbe.length ? 'available, but it did not name the fallback' : 'this Node has none'}) nor NODE_DEBUG=esm names the modules this Node loads, so "the fallback was not loaded" cannot be observed`)
  } else {
    expect(/^✓ identity created/m.test(control.stdout), `[direct] control: on the forced fixture the fallback module is loaded, and seen (${hookProbe.length ? 'by a registerHooks load hook' : 'by NODE_DEBUG=esm'})`)
    const direct = mkproject('direct', { [MJS_CONFIG]: OK_THEME })
    for (const args of [['start'], ['check', '--record', '--audit', '--only=lint'], ['doctor']]) {
      const d = loads(direct, args)
      expect(d.status === 0 && !/config-load-error|theme-config/.test(d.stdout) && !FALLBACK_RE.test(d.stderr), `[direct] \`dna ${args.join(' ')}\` on an .mjs config: Node imports it, and neither the fallback nor its lexer is loaded`, () => d.stdout + d.stderr.split('\n').filter((l) => FALLBACK_RE.test(l)).join('\n'))
    }
  }
}

// ── I. one evaluation per content of the file, per process ──────────────────────────
{
  // A long-lived process (`dna mcp`) loads the config once per tool call, and Node never
  // frees an evaluated module. So the same bytes are evaluated once; changed bytes are
  // evaluated again, and seen; a failed load is not remembered.
  const config = (size) => `globalThis.DNA_TEST_EVALUATIONS = (globalThis.DNA_TEST_EVALUATIONS || 0) + 1\nexport default { theme: { extend: { fontSize: { display: '${size}' } } } }\n`
  const tmp = mkproject('reload', { [JS_CONFIG]: config('40px') })
  const file = path.join(tmp, JS_CONFIG)
  const load = () => loadTokenConfig([file], tmp)
  const first = await load()
  const again = await load()
  expect(first.loaded === true && again.theme.fontSize.display === '40px' && globalThis.DNA_TEST_EVALUATIONS === 1, '[reload] the same bytes loaded twice in one process are evaluated once', () => `${globalThis.DNA_TEST_EVALUATIONS} evaluation(s); ${JSON.stringify(first)}`)
  fs.writeFileSync(file, config('48px'))
  const changed = await load()
  expect(changed.loaded === true && changed.theme.fontSize.display === '48px' && globalThis.DNA_TEST_EVALUATIONS === 2, '[reload] changed bytes are evaluated again, and the new value is seen (48px)', () => `${globalThis.DNA_TEST_EVALUATIONS} evaluation(s); ${JSON.stringify(changed)}`)
  fs.writeFileSync(file, `import plugin from 'not-installed-plugin'\n` + config('48px'))
  const broken = await load()
  fs.writeFileSync(file, config('40px'))
  const back = await load()
  expect(broken.loaded === false && /not-installed-plugin/.test(broken.detail) && back.loaded === true && back.theme.fontSize.display === '40px' && globalThis.DNA_TEST_EVALUATIONS === 3, '[reload] a failed load is reported, not remembered; the first bytes written back are evaluated afresh (40px)', () => `${globalThis.DNA_TEST_EVALUATIONS} evaluation(s); ${JSON.stringify([broken, back])}`)
  delete globalThis.DNA_TEST_EVALUATIONS
}
{
  // Issue #261 — when the CONFIG never changes, a one-shot process gives the same bytes
  // the same verdict on every build: the load fails because a file it imports is missing,
  // the file appears, and a later build IN THIS PROCESS still reports the failure. (#260
  // had it the other way — "the failure not cached" — which let one `dna check` name a
  // config unread in its lint step and use its theme in the next.) Noticing that the
  // cause has gone is the long-lived server's job, on its own schedule:
  // test/mcp-config-reload.test.mjs, "a failed load is not kept for good". A fresh
  // process, which is what the next command is, loads it.
  const tmp = mkproject('reload-dep', { [JS_CONFIG]: `import { display } from './sizes-later.mjs'\nexport default { theme: { extend: { fontSize: { display } } } }\n` })
  const file = path.join(tmp, JS_CONFIG)
  const before = fs.readFileSync(file)
  const failed = await loadTokenConfig([file], tmp)
  fs.writeFileSync(path.join(tmp, 'sizes-later.mjs'), `export const display = '40px'\n`)
  const again = await loadTokenConfig([file], tmp)
  expect(failed.loaded === false && /sizes-later\.mjs/.test(failed.detail) && again.loaded === false && again.detail === failed.detail && fs.readFileSync(file).equals(before), '[reload] a load that failed gives the same failure for the same bytes later in the same process — one verdict per content, per process', () => JSON.stringify([failed, again]))
  const fresh = spawnSync(process.execPath, [DNA_BIN, 'check', '--audit', '--only=lint'], { cwd: tmp, encoding: 'utf8' })
  expect(/ds-lint/.test(fresh.stdout) && !/config-load-error|theme config not loaded/.test(fresh.stdout), '[reload] ...and the next command, a new process, loads the untouched config now that its import exists', () => fresh.stdout)
}

// ── J. more shapes a config can have ────────────────────────────────────────────────
{
  const loadsWith = (name, files, want, what) => {
    const tmp = mkproject(name, files)
    const r = run(tmp, ['start'])
    const got = fs.existsSync(path.join(tmp, '.dna/identity.yaml')) ? JSON.stringify(typeBlock(identity(tmp))) : '(no identity)'
    expect(r.code === 0 && !/config-load-error/.test(r.out) && got === JSON.stringify(want) && outside(tmp, r, ['CLAUDE.md', '.gitignore']).length === 0, what, () => `${got}\n${r.out}${noSpy(r.err)}`)
  }
  // nothing but re-exports: `export … from` and `export * from` are imports too
  loadsWith('reexport', {
    'theme.mjs': `export default { theme: { extend: { fontSize: { body: '16px', display: '40px' } } } }\nexport const unused = 1\n`,
    'extra.mjs': `export const extra = 2\n`,
    [JS_CONFIG]: `export { default } from './theme.mjs'\nexport * from "./extra.mjs"\n`,
  }, { body: 16, display: 40 }, '[shapes] a config that is only `export { default } from` + `export * from` loads')
  // a hashbang first line (a short one, which the lexer alone does not step over)
  loadsWith('hashbang', { 'tokens.js': RICH['tokens.js'], [JS_CONFIG]: `#!/x\nimport tokens from './tokens.js'\nexport default { theme: { extend: { fontSize: { ...tokens, display: import.meta.url ? '40px' : '1px' } } } }\n` }, { body: 16, display: 40 }, '[shapes] a config with a hashbang line loads')
  // the config already uses the names the rewrite would pick for its two helpers
  loadsWith('collision', { 'late.mjs': RICH['late.mjs'], [JS_CONFIG]: [
    `import 'node:path'`,
    `const __import__ = '16px', __import_meta__ = '40px'`,
    `const { late } = await import('./late.mjs')`,
    `export default { theme: { extend: { fontSize: { body: __import__, display: import.meta.url.startsWith('file:') ? __import_meta__ : '1px', late } } } }`,
    '',
  ].join('\n') }, { body: 16, display: 40, late: 64 }, '[shapes] a config that itself declares `__import__` and `__import_meta__` loads, with its own values intact')

  // import.meta: `resolve` and `main`, on the Nodes that have them
  if (typeof import.meta.resolve !== 'function') {
    notRun('shapes', `on ${process.version}: this Node has no import.meta.resolve, so neither has the config`)
  } else {
    const tmp = mkproject('resolve', { ...RICH, [JS_CONFIG]: [
      `import 'node:path'`,
      `const rel = import.meta.resolve('./tokens.js')`,
      `if (rel !== new URL('./tokens.js', import.meta.url).href) throw new Error('relative resolve gave ' + rel)`,
      `export default { theme: { extend: { fontSize: { display: import.meta.resolve('scale-pkg') } } } }`,
      '',
    ].join('\n') })
    const r = run(tmp, ['start'])
    expect(/config-load-error: tailwind\.config\.js — import\.meta\.resolve\("scale-pkg"\) is not supported in tailwind\.config\.js on this Node \(v[\d.]+\): the file is ESM syntax in a CommonJS package, .* Rename it to \.mjs, or set "type": "module" in its package\.json /.test(r.out), '[shapes] import.meta.resolve: a relative specifier resolves from the config; a package is refused by name, with the way out', () => r.out)
  }
  if (!('main' in import.meta)) {
    notRun('shapes', `on ${process.version}: this Node has no import.meta.main, so neither has the config`)
  } else {
    loadsWith('main', { [JS_CONFIG]: `import 'node:path'\nif (import.meta.main !== false) throw new Error('import.meta.main is ' + import.meta.main)\n` + OK_THEME }, { body: 16, display: 40 }, '[shapes] import.meta.main is false, as in any imported module')
  }
  // #334 — an error message that names the config's `import.meta` names it as the config
  // wrote it, never as the name the rewrite evaluates it under (`__import_meta__`). Every
  // Node: the config's own text, printed by the config.
  {
    const tmp = mkproject('meta-name', { [JS_CONFIG]: `import 'node:path'\nthrow new Error('config text: ' + (() => import.meta.url).toString())\n` })
    const r = run(tmp, ['start'])
    expect(/config-load-error: tailwind\.config\.js — config text: \(\) => import\.meta\.url /.test(r.out) && !/__import_meta__/.test(r.out + r.err), '[shapes] #334: a load error that quotes the config\'s import.meta prints `import.meta`, not dna\'s internal name', () => r.out)
  }
  // …and the case the issue names: a Node with no import.meta.resolve (18.17), whose error
  // V8 words with the receiver's name
  if (typeof import.meta.resolve === 'function') {
    notRun('shapes', `on ${process.version}: this Node has import.meta.resolve, so a call to it does not fail by name (the case above covers the renaming here)`)
  } else {
    const tmp = mkproject('meta-resolve-missing', { [JS_CONFIG]: `import 'node:path'\nconst where = import.meta.resolve('missing')\n` + OK_THEME })
    const r = run(tmp, ['start'])
    expect(/config-load-error: tailwind\.config\.js — import\.meta\.resolve is not a function /.test(r.out) && !/__import_meta__/.test(r.out + r.err), `[shapes] #334: on ${process.version} a call to import.meta.resolve fails as \`import.meta.resolve is not a function\`, not with dna's internal name`, () => r.out)
  }
}

// ── K. without Module.prototype._compile ────────────────────────────────────────────
{
  // The loader compiles its one-line importer with `Module.prototype._compile`. Should a
  // Node ever stop offering that for this call, the documented `vm.compileFunction` route
  // is used where it exists (Node >= 20.12; Node prints an ExperimentalWarning for it), and
  // where it does not the config is a named load failure — never a crash.
  const shim = path.join(os.tmpdir(), `dna-cfgimport-nocompile-${process.pid}.cjs`)
  fs.writeFileSync(shim, `const { Module } = require('node:module'); const orig = Module.prototype._compile\nModule.prototype._compile = function (content, ...rest) { if (String(content).includes('import(specifier, options)')) throw new Error('_compile is unavailable (test shim)'); return orig.call(this, content, ...rest) }\n`)
  const tmp = mkproject('nocompile', RICH)
  const r = run(tmp, ['start'], { nodeArgs: ['--require', shim] })
  const vm = await import('node:vm')
  if (vm.constants?.USE_MAIN_CONTEXT_DEFAULT_LOADER !== undefined) {
    expect(r.code === 0 && !/config-load-error/.test(r.out) && JSON.stringify(typeBlock(identity(tmp))) === RICH_TYPE && outside(tmp, r, ['CLAUDE.md', '.gitignore']).length === 0, `[no-_compile] on ${process.version} the config still loads through vm.compileFunction, with every import form and no write outside .dna/${/ExperimentalWarning: vm\.USE_MAIN_CONTEXT_DEFAULT_LOADER/.test(r.err) ? ' (Node prints its ExperimentalWarning for that route)' : ''}`, () => r.out + noSpy(r.err))
  } else {
    expect(r.code === 0 && /config-load-error: tailwind\.config\.js — _compile is unavailable \(test shim\) /.test(r.out) && outside(tmp, r, ['CLAUDE.md', '.gitignore']).length === 0, `[no-_compile] on ${process.version} (no vm default-loader constant) the config is a named config-load-error, exit 0, no crash, no write outside .dna/`, () => `exit ${r.code}\n${r.out}${noSpy(r.err)}`)
  }
  fs.rmSync(shim, { force: true })
}

// ── L. without WebAssembly (node --jitless) ─────────────────────────────────────────
{
  // The lexer's default build is WebAssembly, which --jitless removes; its asm.js build
  // is used instead, and the result is the same.
  const tmp = mkproject('jitless', RICH)
  const r = run(tmp, ['start'], { nodeArgs: ['--jitless'] })
  expect(r.code === 0 && !/config-load-error/.test(r.out) && JSON.stringify(typeBlock(identity(tmp))) === RICH_TYPE && outside(tmp, r, ['CLAUDE.md', '.gitignore']).length === 0, '[jitless] `node --jitless dna start` loads the config, with every import form and no write outside .dna/', () => r.out + noSpy(r.err))
  const doc = run(tmp, ['doctor'], { nodeArgs: ['--jitless'] })
  expect(doc.writes.length === 0 && !/theme-config/.test(doc.out), '[jitless] ...and doctor agrees, with no write', () => doc.out)
  // In a file with no `export` statement the asm.js build reports `import.meta` in a
  // different shape than the WebAssembly build does; it must be rewritten all the same.
  // (Such a config declares no theme: it loads, and contributes nothing.)
  const meta = mkproject('jitless-meta', { [JS_CONFIG]: `import 'node:path'\nif (!String(import.meta.url).startsWith('file:')) throw new Error('import.meta.url is ' + import.meta.url)\n` })
  const m = run(meta, ['start'], { nodeArgs: ['--jitless'] })
  expect(m.code === 0 && /^✓ identity created/m.test(m.out) && !/config-load-error/.test(m.out), '[jitless] an `import.meta` the asm.js build reports in its other shape is still the config\'s own URL', () => m.out + noSpy(m.err))
}

console.log(failures ? `\n✗ config-import-no-write: ${failures} failure(s).` : `\n✓ config-import-no-write: all checks pass${notExercised.length ? ` — but ${notExercised.length} section(s) were NOT EXERCISED on this run: ${[...new Set(notExercised)].join(', ')} (see the • lines above)` : ''}.`)
process.exit(failures ? 1 : 0)
