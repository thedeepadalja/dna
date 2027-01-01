#!/usr/bin/env node
/**
 * Issue #261 (item 3) — a running `dna mcp` server sees an edit to a theme config that
 * Node imports DIRECTLY.
 *
 * Node evaluates an imported file once per process. The one-shot CLI never noticed; a
 * long-lived `dna mcp` kept the config it loaded first — edit `40px` to `64px` and every
 * later call still answered 40. (#260 made the in-memory path, an ESM-syntax `.js` in a
 * CommonJS package, content-keyed; every other kind of config went straight to `import()`
 * and its cache.) In the server a config is now re-imported whenever its BYTES have
 * changed since it last loaded, and only then.
 *
 * Real stdio sessions throughout — the module cache belongs to the process, so an
 * in-process handler call cannot show any of this. Each config counts its own evaluations
 * in the server's `globalThis` and writes the count into the name of the step it declares,
 * so a payload says both WHAT the server read and HOW MANY TIMES it evaluated the file.
 *
 * Covers, for `.mjs`, `"type": "module"` `.js`, `.cjs`, CommonJS `.js`, `.ts` (on a Node
 * that strips types) and the in-memory path:
 *   A. an edit is seen by the next call — by `dna_start_preview`, `dna_check`,
 *      `dna_resolve` and `dna_doctor`;
 *   B. an unchanged file is NOT re-evaluated: 25 more calls, still one evaluation — memory
 *      does not grow with calls;
 *   C. changed and changed back is evaluated again (as on the in-memory path);
 *   D. a load that fails is not kept for good: the package it lacked is installed, the
 *      config is untouched, and the server recovers; while it fails it is retried at most
 *      once per FAILED_RETRY_MS, not once per model build;
 *   E. what stays stale, pinned so it cannot change unnoticed: a helper the config imports;
 *   F. the one-shot CLI and the library are untouched — same URL, one evaluation, and the
 *      reload code is never reached.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startSession, sleep } from './fixtures/mcp-stdio-session.mjs'
import { FAILED_RETRY_MS } from '../core/config-import.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const DNA_BIN = path.join(PKG, 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nmcp-config-reload (issue #261) — a running dna mcp re-reads a theme config when its bytes change, and only then')

const CFG = (ext) => ['tailwind', 'config', ext].join('.')
// `e<n>`: the n-th evaluation of this file in this process.
const COUNT = `const n = (globalThis.__dnaConfigEvaluations = (globalThis.__dnaConfigEvaluations || 0) + 1)\n`
const esm = (px) => `${COUNT}export default { theme: { fontSize: { ['e' + n]: '${px}px' }, spacing: { gutter: '${px}px' } } }\n`
const cjs = (px) => `${COUNT}module.exports = { theme: { fontSize: { ['e' + n]: '${px}px' }, spacing: { gutter: '${px}px' } } }\n`
const ts = (px) => `${COUNT}const size: string = '${px}px'\nexport default { theme: { fontSize: { ['e' + n]: size }, spacing: { gutter: size } } }\n`

const KINDS = [
  { kind: '.mjs', file: CFG('mjs'), source: esm },
  { kind: '"type": "module" .js', file: CFG('js'), source: esm, type: 'module' },
  { kind: '.cjs', file: CFG('cjs'), source: cjs },
  { kind: 'CommonJS .js', file: CFG('js'), source: cjs, type: 'commonjs' },
  ...(process.features?.typescript ? [{ kind: '.ts (types stripped)', file: CFG('ts'), source: ts, type: 'module' }] : []),
  { kind: 'in-memory path (ESM .js, "type": "commonjs")', file: CFG('js'), source: esm, type: 'commonjs' },
]
if (!process.features?.typescript) console.log(`  • [.ts] NOT EXERCISED on ${process.version}: this Node does not import TypeScript`)

function mktmp(name, { file, text, type }) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-mcpreload-${name}-`)))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  // 40px is used; whether that is a token depends on what the server read from the config
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), ':root { --ink: #111111; }\n.a { color: var(--ink); font-size: 40px; }\n')
  if (type) fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ type }))
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['styles'], tokenSources: ['styles/app.css', 'tailwind.config.*'] }))
  fs.writeFileSync(path.join(tmp, file), text)
  return tmp
}
/** `[name, px]` of every type step the server's draft holds. */
const steps = async (session, cwd) => {
  const r = await session.call('dna_start_preview', { cwd, force: true })
  return r.payload?.typeScale ? r.payload.typeScale.map((t) => `${t.name}=${t.px}`).join(',') : JSON.stringify(r)
}

for (const k of KINDS) {
  const tmp = mktmp('kind', { file: k.file, text: k.source(40), type: k.type })
  const session = await startSession(tmp)
  try {
    // ── A. an edit is seen ──
    expect((await steps(session, tmp)) === 'e1=40', `[${k.kind}] first call: the config is read (40px), one evaluation`)
    // (no identity.yaml is written: with only the ds-lint config, the token model is what
    // the theme declares, so every tool's answer shows which theme the server holds)
    const check40 = await session.call('dna_check', { cwd: tmp, audit: true, only: ['lint'] })
    expect(check40.payload?.status === 'pass', `[${k.kind}] dna_check: font-size 40px is the theme's step (got ${check40.payload?.status ?? JSON.stringify(check40)})`)

    fs.writeFileSync(path.join(tmp, k.file), k.source(64))
    expect((await steps(session, tmp)) === 'e2=64', `[${k.kind}] after editing 40px → 64px the next call reads 64px (got ${await steps(session, tmp)})`)
    const check64 = await session.call('dna_check', { cwd: tmp, audit: true, only: ['lint'] })
    expect(check64.payload?.status === 'fail' && check64.payload.findings.some((f) => f.rule === 'arbitrary-values' && /40px/.test(f.value)), `[${k.kind}] dna_check: 40px is no longer a step of the theme it now reads (got ${check64.payload?.status ?? JSON.stringify(check64)})`)
    const resolve = await session.call('dna_resolve', { cwd: tmp, value: '64px' })
    expect(resolve.payload?.status === 'resolved' && resolve.payload.matches.some((m) => m.axis === 'spacing'), `[${k.kind}] dna_resolve sees the edited spacing step (got ${JSON.stringify(resolve.payload ?? resolve)})`)
    const stale = await session.call('dna_resolve', { cwd: tmp, value: '40px' })
    expect(!stale.payload?.matches.some((m) => m.axis === 'spacing'), `[${k.kind}] ...and no longer the old one`)

    // ── B. unchanged → not re-evaluated ──
    for (let i = 0; i < 25; i++) await session.call(i % 2 ? 'dna_resolve' : 'dna_check', i % 2 ? { cwd: tmp, value: '64px' } : { cwd: tmp, audit: true })
    expect((await steps(session, tmp)) === 'e2=64', `[${k.kind}] 25 more calls on the unchanged file: still the 2nd evaluation — nothing is imported again (got ${await steps(session, tmp)})`)
    // rewritten with the same bytes (a new mtime): still not re-evaluated
    fs.writeFileSync(path.join(tmp, k.file), k.source(64))
    expect((await steps(session, tmp)) === 'e2=64', `[${k.kind}] rewriting the same bytes does not re-evaluate it either`)

    // ── C. changed and changed back ──
    fs.writeFileSync(path.join(tmp, k.file), k.source(40))
    expect((await steps(session, tmp)) === 'e3=40', `[${k.kind}] changed back to 40px: evaluated again, 40px (got ${await steps(session, tmp)})`)

    // a broken edit is a named error, and the fix is seen
    // (an ES module's message quotes the URL it was imported under: the reload marker
    // on that URL is dna's, and must not reach the reader)
    fs.writeFileSync(path.join(tmp, k.file), k.source === cjs ? `throw new Error('broken on purpose')\n` : `export default {}\nthrow new Error('broken on purpose in ' + import.meta.url)\n`)
    const broken = await session.call('dna_doctor', { cwd: tmp })
    const tc = broken.payload?.checks.find((c) => c.id === 'theme-config')
    expect(tc?.themeConfig?.reason === 'config-load-error' && /broken on purpose/.test(tc.themeConfig.detail) && !/\?dna=/.test(JSON.stringify(tc)), `[${k.kind}] an edit that breaks the config is a config-load-error naming the file, with no reload marker in the text (got ${JSON.stringify(tc?.themeConfig ?? broken)})`)
    fs.writeFileSync(path.join(tmp, k.file), k.source(72))
    expect(/^e\d+=72$/.test(await steps(session, tmp)), `[${k.kind}] ...and fixing it is seen at once (got ${await steps(session, tmp)})`)
    expect(session.exited() === null, `[${k.kind}] the server is still running`)
  } finally { await session.close() }
}

// ── D. a failed load is not kept for good ────────────────────────────────────────
for (const k of [
  { kind: '.mjs', file: CFG('mjs'), text: `import size from 'late-package'\n${COUNT}export default { theme: { fontSize: { ['e' + n]: size } } }\n` },
  { kind: '.cjs', file: CFG('cjs'), text: `const size = require('late-package')\n${COUNT}module.exports = { theme: { fontSize: { ['e' + n]: size } } }\n` },
  // the in-memory path keeps a failure for the life of a ONE-SHOT process (#261: one verdict
  // per content per process); the server must still get past it
  { kind: 'in-memory path', file: CFG('js'), type: 'commonjs', text: `import size from 'late-package'\n${COUNT}export default { theme: { fontSize: { ['e' + n]: size } } }\n` },
]) {
  const tmp = mktmp('late', { file: k.file, text: k.text, type: k.type })
  const session = await startSession(tmp)
  try {
    const first = await session.call('dna_doctor', { cwd: tmp })
    const failed = first.payload?.checks.find((c) => c.id === 'theme-config')?.themeConfig
    expect(failed?.reason === 'config-load-error' && /late-package/.test(failed.detail), `[late ${k.kind}] the package is not installed: config-load-error (got ${JSON.stringify(failed ?? first)})`)
    // "install" it — the config file is not touched
    fs.mkdirSync(path.join(tmp, 'node_modules', 'late-package'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'node_modules', 'late-package', 'package.json'), JSON.stringify({ name: 'late-package', main: 'index.js' }))
    fs.writeFileSync(path.join(tmp, 'node_modules', 'late-package', 'index.js'), `module.exports = '48px'\n`)
    await sleep(FAILED_RETRY_MS + 200)
    expect((await steps(session, tmp)) === 'e1=48', `[late ${k.kind}] once it is installed the untouched config loads — a failure is not cached for the life of the server (got ${await steps(session, tmp)})`)
  } finally { await session.close() }
}
{
  // while it keeps failing: one attempt per interval, however many times the model is built
  const tmp = mktmp('failing', { file: CFG('mjs'), text: `globalThis.__dnaAttempts = (globalThis.__dnaAttempts || 0) + 1\nthrow new Error('attempt ' + globalThis.__dnaAttempts)\n` })
  const session = await startSession(tmp)
  try {
    const detail = async () => (await session.call('dna_doctor', { cwd: tmp })).payload?.checks.find((c) => c.id === 'theme-config')?.themeConfig?.detail
    const t0 = Date.now()
    const seen = []
    for (let i = 0; i < 12; i++) seen.push(await detail())
    const elapsed = Date.now() - t0
    const attempts = new Set(seen).size
    expect(seen.every((d) => /^attempt \d+$/.test(d)) && attempts <= Math.floor(elapsed / FAILED_RETRY_MS) + 1, `[failing] 12 calls in ${elapsed}ms made ${attempts} import attempt(s), at most one per ${FAILED_RETRY_MS}ms (got ${[...new Set(seen)].join(', ')})`)
    await sleep(FAILED_RETRY_MS + 200)
    expect(Number((await detail()).split(' ')[1]) === attempts + 1, '[failing] ...and it IS tried again once the interval has passed')
  } finally { await session.close() }
}

// ── E. what stays stale: a helper the config imports ─────────────────────────────
{
  const tmp = mktmp('helper', { file: CFG('mjs'), text: `import { size } from './sizes.mjs'\n${COUNT}export default { theme: { fontSize: { ['e' + n]: size } } }\n` })
  fs.writeFileSync(path.join(tmp, 'sizes.mjs'), `export const size = '40px'\n`)
  const session = await startSession(tmp)
  try {
    expect((await steps(session, tmp)) === 'e1=40', '[helper] the config reads its size from a helper module')
    fs.writeFileSync(path.join(tmp, 'sizes.mjs'), `export const size = '64px'\n`)
    expect((await steps(session, tmp)) === 'e1=40', '[helper] editing only the HELPER is not seen: the config\'s own bytes are unchanged (documented)')
    fs.appendFileSync(path.join(tmp, CFG('mjs')), '// touched\n')
    expect((await steps(session, tmp)) === 'e2=40', '[helper] ...and re-evaluating the config still gets the helper Node loaded first (documented: imports stay as first loaded until the server restarts)')
  } finally { await session.close() }
}

// ── F. the one-shot CLI and the library are untouched ────────────────────────────
{
  // The config records the URL it was imported under. The CLI must import the plain file
  // URL, once — the reload marker would mean the reload path ran.
  const text = `${COUNT}export default { theme: { fontSize: { [(import.meta.url.includes('?') ? 'marked' : 'plain') + n]: '40px' } } }\n`
  const tmp = mktmp('cli', { file: CFG('mjs'), text })
  const start = spawnSync(process.execPath, [DNA_BIN, 'start'], { cwd: tmp, encoding: 'utf8' })
  const identity = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(start.status === 0 && /^ {4}plain1: /m.test(identity) && !/marked/.test(identity), `[cli] \`dna start\` imports the plain file URL, once (type entry: ${identity.split('\n').find((l) => /plain|marked/.test(l))?.trim()})`)
  const lib = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { buildModel, loadConfig } from ${JSON.stringify(path.join(PKG, 'core/index.mjs'))}
    const cfg = { ...loadConfig(process.cwd()), identity: null }
    const a = await buildModel(cfg, process.cwd())
    const b = await buildModel(cfg, process.cwd())
    console.log(JSON.stringify([[...a.fontTokens.keys()], [...b.fontTokens.keys()], process.listenerCount('unhandledRejection'), process.listenerCount('uncaughtException')]))
  `], { cwd: tmp, encoding: 'utf8' })
  expect(lib.stdout.trim() === '[["plain1"],["plain1"],0,0]', `[cli] the library builds the model twice with one plain import, and installs no process handler (got ${lib.stdout.trim() || lib.stderr})`)
  const session = await startSession(tmp)
  try {
    expect((await steps(session, tmp)) === 'marked1=40', `[cli] the server, and only the server, imports it under a reload URL (got ${await steps(session, tmp)})`)
  } finally { await session.close() }
}

if (failures) { console.log(`\n✗ mcp-config-reload: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ mcp-config-reload: all checks passed')
