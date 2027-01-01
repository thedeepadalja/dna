#!/usr/bin/env node
/**
 * Issue #261 (item 1) — every command and MCP tool that builds the token model reports a
 * theme config it did not read.
 *
 * Since #253 `buildModel` hands a failed `tailwind.config.*` load to an `onConfigError`
 * callback, and only two callers passed one: `dna check`'s lint step and `dna start`.
 * `dna check --only=cn`, `dna check --only=render` and `dna resolve` built the same model
 * and said nothing — `--only=cn` printed `✓ … cn preserves all N scale steps` over a type
 * scale half of which had never been read. The outcome now rides on the model
 * (`themeConfigSkips`), and each command prints it as a named `⚠ config-load-error: …`
 * line, returns it as `configLoad`, and turns its own tick into `⚠`.
 *
 * Covers:
 *   A. `dna check --only=cn` — pass, fail and "nothing to check": line, `⚠`, result object;
 *   B. `dna check --only=render` — the line and the result object on whichever outcome this
 *      environment reaches, and the `✓` → `⚠` rule for the pass line (a pure function);
 *   C. `dna resolve` — resolved, not-a-token: the line under the answer; exit code unchanged;
 *   D. MCP — `dna_check` with `only: ['cn']` / `['render']` (`steps.<step>.configLoad`),
 *      `only: ['lint']` (`skipped.configLoad`, as before) and `dna_resolve` (`configLoad`);
 *   E. the same project with a config that LOADS: none of the lines, none of the keys;
 *   F. the wall — every `buildModel(` call in the tooling reads `themeConfigSkips`, or says
 *      on its own line who reports for it.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runCheckCn, runResolve, formatResolve, buildModel, loadConfig, themeConfigSkips, themeConfigLine } from '../core/index.mjs'
import { runRendered, renderSummaryLines } from '../render/rendered.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { resolveToolGroup } from '../mcp/tools/resolve-tools.mjs'
import { fullCall } from './mcp-full-document.mjs'

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const DNA_BIN = path.join(PKG, 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ntheme-config-reporting (issue #261) — an unread theme config is named by every command that builds the token model')

const OK_THEME = `export default { theme: { extend: { fontSize: { body: '16px', display: '40px' }, spacing: { gutter: '12px', wide: '28px' } } } }\n`
const BROKEN = `import plugin from 'not-installed-plugin'\n` + OK_THEME
// two custom properties, so the cn step has colour tokens to pair
const CSS = ':root { --ink: #111111; --paper: #fafafa; }\n.a { color: var(--ink); background: var(--paper); font-size: 16px; padding: 12px; }\n'
// A cn() that merges for real: a later size token replaces an earlier one.
const CN_OK = `const SIZE = /^text-(body|display)$/\nexport function cn(...classes) {\n  const out = []\n  for (const c of classes) {\n    if (SIZE.test(c)) for (let i = out.length - 1; i >= 0; i--) if (SIZE.test(out[i])) out.splice(i, 1)\n    out.push(c)\n  }\n  return out.join(' ')\n}\n`
// A cn() that drops every size token.
const CN_DROPS = `export const cn = (...classes) => classes.filter((c) => !/^text-(body|display)$/.test(c)).join(' ')\n`

function mktmp(name, { config = OK_THEME, cn = CN_OK } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-cfgreport-${name}-`)))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), CSS)
  fs.writeFileSync(path.join(tmp, 'lib', 'cn.mjs'), cn)
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/app.css', 'tailwind.config.*'], cn: { module: 'lib/cn.mjs' } }))
  // no routes: the render step ends in a no-op whatever this machine has installed
  fs.writeFileSync(path.join(tmp, 'check-rendered.config.json'), JSON.stringify({ scopePaths: ['styles'], routes: [] }))
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), config)
  return tmp
}
const dna = (tmp, args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8' })
  return { out: r.stdout, err: r.stderr, code: r.status }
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
const isRecord = (r) => r?.file === 'tailwind.config.mjs' && r.reason === 'config-load-error' && /not-installed-plugin/.test(r.detail)

// One project: an identity extracted while the config loaded, then the config breaks.
const tmp = mktmp('main')
expect(dna(tmp, ['start']).code === 0, '[setup] `dna start` with the config loading')
const loaded = {
  cn: dna(tmp, ['check', '--audit', '--only=cn']),
  render: dna(tmp, ['check', '--audit', '--only=render']),
  resolve16: dna(tmp, ['resolve', '16px']),
  resolve99: dna(tmp, ['resolve', '99px']),
}
fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), BROKEN)

// ── A. dna check --only=cn ──────────────────────────────────────────────────────
{
  const { out, code } = dna(tmp, ['check', '--audit', '--only=cn'])
  expect(code === 0, `[cn] a cn that preserves every token still exits 0 (got ${code})`)
  expect(/^⚠ check:cn — 4 pair\(s\) verified; cn preserves all 2 scale steps\.$/m.test(out) && !/^✓ check:cn/m.test(out), `[cn] the pass line is ⚠, never ✓ (got:\n${out})`)
  expect(/^ {2}⚠ config-load-error: tailwind\.config\.mjs — .*not-installed-plugin.* \(theme config: its type scale and colours were not read, so a size token only the theme declares was not paired/m.test(out), `[cn] the config is named by file and error, with what it means for this step (got:\n${out})`)
  const result = await quiet(() => runCheckCn({ root: tmp }))
  expect(result.status === 'pass' && result.pairs === 5 && result.configLoad?.length === 1 && isRecord(result.configLoad[0]), `[cn] the result object carries configLoad (got ${JSON.stringify(result)})`)

}
{
  // a failing cn: the ✗ stays, and the line is still there (its own project — this
  // process imports each cn helper once)
  const failing = mktmp('cn-fail', { cn: CN_DROPS })
  dna(failing, ['start'])
  fs.writeFileSync(path.join(failing, 'tailwind.config.mjs'), BROKEN)
  const bad = dna(failing, ['check', '--audit', '--only=cn'])
  expect(bad.code === 1 && /^✗ check:cn — \d+ failure\(s\)/m.test(bad.out) && /^ {2}⚠ config-load-error: tailwind\.config\.mjs — /m.test(bad.out), `[cn] a failing cn keeps its ✗ and exit 1, and still names the config (got:\n${bad.out.split('\n').slice(-4).join('\n')})`)
  const badResult = await quiet(() => runCheckCn({ root: failing }))
  expect(badResult.status === 'fail' && isRecord(badResult.configLoad?.[0]), `[cn] ...and its result object carries configLoad (got ${JSON.stringify({ status: badResult.status, configLoad: badResult.configLoad })})`)
}
{
  // nothing to pair: no size token anywhere once the theme is unread and no identity type scale
  const bare = mktmp('cn-empty', { config: BROKEN })
  fs.writeFileSync(path.join(bare, 'styles', 'app.css'), ':root { --ink: #111111; }\n.a { color: var(--ink); }\n')
  dna(bare, ['start'])
  const { out, code } = dna(bare, ['check', '--audit', '--only=cn'])
  expect(code === 2 && /^check:cn — nothing to check \(identity has 0 size token\(s\)/m.test(out) && /^ {2}⚠ config-load-error: tailwind\.config\.mjs — /m.test(out), `[cn] "nothing to check" names the config that would have supplied the size tokens (got:\n${out})`)
  const result = await quiet(() => runCheckCn({ root: bare }))
  expect(result.status === 'no-op' && result.reason === 'cn-empty-identity' && isRecord(result.configLoad?.[0]), `[cn] ...and the no-op result carries configLoad (got ${JSON.stringify(result)})`)
}

// ── B. dna check --only=render ──────────────────────────────────────────────────
{
  const { out, code } = dna(tmp, ['check', '--audit', '--only=render'])
  // #353 — `--only=render` with no puppeteer-core / Chrome is a named failure (exit 1), so
  // this exit code depends on the install layout; what matters here is that the config
  // line does not change it: it is 1 exactly when the step says it could not run.
  const couldNotRun = /^✗ check:rendered — could not run: /m.test(out)
  expect(code === (couldNotRun ? 1 : 0), `[render] the step still ends as it did (exit ${code}, could-not-run: ${couldNotRun})`)
  expect(/^⚠ config-load-error: tailwind\.config\.mjs — .*not-installed-plugin.* \(theme config: its type scale and colours were not read, so an element styled with a size token only the theme declares is not probed/m.test(out), `[render] the config is named, at column 0 (got:\n${out})`)
  expect(out.indexOf('config-load-error') < out.indexOf('check:rendered —'), '[render] ...before the step says how it ended')
  const result = await quiet(() => runRendered({ root: tmp, audit: true }))
  expect(result.status === 'no-op' && isRecord(result.configLoad?.[0]), `[render] the result object carries configLoad on an early return (got ${JSON.stringify({ status: result.status, reason: result.reason, configLoad: result.configLoad })})`)
  expect(result.notices?.some((n) => n.startsWith('⚠ config-load-error: tailwind.config.mjs')), '[render] ...and the printed line is in notices')
  // diff mode returns earlier still (nothing changed): the line is there too
  const diffMode = await quiet(() => runRendered({ root: tmp, audit: false, base: 'HEAD' }))
  expect(isRecord(diffMode.configLoad?.[0]), `[render] every return after the model is built carries it (diff mode: ${diffMode.status}/${diffMode.reason})`)

  const pass = ['', '✓ check:rendered — 29 element(s) across 3 of 3 route(s): the identity is applied at runtime.', '  routes: 3 configured = 3 passed + 0 failed + 0 not verified']
  const shown = renderSummaryLines(pass, result.configLoad)
  expect(shown[1].startsWith('⚠ check:rendered — 29 element(s)') && shown[0] === '' && shown[2] === pass[2], `[render] a pass line is printed ⚠ with a config unread, every other line untouched (got ${JSON.stringify(shown)})`)
  expect(renderSummaryLines(pass, []) === pass && renderSummaryLines(pass, undefined) === pass, '[render] ...and is the same array, untouched, when every config loaded')
  // (the pass line needs Chrome and a dev server to reach; that the step prints its summary
  // THROUGH this function is pinned on the source)
  expect(/for \(const line of renderSummaryLines\(summary\.lines, report\.configLoad\)\) dnaLog\(line\)/.test(fs.readFileSync(path.join(PKG, 'render', 'rendered.mjs'), 'utf8')), '[render] runRendered prints its summary through renderSummaryLines')
  const fail = ['', '✗ check:rendered — 1 route(s) with identity violations.']
  expect(JSON.stringify(renderSummaryLines(fail, result.configLoad)) === JSON.stringify(fail), '[render] a ✗ line is not softened')
}

// ── C. dna resolve ──────────────────────────────────────────────────────────────
{
  const hit = dna(tmp, ['resolve', '16px'])
  expect(hit.code === 0 && /^✓ '16px' resolves to:/m.test(hit.out), `[resolve] a value the identity records still resolves (got:\n${hit.out})`)
  expect(/^ {2}⚠ config-load-error: tailwind\.config\.mjs — .*not-installed-plugin.* \(theme config: nothing it declares was read, so a value only the theme declares does not resolve here/m.test(hit.out), '[resolve] ...with the unread config named under the answer')
  const miss = dna(tmp, ['resolve', '99px'])
  expect(miss.code === 0 && /^— '99px' is not in your identity/m.test(miss.out) && /^ {2}⚠ config-load-error: tailwind\.config\.mjs — /m.test(miss.out), `[resolve] "not a token" names it too — the theme may be what declares the value (got:\n${miss.out})`)
  const colour = dna(tmp, ['resolve', '#111111'])
  expect(/⚠ config-load-error/.test(colour.out), '[resolve] a colour lookup names it as well')
  const result = await quiet(() => runResolve({ root: tmp, value: '99px' }))
  expect(result.status === 'not-a-token' && isRecord(result.configLoad?.[0]), `[resolve] the result object carries configLoad (got ${JSON.stringify(result)})`)
  // #367 — a not-a-token answer also prints what the value is near (`  no spacing step within 2px` …); the ⚠ lines are the unread configs
  expect(formatResolve(result).split('\n').filter((l) => l.startsWith('  ⚠')).length === 1, '[resolve] formatResolve prints one line per unread config under the answer')
  // an answer that never reaches the model says nothing about it
  const invalid = dna(tmp, ['resolve', 'not-a-value'])
  expect(invalid.code === 1 && !/config-load-error/.test(invalid.out), '[resolve] input that is not a value at all is rejected before the model is built, as before')
}

// ── D. MCP ──────────────────────────────────────────────────────────────────────
{
  const server = fakeServer()
  for (const g of [checkToolGroup, resolveToolGroup]) g.register(server, async () => ({ root: tmp }))
  const cn = payloadOf(await quiet(() => fullCall(server.tools.dna_check)({ audit: true, cwd: tmp, only: ['cn'] })))
  expect(cn.steps.cn.status === 'pass' && isRecord(cn.steps.cn.configLoad?.[0]), `[mcp] dna_check only:[cn] → steps.cn.configLoad (got ${JSON.stringify(cn.steps.cn)})`)
  expect(cn.steps.lint.status === 'not-run' && !('skipped' in cn), '[mcp] ...with lint not run, so nothing else in that payload would have said it')
  const render = payloadOf(await quiet(() => fullCall(server.tools.dna_check)({ audit: true, cwd: tmp, only: ['render'] })))
  expect(isRecord(render.steps.render.configLoad?.[0]) && render.steps.render.notices?.some((n) => n.includes('config-load-error')), `[mcp] dna_check only:[render] → steps.render.configLoad, and the line in notices (got ${JSON.stringify(render.steps.render)})`)
  expect(!(render.findings ?? []).some((f) => /config-load-error/.test(JSON.stringify(f))), '[mcp] ...and the line is not mistaken for a route finding')
  const lint = payloadOf(await quiet(() => fullCall(server.tools.dna_check)({ audit: true, cwd: tmp, only: ['lint'] })))
  expect(isRecord(lint.skipped?.configLoad?.[0]) && lint.skipped.configLoadCount === 1, '[mcp] dna_check only:[lint] → skipped.configLoad, unchanged')
  const all = payloadOf(await quiet(() => fullCall(server.tools.dna_check)({ audit: true, cwd: tmp })))
  expect(isRecord(all.skipped?.configLoad?.[0]) && isRecord(all.steps.cn.configLoad?.[0]) && isRecord(all.steps.render.configLoad?.[0]), '[mcp] a full dna_check carries it on every step that built the model')
  const resolve = payloadOf(await server.tools.dna_resolve({ value: '99px', cwd: tmp }))
  expect(resolve.status === 'not-a-token' && isRecord(resolve.configLoad?.[0]), `[mcp] dna_resolve → configLoad (got ${JSON.stringify(resolve)})`)
}

// ── E. the same project, config loading: nothing new ─────────────────────────────
{
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), OK_THEME)
  // (child processes: this process has already imported the broken file's URL)
  const now = {
    cn: dna(tmp, ['check', '--audit', '--only=cn']),
    render: dna(tmp, ['check', '--audit', '--only=render']),
    resolve16: dna(tmp, ['resolve', '16px']),
    resolve99: dna(tmp, ['resolve', '99px']),
  }
  for (const k of Object.keys(now)) expect(now[k].out === loaded[k].out && now[k].code === loaded[k].code && !/config-load-error|config-not-read/.test(now[k].out), `[loaded] ${k}: output identical to before the config broke, no config line`)
  expect(/^✓ check:cn — /m.test(now.cn.out), '[loaded] the cn pass line is ✓ again')
  const json = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { runCheckCn, runResolve } from ${JSON.stringify(path.join(PKG, 'core/index.mjs'))}
    import { runRendered } from ${JSON.stringify(path.join(PKG, 'render/rendered.mjs'))}
    const log = console.log; console.log = () => {}
    const out = { cn: await runCheckCn({ root: process.cwd() }), render: await runRendered({ root: process.cwd(), audit: true }), resolve: await runResolve({ root: process.cwd(), value: '16px' }) }
    console.log = log; console.log(JSON.stringify(out))
  `], { cwd: tmp, encoding: 'utf8' })
  const results = JSON.parse(json.stdout)
  expect(!('configLoad' in results.cn) && !('configLoad' in results.render) && !('configLoad' in results.resolve), `[loaded] no result object has a configLoad key (got ${Object.entries(results).map(([k, v]) => `${k}: ${Object.keys(v)}`).join(' · ')})`)
}

// ── the shared reporter itself ──────────────────────────────────────────────────
{
  const bare = mktmp('reporter', { config: BROKEN })
  dna(bare, ['start'])
  const model = await buildModel(loadConfig(bare), bare)
  const skips = themeConfigSkips(model)
  expect(skips.length === 1 && isRecord(skips[0]) && Object.keys(skips[0]).join(',') === 'file,reason,detail', `[reporter] themeConfigSkips(model) is the model's own account, with no callback passed (got ${JSON.stringify(skips)})`)
  expect(themeConfigLine(skips[0]) === `⚠ config-load-error: tailwind.config.mjs — ${skips[0].detail}` && themeConfigLine(skips[0], 'why') === `⚠ config-load-error: tailwind.config.mjs — ${skips[0].detail} (why)`, '[reporter] themeConfigLine is the one printed form')
  expect(themeConfigSkips({ tokenConfig: null }).length === 0 && themeConfigSkips({ tokenConfig: { file: 'x', loaded: true }, tokenConfigsNotRead: [] }).length === 0, '[reporter] no config, or a loaded one, is no skip')
}

// ── F. the wall: no buildModel call site can swallow it ──────────────────────────
// Per CALL SITE, on the source text. Every use of the name `buildModel` in the tooling is
// one of: its definition, an import/export specifier, a comment, or a direct call whose
// result is bound to a name (`const <name> = await buildModel(`). Such a call must either
// carry `// config-load: <who reports for it>` on its own line, or be followed — before the
// next top-level function begins — by `themeConfigSkips(<that name>)`. Anything else fails:
// a second, unreported call in a file that already reports one; a call whose result is
// not bound; and any other mention of the name (`const bm = buildModel`, passing it as a
// value), since a call through another name could not be seen here.
// It is a check of the text, not of data flow: it cannot tell that the value read is then
// printed. The behaviour tests above are what show that, per command.
function wallViolations(source, file) {
  const lines = source.split('\n')
  const isComment = (l) => /^\s*(\/\/|\*|\/\*)/.test(l)
  const stripped = (l) => l.replace(/\/\/.*$/, '').replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""')
  const problems = [], sites = []
  lines.forEach((line, i) => {
    if (isComment(line) || !/\bbuildModel\b/.test(stripped(line))) return
    const at = `${file}:${i + 1}`
    if (/^export async function buildModel\(/.test(line)) return
    if (/^\s*(import|export)\s*\{[^}]*\bbuildModel\b[^}]*\}\s*from\s/.test(line)) return
    const call = /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(?:[^=;]*?\?\s*)?await buildModel\(/.exec(stripped(line))
    const mentions = (stripped(line).match(/\bbuildModel\b/g) || []).length
    if (!call || mentions !== 1) { problems.push(`${at} uses buildModel other than as \`const <name> = await buildModel(\` (an alias or an unbound call cannot be checked)`); return }
    const delegated = /\/\/ config-load: \S/.test(line)
    sites.push({ at, file, delegated })
    if (delegated) return
    let read = false
    for (let k = i + 1; k < lines.length; k++) {
      if (/^(export\s+)?(async\s+)?function\s/.test(lines[k])) break
      if (!isComment(lines[k]) && new RegExp(`\\bthemeConfigSkips\\(${call[1].replace(/\$/g, '\\$')}\\)`).test(lines[k])) { read = true; break }
    }
    if (!read) problems.push(`${at} builds a model (${call[1]}) and never reads themeConfigSkips(${call[1]}) in the same function`)
  })
  return { problems, sites }
}
{
  const walk = (dir, out = []) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue
      const fp = path.join(dir, e.name)
      if (e.isDirectory()) walk(fp, out)
      else if (/\.[cm]?js$/.test(e.name)) out.push(fp)
    }
    return out
  }
  const files = ['bin', 'core', 'mcp', 'render', 'figma'].flatMap((d) => walk(path.join(PKG, d)))
  files.push(path.join(PKG, 'index.mjs'))
  const problems = [], sites = []
  for (const f of files) {
    const r = wallViolations(fs.readFileSync(f, 'utf8'), path.relative(PKG, f))
    problems.push(...r.problems); sites.push(...r.sites)
  }
  expect(sites.length >= 7, `[wall] found the buildModel call sites (${sites.map((s) => s.at).join(', ')})`)
  expect(problems.length === 0, `[wall] every buildModel call binds its model and reads themeConfigSkips(<it>) in the same function, or says on its own line who reports for it (${problems.join(' · ') || 'none unaccounted'})`)
  const delegated = sites.filter((s) => s.delegated).map((s) => s.file)
  // #692 — and `dna allow`'s default-scope scan, and `dna check`'s model for a file a scoped allow covers (the run's own source results)
  expect(delegated.length === 4 && ['core/start.mjs', 'core/check-document.mjs', 'core/allow-scope.mjs', 'core/lint.mjs'].every((f) => delegated.includes(f)), `[wall] the only delegating calls are start's identity-free rebuild, dna_check's hint model, dna allow's default-scope scan and dna check's scoped-allow model (got ${delegated.join(', ')})`)

  // ...and the wall is not fooled by the shapes that would defeat a per-file check
  const ok = `import { buildModel, themeConfigSkips } from './model.mjs'\nexport async function run() {\n  const model = await buildModel(cfg, root)\n  return themeConfigSkips(model)\n}\n`
  expect(wallViolations(ok, 'x.mjs').problems.length === 0, '[wall] (self-test) a reported call passes')
  const second = ok + `export async function other() {\n  const m2 = await buildModel(cfg, root)\n  return m2.fontTokens\n}\n`
  expect(wallViolations(second, 'x.mjs').problems.length === 1, '[wall] (self-test) a second, unreported call in a file that already reports one is caught')
  const wrongName = `export async function run() {\n  const model = await buildModel(cfg, root)\n  const other = await buildModel(cfg2, root)\n  return themeConfigSkips(model)\n}\n`
  expect(wallViolations(wrongName, 'x.mjs').problems.length === 1, '[wall] (self-test) ...also inside one function: each model must be the one that is read')
  const nextFn = `export async function a() {\n  const model = await buildModel(cfg, root)\n  return model\n}\nexport function b(model) {\n  return themeConfigSkips(model)\n}\n`
  expect(wallViolations(nextFn, 'x.mjs').problems.length === 1, '[wall] (self-test) a read in a LATER function does not count')
  for (const [label, text] of [
    ['an alias', `const bm = buildModel\n`],
    ['a call through an alias target', `const build = cond ? buildModel : other\n`],
    ['an unbound call', `  return (await buildModel(cfg, root)).fontTokens\n`],
    ['passing it as a value', `  run(buildModel)\n`],
  ]) expect(wallViolations(text, 'x.mjs').problems.length === 1, `[wall] (self-test) ${label} is rejected`)
  expect(wallViolations(`  const m = await buildModel(cfg, root) // config-load: reported by the caller\n`, 'x.mjs').problems.length === 0, '[wall] (self-test) a call that names who reports for it passes')
  expect(wallViolations(`  // buildModel is described here\n  const s = "buildModel("\n`, 'x.mjs').problems.length === 0, '[wall] (self-test) a comment or a string is not a use')
}

if (failures) { console.log(`\n✗ theme-config-reporting: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ theme-config-reporting: all checks passed')
