#!/usr/bin/env node
/**
 * Issue #279 (items 3, 4 and 5) — in-memory theme config loading (core/config-import.mjs):
 * the import-back cycles the reading did not follow, the import that can never finish, and
 * the module-only constructs that were not retried.
 *
 * `"type": "commonjs"` forces the in-memory path on every Node (it switches off newer
 * Nodes' module-syntax detection), so this runs the same on 18.17 and 22.
 *
 *   A. cycles: an import-back through a package (`exports` with conditions and a subpath
 *      pattern; a plain `exports` string; the project's own package name), a `file:` URL
 *      and an absolute path is a named `config-load-error` naming the file that closes the
 *      cycle — found by reading, so no stray rejection follows. Until #279 each was reported
 *      as loaded, then Node rejected a promise nobody held. And what is NOT a cycle: an
 *      acyclic package, and a package whose `import` build is acyclic while another build
 *      imports the config back (the reading follows the `import` condition, as Node does).
 *   B. an import that can never finish — a dependency exporting a function named `then`
 *      that never settles, or the config's own top-level `await` on a promise nothing
 *      settles — is a named `config-load-error` and the command carries on; it used to end
 *      with exit 13 and no line of dna's own. A `then` that settles with something else is
 *      named too. A slow top-level `await` (a timer) is waited for and loads: there is no
 *      time limit. Nothing is left on the process afterwards.
 *   C. a config whose first module-only construct is a top-level `await` or `import.meta`
 *      is retried in memory and loads; it used to be a `config-load-error` with V8's
 *      message for that construct.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const DNA_BIN = path.join(PKG, 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nconfig-import-unfollowed (issue #279) — unfollowed cycles, the never-settling then, top-level await / import.meta first')

const JS_CONFIG = ['tailwind', 'config', 'js'].join('.')
const THEME = "export default { theme: { spacing: { gutter: '13px' } } }\n"
const scratch = []
function project(name, files) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-unfollowed-${name}-`)))
  scratch.push(tmp)
  const all = {
    'package.json': JSON.stringify({ name: 'site', type: 'commonjs' }),
    'ds-lint.config.json': JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/app.css', 'tailwind.config.*'] }),
    [path.join('styles', 'app.css')]: ':root { --ink: #111111; }\n.a { color: var(--ink); margin: 13px; }\n',
    ...files,
  }
  for (const [rel, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true })
    fs.writeFileSync(path.join(tmp, rel), typeof text === 'function' ? text(tmp) : text)
  }
  return tmp
}
/** The theme config loaded the way the one-shot CLI loads it, in a child with a deadline:
 *  `{ loaded, detail, spacing, strays, beforeExit, ms }`, or `{ dead }`. */
function load(tmp) {
  const driver = `
    const strays = []
    process.on('unhandledRejection', (r) => strays.push(String(r?.message ?? r).split('\\n')[0]))
    const { loadTokenConfig } = await import(${JSON.stringify(pathToFileURL(path.join(PKG, 'core', 'model.mjs')).href)})
    const t = Date.now()
    const r = await loadTokenConfig([${JSON.stringify(path.join(tmp, JS_CONFIG))}], ${JSON.stringify(tmp)})
    const ms = Date.now() - t
    const beforeExit = process.listenerCount('beforeExit')
    await new Promise((res) => setTimeout(res, 150)) // a stray rejection, if any, surfaces here
    console.log(JSON.stringify({ loaded: r.loaded, detail: r.detail ?? null, spacing: r.theme?.spacing ?? null, strays, beforeExit, ms }))
  `
  const r = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', driver], { cwd: tmp, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' })
  try { return JSON.parse(r.stdout.trim().split('\n').pop()) } catch { return { dead: true, status: r.status, signal: r.signal, err: r.stderr.slice(0, 300) } }
}
const dna = (tmp, args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' })
  return { out: r.stdout, err: r.stderr, code: r.status, signal: r.signal }
}
const show = (x) => JSON.stringify(x).slice(0, 300)
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const cycleBy = (file) => new RegExp(`^${escape(JS_CONFIG)} is imported back by ${file.split('/').map(escape).join('[\\\\/]')} \\(an import cycle\\)`)

// ── A. cycles ─────────────────────────────────────────────────────────────────────
const IMPORT_BACK = `import '../../${JS_CONFIG}'\nexport const x = 1\n`
const cycles = {
  'package (exports string)': {
    files: {
      [path.join('node_modules', 'helper', 'package.json')]: JSON.stringify({ name: 'helper', type: 'module', exports: './index.js' }),
      [path.join('node_modules', 'helper', 'index.js')]: IMPORT_BACK,
      [JS_CONFIG]: `import { x } from 'helper'\n${THEME}`,
    },
    by: 'node_modules/helper/index.js',
  },
  'package (conditions, subpath pattern, a re-export)': {
    files: {
      [path.join('node_modules', '@acme', 'tokens', 'package.json')]: JSON.stringify({ name: '@acme/tokens', exports: { '.': { types: './index.d.ts', require: './cjs/index.cjs', import: './esm/index.mjs' }, './parts/*': { import: './esm/parts/*.mjs' } } }),
      [path.join('node_modules', '@acme', 'tokens', 'cjs', 'index.cjs')]: 'module.exports = {}\n',
      [path.join('node_modules', '@acme', 'tokens', 'esm', 'index.mjs')]: 'export const y = 2\n',
      [path.join('node_modules', '@acme', 'tokens', 'esm', 'parts', 'space.mjs')]: "export { x } from './inner.mjs'\n",
      [path.join('node_modules', '@acme', 'tokens', 'esm', 'parts', 'inner.mjs')]: `import '../../../../../${JS_CONFIG}'\nexport const x = 1\n`,
      [JS_CONFIG]: `import { y } from '@acme/tokens'\nimport { x } from '@acme/tokens/parts/space'\n${THEME}`,
    },
    by: 'node_modules/@acme/tokens/esm/parts/inner.mjs',
  },
  'the project\'s own package name': {
    files: {
      'package.json': JSON.stringify({ name: 'site', type: 'commonjs', exports: { './tokens': './lib/tokens.mjs' } }),
      [path.join('lib', 'tokens.mjs')]: `import '../${JS_CONFIG}'\nexport const x = 1\n`,
      [JS_CONFIG]: `import { x } from 'site/tokens'\n${THEME}`,
    },
    by: 'lib/tokens.mjs',
  },
  'a file: URL': {
    files: {
      [path.join('lib', 'helper.mjs')]: `import '../${JS_CONFIG}'\nexport const x = 1\n`,
      [JS_CONFIG]: (tmp) => `import { x } from ${JSON.stringify(pathToFileURL(path.join(tmp, 'lib', 'helper.mjs')).href)}\n${THEME}`,
    },
    by: 'lib/helper.mjs',
  },
  'an absolute path': {
    files: {
      [path.join('lib', 'helper.mjs')]: `import '../${JS_CONFIG}'\nexport const x = 1\n`,
      [JS_CONFIG]: (tmp) => `import { x } from ${JSON.stringify(pathToFileURL(path.join(tmp, 'lib', 'helper.mjs')).pathname)}\n${THEME}`,
    },
    by: 'lib/helper.mjs',
    skip: process.platform === 'win32' ? 'a /-rooted specifier names the drive root on win32' : null,
  },
}
for (const [kind, c] of Object.entries(cycles)) {
  if (c.skip) { console.log(`  • NOT EXERCISED: [cycle: ${kind}] (${c.skip})`); continue }
  const tmp = project(kind.replace(/\W+/g, '-'), c.files)
  const got = load(tmp)
  expect(got.loaded === false && cycleBy(c.by).test(got.detail ?? ''), `[cycle: ${kind}] a named config-load-error naming ${c.by}`, () => show(got))
  expect(got.strays?.length === 0, `[cycle: ${kind}] ...found by reading: no stray rejection follows`, () => show(got.strays))
  const check = dna(tmp, ['check', '--audit', '--only=lint'])
  const line = check.out.split('\n').find((l) => l.includes('config-load-error')) ?? ''
  expect(/⚠ config-load-error: tailwind\.config\.js — tailwind\.config\.js is imported back by/.test(line) && !line.includes(tmp) && !/^\s+at /m.test(check.err), `[cycle: ${kind}] dna check names it, with no absolute path and no stack trace`, () => line || check.err.slice(0, 300))
}
{
  const acyclic = project('acyclic-package', {
    [path.join('node_modules', 'helper', 'package.json')]: JSON.stringify({ name: 'helper', type: 'module', exports: './index.js' }),
    [path.join('node_modules', 'helper', 'index.js')]: 'export const x = 1\n',
    [JS_CONFIG]: `import { x } from 'helper'\n${THEME}`,
  })
  const got = load(acyclic)
  expect(got.loaded === true && got.spacing?.gutter === '13px', '[not a cycle] a config importing an acyclic package loads, its theme read', () => show(got))
  expect(got.beforeExit === 0, `[not a cycle] ...and the load leaves no listener on the process (beforeExit listeners: ${got.beforeExit})`)
  const other = project('other-build', {
    [path.join('node_modules', 'dual', 'package.json')]: JSON.stringify({ name: 'dual', exports: { browser: './browser.mjs', import: './esm.mjs', default: './fallback.mjs' } }),
    [path.join('node_modules', 'dual', 'esm.mjs')]: 'export const x = 1\n',
    [path.join('node_modules', 'dual', 'browser.mjs')]: IMPORT_BACK,
    [path.join('node_modules', 'dual', 'fallback.mjs')]: IMPORT_BACK,
    [JS_CONFIG]: `import { x } from 'dual'\n${THEME}`,
  })
  const dual = load(other)
  expect(dual.loaded === true && dual.spacing?.gutter === '13px', '[not a cycle] a package whose `import` build is acyclic loads, though its `browser` and `default` builds import the config back', () => show(dual))
  // The documented bound (review F4): a package is followed one step from the project's own
  // files. Its relative imports are read; its imports of FURTHER packages are not — reading
  // them would read whole dependency trees on every load. So a cycle that only closes two
  // packages deep is not found by reading, and is reported as loaded (README: "A package is
  // followed one step from the project's own files"). This pins that bound in both
  // directions: one step deep is found (the cycles above), two steps is not read.
  const twoDeep = project('two-packages-deep', {
    [path.join('node_modules', 'outer', 'package.json')]: JSON.stringify({ name: 'outer', type: 'module', exports: './index.js' }),
    [path.join('node_modules', 'outer', 'index.js')]: "export { x } from 'inner'\n",
    [path.join('node_modules', 'inner', 'package.json')]: JSON.stringify({ name: 'inner', type: 'module', exports: './index.js' }),
    [path.join('node_modules', 'inner', 'index.js')]: IMPORT_BACK,
    [JS_CONFIG]: `import { x } from 'outer'\n${THEME}`,
  })
  const deep = load(twoDeep)
  expect(deep.loaded === true && !/import cycle/.test(deep.detail ?? ''), '[bound] a package\'s own import of a further package is not read: a cycle closing two packages deep is not found by reading (documented)', () => show(deep))
  const builtin = project('builtin-name', {
    [path.join('node_modules', 'fs', 'package.json')]: JSON.stringify({ name: 'fs', exports: './index.mjs' }),
    [path.join('node_modules', 'fs', 'index.mjs')]: IMPORT_BACK,
    [JS_CONFIG]: `import fs from 'fs'\n${THEME}`,
  })
  const b = load(builtin)
  expect(b.loaded === true && b.spacing?.gutter === '13px', '[not a cycle] a built-in\'s bare name (`fs`) is the built-in, as Node resolves it — a node_modules/fs that imports the config back is not read', () => show(b))
}

// ── B. an import that can never finish ─────────────────────────────────────────────
{
  const hang = project('then-hang', { 'helper.mjs': 'export function then() {}\nexport const x = 1\n', [JS_CONFIG]: `import { x } from './helper.mjs'\n${THEME}` })
  const got = load(hang)
  expect(got.loaded === false && /^loading tailwind\.config\.js never finished: its import of "\.\/helper\.mjs" was still waiting when nothing was left running that could finish it\. The known cause is a module whose namespace has a function named `then`/.test(got.detail ?? ''), '[then] a dependency whose `then` never settles: a named config-load-error, not a hang', () => show(got))
  expect(got.beforeExit === 0, `[then] ...and nothing is left listening on the process (beforeExit listeners: ${got.beforeExit})`)
  const r = dna(hang, ['check', '--audit', '--only=lint'])
  expect(r.code !== 13 && r.signal == null && /⚠ config-load-error: tailwind\.config\.js — loading tailwind\.config\.js never finished/.test(r.out) && /ds-lint/.test(r.out), `[then] dna check carries on and names it (exit ${r.code}; it was 13 with no output)`, () => `${r.out.slice(0, 300)}${r.err.slice(0, 200)}`)
  const resolved = dna(hang, ['resolve', '13px'])
  expect(resolved.code === 0 && /config-load-error/.test(resolved.out), `[then] dna resolve answers, naming it (exit ${resolved.code})`, () => resolved.out.slice(0, 300))

  const settles = project('then-settles', { 'helper.mjs': 'export function then(resolve) { resolve({ x: 2 }) }\nexport const x = 1\n', [JS_CONFIG]: `import { x } from './helper.mjs'\n${THEME}` })
  const s = load(settles)
  // Node 18 refuses the substituted value itself (`Provided module is not an instance of
  // Module`); later Nodes hand it over, and dna names it.
  expect(s.loaded === false && /whose namespace has a function named `then`: Node called it instead of handing the namespace over, and it settled with something that is not a module|Provided module is not an instance of Module/.test(s.detail ?? ''), '[then] a `then` that settles with something else: a named config-load-error, never that value read as the module', () => show(s))

  const stuck = project('tla-stuck', { [JS_CONFIG]: `await new Promise(() => {})\n${THEME}` })
  const st = load(stuck)
  expect(st.loaded === false && /^loading tailwind\.config\.js never finished: its own top-level code was still waiting/.test(st.detail ?? ''), '[then] the config\'s own top-level `await` on a promise nothing settles: named', () => show(st))

  const slow = project('tla-slow', { [JS_CONFIG]: `await new Promise((r) => setTimeout(r, 1500))\n${THEME}` })
  const sl = load(slow)
  expect(sl.loaded === true && sl.spacing?.gutter === '13px' && sl.ms >= 1400, `[slow] a top-level \`await\` on a 1.5 s timer is waited for and loads — no time limit (${sl.ms} ms)`, () => show(sl))
}

// ── C. top-level await / import.meta first ────────────────────────────────────────
for (const [kind, text] of [
  ['top-level await', `const gutter = await Promise.resolve('13px')\nexport default { theme: { spacing: { gutter } } }\n`],
  ['import.meta', `const here = import.meta.url\nexport default { theme: { spacing: { gutter: here.startsWith('file:') ? '13px' : 'wrong' } } }\n`],
]) {
  const tmp = project(`first-${kind.replace(/\W+/g, '-')}`, { [JS_CONFIG]: text })
  const got = load(tmp)
  expect(got.loaded === true && got.spacing?.gutter === '13px', `[first construct: ${kind}] retried in memory and loaded, its theme read`, () => show(got))
}

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n✗ config-import-unfollowed: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ config-import-unfollowed: all checks passed')
