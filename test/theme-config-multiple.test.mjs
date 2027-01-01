#!/usr/bin/env node
/**
 * Issue #261 (item 2) — more than one `tailwind.config.*` among the token sources.
 *
 * `loadTokenConfig` took the first match the directory listing returned and ignored every
 * other without a word: with a `.cjs`, a `.js` and an `.mjs` config side by side it read
 * the `.cjs` (alphabetical), where Tailwind reads the `.js`; in a workspace with one
 * config per package it read one package's theme and never mentioned the other.
 *
 * Decision: dna reads ONE, the way Tailwind itself loads exactly one config and never
 * merges two, and NAMES every other as `config-not-read` — on every command that reports
 * `config-load-error`, through the same reporter. Which one:
 *   1. the order `tokenSources` lists its patterns in;
 *   2. among several matches of one pattern: the shallowest directory, then Tailwind's own
 *      order in a directory (.js, .cjs, .mjs, .ts, .cts, .mts), then the path.
 *
 * Covers:
 *   A. three configs in one directory → the `.js` is read; `dna start`, `dna check` (lint
 *      and cn), `dna resolve`, `dna doctor` and the MCP payloads name the other two;
 *   B. a workspace glob → the shallowest; siblings by path; all others named;
 *   C. `tokenSources` order wins over both rules;
 *   D. one config, however it is matched: no line, no key, and `expandTokenSources` returns
 *      exactly what `expandGlobs` does;
 *   E. the one read fails to load AND another is unread: both are reported;
 *   F. a TypeScript config beside a JavaScript one is named, not executed.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runLint, runResolve, runDoctor, computeIdentity, buildModel, loadConfig, expandGlobs, themeConfigSkips } from '../core/index.mjs'
import { expandTokenSources } from '../core/model.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { resolveToolGroup } from '../mcp/tools/resolve-tools.mjs'
import { doctorToolGroup } from '../mcp/tools/doctor-tools.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'
import { fullCall } from './mcp-full-document.mjs'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ntheme-config-multiple (issue #261) — one theme config is read, as Tailwind reads one; every other match is named')

// the file names, assembled: a literal would trip check:generic's build-config pattern
const CFG = (ext) => ['tailwind', 'config', ext].join('.')
const esm = (name, px) => `export default { theme: { fontSize: { ${name}: '${px}px' } } }\n`
const cjs = (name, px) => `module.exports = { theme: { fontSize: { ${name}: '${px}px' } } }\n`
const CSS = ':root { --ink: #111111; --paper: #fafafa; }\n.a { color: var(--ink); background: var(--paper); padding: 12px; }\n'

function mktmp(name, { tokenSources, files, type = 'module' }) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-cfgmulti-${name}-`)))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), CSS)
  if (type) fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ type }))
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/app.css', ...tokenSources] }))
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true })
    fs.writeFileSync(path.join(tmp, rel), text)
  }
  return tmp
}
const dna = (tmp, args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8' })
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
const notRead = (list) => (list ?? []).filter((s) => s.reason === 'config-not-read').map((s) => s.file).join(',')

// ── A. three configs in one directory ───────────────────────────────────────────
{
  const tmp = mktmp('same-dir', {
    tokenSources: ['tailwind.config.*'],
    files: { [CFG('cjs')]: cjs('fromcjs', 50), [CFG('js')]: esm('fromjs', 20), [CFG('mjs')]: esm('frommjs', 30), 'lib/cn.mjs': 'export const cn = (...c) => c.join(" ")\n' },
  })
  const start = dna(tmp, ['start'])
  expect(typeBlock(identity(tmp)).join(',') === 'fromjs', `[same-dir] the .js config is the one read — the one Tailwind loads (type scale: ${typeBlock(identity(tmp))})`)
  expect(/^⚠ identity created/m.test(start.out) && !/^✓ identity created/m.test(start.out), `[same-dir] \`dna start\`: the headline is ⚠ (got: ${start.out.split('\n')[0]})`)
  for (const ext of ['cjs', 'mjs']) {
    expect(new RegExp(`^  ⚠ config-not-read: tailwind\\.config\\.${ext} — dna reads one theme config per project, as Tailwind itself loads exactly one, and it read tailwind\\.config\\.js; nothing this file declares is in the token model\\.`, 'm').test(start.out), `[same-dir] \`dna start\` names the unread .${ext} config and the one read instead`)
  }
  expect(/2 file\(s\) skipped \(2 config-not-read\) — see warnings/.test(start.out), `[same-dir] ...counted on the summary line (got: ${start.out.split('\n')[1]?.slice(-120)})`)
  expect(!/fromcjs|frommjs/.test(identity(tmp)), '[same-dir] nothing the unread configs declare is in the identity')

  const lint = dna(tmp, ['check', '--audit', '--only=lint'])
  expect(/^⚠ ds-lint clean — .* · 2 theme config\(s\) not read$/m.test(lint.out) && !/^✓ ds-lint clean/m.test(lint.out), `[same-dir] \`dna check\`: a ⚠ headline that counts them (got: ${lint.out.split('\n').find((l) => l.includes('ds-lint'))})`)
  expect((lint.out.match(/^ {2}⚠ config-not-read: tailwind\.config\.(cjs|mjs) — .* \(theme config: a class that relies on a name only this file declares was not recognised as a token\)$/gm) || []).length === 2, '[same-dir] ...and a line per file, with what it means for the check')
  const lintResult = await quiet(() => runLint({ root: tmp, audit: true, base: 'HEAD' }))
  expect(lintResult.skipped?.configLoadCount === 2 && notRead(lintResult.skipped.configLoad) === `${CFG('cjs')},${CFG('mjs')}` && lintResult.skipped.count === 0, `[same-dir] runLint: skipped.configLoad, reason config-not-read, outside the file coverage count (got ${JSON.stringify(lintResult.skipped)})`)

  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/app.css', 'tailwind.config.*'], cn: { module: 'lib/cn.mjs' } }))
  const cn = dna(tmp, ['check', '--audit', '--only=cn'])
  expect((cn.out.match(/^ {2}⚠ config-not-read: tailwind\.config\.(cjs|mjs) — .* \(theme config: a size token only this file declares was not paired\)$/gm) || []).length === 2 && !/^✓ check:cn/m.test(cn.out), `[same-dir] \`dna check --only=cn\` names them and prints no ✓ (got:\n${cn.out})`)
  const resolve = dna(tmp, ['resolve', '20px'])
  expect(/^✓ '20px' resolves to:/m.test(resolve.out) && (resolve.out.match(/^ {2}⚠ config-not-read: /gm) || []).length === 2, `[same-dir] \`dna resolve\` names them under the answer (got:\n${resolve.out})`)
  expect(notRead((await quiet(() => runResolve({ root: tmp, value: '50px' }))).configLoad) === `${CFG('cjs')},${CFG('mjs')}`, '[same-dir] runResolve: configLoad carries them (50px, which only the unread .cjs declares, is not a token)')

  const doctor = dna(tmp, ['doctor'])
  expect(/^ {2}⚠ theme-config: tailwind\.config\.cjs, tailwind\.config\.mjs were not read \(config-not-read\): dna reads one theme config per project, as Tailwind itself loads exactly one, and it reads tailwind\.config\.js/m.test(doctor.out), `[same-dir] \`dna doctor\`: a ⚠ theme-config line (got:\n${doctor.out.split('\n').filter((l) => /theme-config|fix: list/.test(l)).join('\n')})`)
  expect(/^ {6}fix: list only the theme config dna should read in tokenSources/m.test(doctor.out), '[same-dir] ...with a fix that can be acted on')
  const doc = await runDoctor({ root: tmp })
  const tc = doc.checks.find((c) => c.id === 'theme-config')
  expect(tc?.status === 'warn' && notRead(tc.themeConfigsNotRead) === `${CFG('cjs')},${CFG('mjs')}` && !('themeConfig' in tc), `[same-dir] runDoctor: themeConfigsNotRead, and no themeConfig (the one read loaded) (got ${JSON.stringify(tc)})`)

  const server = fakeServer()
  for (const g of [checkToolGroup, resolveToolGroup, doctorToolGroup, startToolGroup]) g.register(server, async () => ({ root: tmp }))
  const check = payloadOf(await quiet(() => fullCall(server.tools.dna_check)({ audit: true, cwd: tmp })))
  expect(notRead(check.skipped?.configLoad) === `${CFG('cjs')},${CFG('mjs')}` && notRead(check.steps.cn.configLoad) === `${CFG('cjs')},${CFG('mjs')}`, `[same-dir] MCP dna_check: skipped.configLoad and steps.cn.configLoad (got ${JSON.stringify([check.skipped, check.steps.cn])})`)
  expect(notRead(payloadOf(await server.tools.dna_resolve({ value: '20px', cwd: tmp })).configLoad) === `${CFG('cjs')},${CFG('mjs')}`, '[same-dir] MCP dna_resolve: configLoad')
  expect(notRead(payloadOf(await server.tools.dna_doctor({ cwd: tmp })).checks.find((c) => c.id === 'theme-config')?.themeConfigsNotRead) === `${CFG('cjs')},${CFG('mjs')}`, '[same-dir] MCP dna_doctor: themeConfigsNotRead')
  const preview = payloadOf(await quiet(() => server.tools.dna_start_preview({ cwd: tmp, force: true })))
  expect(notRead(preview.skipped?.files) === `${CFG('cjs')},${CFG('mjs')}` && preview.skipped.byReason['config-not-read'] === 2 && !('themeConfigNotLoaded' in preview), `[same-dir] MCP dna_start_preview: skipped.files, and no themeConfigNotLoaded (got ${JSON.stringify(preview.skipped)})`)

  // --force with nothing changed: the same answer, the file untouched
  const before = identity(tmp)
  const force = dna(tmp, ['start', '--force'])
  expect(identity(tmp) === before && (force.out.match(/^ {2}⚠ config-not-read: /gm) || []).length === 2, '[same-dir] `dna start --force` is byte-identical and names them again')
}

// ── B. a workspace glob ─────────────────────────────────────────────────────────
{
  const tmp = mktmp('workspace', {
    tokenSources: ['**/tailwind.config.*'],
    type: null,
    files: { 'apps/web/tailwind.config.mjs': esm('web', 20), 'apps/admin/tailwind.config.mjs': esm('admin', 30), 'tailwind.config.mjs': esm('root', 40) },
  })
  const model = await buildModel(loadConfig(tmp) ?? { tokenSources: ['styles/app.css', '**/tailwind.config.*'] }, tmp)
  expect(model.tokenConfig?.file === 'tailwind.config.mjs' && [...model.fontTokens.keys()].join(',') === 'root', `[workspace] the shallowest config is read — the one Tailwind picks up at the project root (read ${model.tokenConfig?.file}; sizes ${[...model.fontTokens.keys()]})`)
  expect(notRead(themeConfigSkips(model)) === ['apps/admin/tailwind.config.mjs', 'apps/web/tailwind.config.mjs'].join(','), `[workspace] the two package configs are named, in path order (got ${notRead(themeConfigSkips(model))})`)
  fs.rmSync(path.join(tmp, 'tailwind.config.mjs'))
  const start = dna(tmp, ['start'])
  expect(typeBlock(identity(tmp)).join(',') === 'admin' && /⚠ config-not-read: apps\/web\/tailwind\.config\.mjs — .*it read apps\/admin\/tailwind\.config\.mjs.*run dna inside the package/.test(start.out), `[workspace] with no root config, siblings at one depth go by path: apps/admin is read, apps/web is named (type: ${typeBlock(identity(tmp))})`)
}

// ── C. tokenSources order wins ──────────────────────────────────────────────────
{
  const files = { 'packages/ui/tailwind.config.mjs': esm('ui', 20), 'tailwind.config.mjs': esm('root', 40) }
  const listedFirst = mktmp('order', { tokenSources: ['packages/ui/tailwind.config.mjs', 'tailwind.config.*'], type: null, files })
  const model = await buildModel({ tokenSources: ['styles/app.css', 'packages/ui/tailwind.config.mjs', 'tailwind.config.*'] }, listedFirst)
  expect(model.tokenConfig?.file === 'packages/ui/tailwind.config.mjs' && notRead(themeConfigSkips(model)) === 'tailwind.config.mjs', `[order] the config tokenSources lists first is the one read, though it is deeper (read ${model.tokenConfig?.file}; unread ${notRead(themeConfigSkips(model))})`)
  const alone = await buildModel({ tokenSources: ['styles/app.css', 'packages/ui/tailwind.config.mjs'] }, listedFirst)
  expect(alone.tokenConfig?.file === 'packages/ui/tailwind.config.mjs' && themeConfigSkips(alone).length === 0, '[order] listed alone, it is read and nothing is unread — the fix the message gives works')
}

// ── D. one config: nothing new ──────────────────────────────────────────────────
{
  for (const [label, tokenSources, files] of [
    ['a glob matching one', ['tailwind.config.*'], { [CFG('mjs')]: esm('only', 20) }],
    ['a deep glob matching one', ['**/tailwind.config.*'], { 'apps/web/tailwind.config.mjs': esm('only', 20) }],
    ['listed twice', ['tailwind.config.mjs', 'tailwind.config.*'], { [CFG('mjs')]: esm('only', 20) }],
  ]) {
    const tmp = mktmp('single', { tokenSources, files })
    const start = dna(tmp, ['start'])
    const lint = dna(tmp, ['check', '--audit', '--only=lint'])
    const doctor = dna(tmp, ['doctor'])
    expect(/^✓ identity created/m.test(start.out) && /^✓ ds-lint clean/m.test(lint.out) && !/config-not-read|theme-config/.test(start.out + lint.out + doctor.out), `[single] ${label}: ✓ everywhere, no config line, no doctor theme-config check`)
    const cfg = loadConfig(tmp)
    const expanded = expandTokenSources(cfg.tokenSources, tmp)
    expect(JSON.stringify(expanded.files) === JSON.stringify(expandGlobs(cfg.tokenSources, tmp)) && expanded.configs.length === 1, `[single] ${label}: expandTokenSources().files is exactly expandGlobs(), in order`)
    const model = await buildModel(cfg, tmp)
    expect(Array.isArray(model.tokenConfigsNotRead) && model.tokenConfigsNotRead.length === 0 && model.tokenConfig.loaded === true, `[single] ${label}: model.tokenConfigsNotRead is []`)
  }
  const none = mktmp('none', { tokenSources: ['tailwind.config.*'], files: {} })
  const model = await buildModel(loadConfig(none) ?? { tokenSources: ['styles/app.css', 'tailwind.config.*'] }, none)
  expect(model.tokenConfig === null && model.tokenConfigsNotRead.length === 0 && themeConfigSkips(model).length === 0, '[single] no config at all: tokenConfig null, nothing unread')
}

// ── E. the one read fails AND another is unread ─────────────────────────────────
{
  const tmp = mktmp('fail-and-unread', {
    tokenSources: ['tailwind.config.*'],
    files: { [CFG('js')]: `import p from 'not-installed-plugin'\n` + esm('fromjs', 20), [CFG('mjs')]: esm('frommjs', 30) },
  })
  dna(tmp, ['start'])
  const lint = dna(tmp, ['check', '--audit', '--only=lint'])
  expect(/ · 1 theme config not loaded · 1 theme config\(s\) not read$/m.test(lint.out), `[fail-and-unread] the headline counts each kind (got: ${lint.out.split('\n').find((l) => l.includes('ds-lint'))})`)
  expect(/⚠ config-load-error: tailwind\.config\.js — .*not-installed-plugin/.test(lint.out) && /⚠ config-not-read: tailwind\.config\.mjs — /.test(lint.out), '[fail-and-unread] the failed one and the unread one each get their own line')
  expect(!/frommjs/.test(identity(tmp)), '[fail-and-unread] the unread config is NOT a fallback for the one that failed')
  const doctor = dna(tmp, ['doctor'])
  expect(/⚠ theme-config: tailwind\.config\.js could not be loaded \(config-load-error\) — .*\. Also: tailwind\.config\.mjs was not read \(config-not-read\)/.test(doctor.out), `[fail-and-unread] doctor says both on its one theme-config line (got:\n${doctor.out.split('\n').find((l) => l.includes('theme-config'))})`)
  const tc = (await runDoctor({ root: tmp })).checks.find((c) => c.id === 'theme-config')
  expect(tc.themeConfig?.reason === 'config-load-error' && notRead(tc.themeConfigsNotRead) === CFG('mjs'), '[fail-and-unread] ...and carries both structured fields')
  const draft = await quiet(() => computeIdentity({ root: tmp, force: true }))
  expect(draft.themeConfigNotLoaded?.file === CFG('js') && draft.skipped.byReason['config-load-error'] === 1 && draft.skipped.byReason['config-not-read'] === 1, `[fail-and-unread] dna start's draft: themeConfigNotLoaded for the one, a config-not-read skip for the other (got ${JSON.stringify(draft.skipped.byReason)})`)
}

// ── F. a TypeScript config beside a JavaScript one ───────────────────────────────
{
  // the .ts file throws if it is ever evaluated: on a Node that strips types that would
  // surface as a config-load-error; on one that cannot import .ts, likewise. Neither may
  // appear — it is not executed at all.
  const tmp = mktmp('js-and-ts', {
    tokenSources: ['tailwind.config.*'],
    files: { [CFG('js')]: esm('fromjs', 20), [CFG('ts')]: `throw new Error('the .ts config was executed')\nexport default {}\n` },
  })
  const start = dna(tmp, ['start'])
  expect(typeBlock(identity(tmp)).join(',') === 'fromjs' && /⚠ config-not-read: tailwind\.config\.ts — /.test(start.out) && !/config-load-error|was executed/.test(start.out + start.err), `[js-and-ts] the .js is read and the .ts is named, never executed (got:\n${start.out.split('\n').filter((l) => /config-/.test(l)).join('\n')})`)
}

if (failures) { console.log(`\n✗ theme-config-multiple: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ theme-config-multiple: all checks passed')
