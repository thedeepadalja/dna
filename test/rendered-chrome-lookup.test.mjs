#!/usr/bin/env node
/**
 * Issue #353 — the browser lookup.
 *
 *  (a) A configured browser path (`chromePath` in check-rendered.config.json,
 *      PUPPETEER_EXECUTABLE_PATH, CHROME_PATH) that does not exist used to be passed over
 *      without a word. It is now named in one `⚠` line saying where it was set and which
 *      browser was used instead (or that none was found); the line is in the step's
 *      `notices`, so `dna_check` carries it.
 *  (b) `--only=render` asked for by name and no Chrome (or no puppeteer-core) is a
 *      `✗ check:rendered — could not run: …` failure, exit 1 — as `bin/dna.mjs` already does
 *      for a missing render module. A plain `dna check` keeps today's no-op, with the places
 *      looked in added to its text.
 *
 * No real Chrome is needed: `runRendered` takes `chromeCandidates` (the platform list) as a
 * test seam and the fake "browser" is an empty file, which is all `fs.existsSync` asks of it.
 * Plants the puppeteer stub (test/fixtures/puppeteer-stub.mjs), so it is on the SERIAL list.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolveChrome, missingChromeLines, runRendered } from '../render/rendered.mjs'
import { renderStep } from '../mcp/tools/check-tools.mjs'
import { plantPuppeteerStub } from './fixtures/puppeteer-stub.mjs'

const dnaRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let failures = 0
function assert(cond, msg, detail) {
  if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? ` — ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`)
}

async function capture(fn) {
  const orig = console.log, origErr = console.error
  let out = '', err = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  console.error = (...a) => { err += a.join(' ') + '\n' }
  let ret, threw = null
  try { ret = await fn() } catch (e) { threw = e } finally { console.log = orig; console.error = origErr }
  return { output: out, errput: err, ret, threw }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-rendered-chrome-'))
const fakeChrome = path.join(tmpRoot, 'fake-chrome')
fs.writeFileSync(fakeChrome, '')
const nope = path.join(tmpRoot, 'nope', 'chrome')
const nopeEnv = path.join(tmpRoot, 'nope-env', 'chrome')
const SOURCE = '"chromePath" in check-rendered.config.json'

// ── 1. resolveChrome / missingChromeLines: pure ──────────────────────────────────────
console.log('resolveChrome')
{
  const r = resolveChrome(nope, { env: {}, platformPaths: [fakeChrome] })
  assert(r.path === fakeChrome, 'a wrong chromePath falls through to the next candidate that exists')
  assert(r.missing.length === 1 && r.missing[0].path === nope && r.missing[0].source === SOURCE, `the wrong chromePath is named with its source (got ${JSON.stringify(r.missing)})`)
  const lines = missingChromeLines(r)
  assert(lines.length === 1 && lines[0].startsWith('⚠ ') && lines[0].includes(nope) && lines[0].includes('chromePath') && lines[0].includes(`using ${fakeChrome}`), `one ⚠ line: path, where set, browser used (got ${JSON.stringify(lines)})`)
}
{
  const r = resolveChrome(undefined, { env: { PUPPETEER_EXECUTABLE_PATH: nopeEnv, CHROME_PATH: nope }, platformPaths: [fakeChrome] })
  assert(r.missing.map((m) => m.source).join() === 'PUPPETEER_EXECUTABLE_PATH,CHROME_PATH', `both env vars are named, each by its own name (got ${JSON.stringify(r.missing)})`)
  assert(missingChromeLines(r).length === 2, 'one line per missing configured path')
}
{
  // order: PUPPETEER_EXECUTABLE_PATH > CHROME_PATH > chromePath > platform
  const second = path.join(tmpRoot, 'second'); fs.writeFileSync(second, '')
  const r = resolveChrome(fakeChrome, { env: { CHROME_PATH: second }, platformPaths: [] })
  assert(r.path === second, 'CHROME_PATH still wins over the config chromePath')
  assert(r.missing.length === 0 && missingChromeLines(r).length === 0, 'nothing wrong configured: no warning')
}
{
  const r = resolveChrome(nope, { env: {}, platformPaths: [] })
  assert(r.path === null && r.looked.join() === nope, 'nothing found: path is null and looked lists the candidates')
  assert(/no other Chrome was found/.test(missingChromeLines(r)[0]), 'the warning says none was found')
}

// ── 2. runRendered end to end (stub puppeteer-core, fake browser, no routes: the run
// stops at "no routes configured" AFTER the browser lookup) ─────────────────────────
function project(chromePath) {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'proj-'))
  fs.writeFileSync(path.join(dir, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'] }))
  fs.mkdirSync(path.join(dir, 'app'))
  fs.writeFileSync(path.join(dir, 'app', 'tokens.css'), ':root { --brand: #112233; }\n')
  fs.writeFileSync(path.join(dir, 'check-rendered.config.json'), JSON.stringify({ scopePaths: ['app'], routes: [], ...(chromePath ? { chromePath } : {}) }))
  return dir
}
// puppeteer-core missing: run in a CHILD process. This process must never try to import
// puppeteer-core before the stub is planted: Node 18 keeps a failed import cached, so a stub
// planted afterwards would still not be importable here. An installed copy is detected by
// looking at the directory, not by importing it.
const hadPuppeteer = fs.existsSync(path.join(dnaRoot, 'node_modules', 'puppeteer-core'))
const missingRoot = project(fakeChrome)
console.log('\nrunRendered / dna_check — puppeteer-core not installed')
if (hadPuppeteer) console.log('  • NOT EXERCISED: a puppeteer-core is installed here')
else {
  const child = spawnSync(process.execPath, [path.join(dnaRoot, 'test', 'fixtures', 'chrome-lookup-missing-child.mjs'), missingRoot], { encoding: 'utf8', timeout: 90000 })
  let r = null
  try { r = JSON.parse(child.stdout) } catch { /* reported below */ }
  assert(r !== null, `the child ran and printed its results (exit ${child.status}: ${child.stdout.slice(-300)}${child.stderr.slice(-500)})`)
  if (r) {
    const { asked, plain, viaOnly, viaLint, viaAll } = r
    assert(asked.ret?.code === 1 && asked.ret?.status === 'fail' && asked.ret?.reason === 'no-puppeteer-core', `--only=render: fail, exit 1 (got ${JSON.stringify(asked.ret)})`)
    assert(asked.output.includes('✗ check:rendered — could not run: puppeteer-core is not installed'), 'names puppeteer-core')
    assert(plain.ret?.code === 0 && plain.ret?.status === 'no-op' && plain.output.includes('nothing to check (puppeteer-core not installed)'), "plain run: today's no-op text and exit 0")
    // dna_check: naming render in `only` is the same "asked for by name"
    assert(viaOnly.steps.render.status === 'fail' && viaOnly.steps.render.reason === 'no-puppeteer-core' && viaOnly.status === 'fail', `dna_check only:['render'] → a failure (got ${JSON.stringify(viaOnly.steps.render)} / ${viaOnly.status})`)
    assert(/could not run: puppeteer-core is not installed/.test(viaOnly.steps.render.message), `dna_check: steps.render.message says why (got ${JSON.stringify(viaOnly.steps.render)})`)
    assert(viaLint.findings.some((f) => f.rule === 'rendered-step-failed' && /puppeteer-core is not installed/.test(f.value)), 'dna_check with lint: the reason is also a finding')
    assert(viaAll.steps.render.status === 'no-op' && viaAll.steps.render.reason === 'no-puppeteer-core', `dna_check without only: still a no-op (got ${JSON.stringify(viaAll.steps.render)})`)
  }
}

const savedEnv = { P: process.env.PUPPETEER_EXECUTABLE_PATH, C: process.env.CHROME_PATH }
delete process.env.PUPPETEER_EXECUTABLE_PATH; delete process.env.CHROME_PATH
const stub = hadPuppeteer ? null : plantPuppeteerStub('launch() must never be called by the browser-lookup test')
try {
  console.log('\nrunRendered — wrong chromePath, a browser present')
  {
    const { output, ret, threw } = await capture(() => runRendered({ root: project(nope), audit: true, chromeCandidates: [fakeChrome] }))
    assert(threw === null, `does not throw (${threw?.stack})`)
    assert(ret?.reason === 'no-routes' && ret?.code === 0, `the run got past the browser lookup, exit unchanged (got ${JSON.stringify(ret)})`)
    assert(output.includes(`⚠ check:rendered — browser path ${nope} (set in ${SOURCE}) does not exist; using ${fakeChrome} instead`), `the bad path is printed (got ${JSON.stringify(output)})`)
    assert(ret?.notices?.length === 1 && ret.notices[0].includes(nope), 'and carried in notices')
    assert(renderStep(ret).notices?.[0]?.includes(nope), 'dna_check: steps.render.notices carries it')
  }
  console.log('\nrunRendered — wrong CHROME_PATH / PUPPETEER_EXECUTABLE_PATH')
  {
    process.env.CHROME_PATH = nope; process.env.PUPPETEER_EXECUTABLE_PATH = nopeEnv
    const { output, ret } = await capture(() => runRendered({ root: project(), audit: true, chromeCandidates: [fakeChrome] }))
    delete process.env.CHROME_PATH; delete process.env.PUPPETEER_EXECUTABLE_PATH
    assert(output.includes(`browser path ${nope} (set in CHROME_PATH)`) && output.includes(`browser path ${nopeEnv} (set in PUPPETEER_EXECUTABLE_PATH)`), `both named by variable (got ${JSON.stringify(output)})`)
    assert(ret?.reason === 'no-routes' && ret.notices.length === 2, 'check still runs; two notices')
  }
  console.log('\nrunRendered — a relative chromePath is read from the project root, not the cwd')
  {
    const proj = project('mychrome')
    fs.writeFileSync(path.join(proj, 'mychrome'), '')
    const cwd = process.cwd()
    process.chdir(os.tmpdir())
    const ok = await capture(() => runRendered({ root: proj, audit: true, chromeCandidates: [] }))
    assert(!ok.output.includes('⚠') && ok.ret?.reason === 'no-routes', `existing <root>/mychrome from another cwd: no warning, found (got ${JSON.stringify(ok.output)})`)
    const proj2 = project('absent-chrome')
    const bad = await capture(() => runRendered({ root: proj2, audit: true, chromeCandidates: [] }))
    process.chdir(cwd)
    assert(bad.output.includes(`browser path absent-chrome (resolved to ${path.join(proj2, 'absent-chrome')}) (set in`), `a missing relative path is shown as written and as resolved (got ${JSON.stringify(bad.output)})`)
    const r = resolveChrome('mychrome', { env: {}, platformPaths: [], root: proj })
    assert(r.path === path.join(proj, 'mychrome') && r.looked[0] === r.path, 'resolveChrome: the config path is resolved against root, used and listed')
  }
  console.log('\nrunRendered — correctly configured: output unchanged')
  {
    const { output, ret } = await capture(() => runRendered({ root: project(fakeChrome), audit: true, chromeCandidates: [] }))
    assert(!output.includes('⚠') && ret?.notices?.length === 0, `no warning, no notices (got ${JSON.stringify(output)})`)
  }
  console.log('\nrunRendered — no browser')
  {
    const root = project(nope)
    const asked = await capture(() => runRendered({ root, audit: true, chromeCandidates: [], requested: true }))
    assert(asked.ret?.code === 1 && asked.ret?.status === 'fail' && asked.ret?.reason === 'no-chrome', `--only=render: fail, exit 1 (got ${JSON.stringify(asked.ret)})`)
    assert(asked.output.includes(`✗ check:rendered — could not run: no Chrome found (looked in: ${nope})`), `✗ line names where it looked (got ${JSON.stringify(asked.output)})`)
    assert(!/nothing to check/.test(asked.output), 'never "nothing to check"')
    assert(asked.output.includes('⚠') && asked.output.includes('no other Chrome was found'), 'the bad configured path is named too')
    const step = renderStep(asked.ret)
    assert(step.status === 'fail' && step.reason === 'no-chrome' && /no Chrome found \(looked in:/.test(step.message), `dna_check: a failure, not a no-op (got ${JSON.stringify(step)})`)
    const findings = asked.ret.findings ?? [] // #494 — the step's own findings, never parsed from its lines
    assert(findings.length === 1 && findings[0].rule === 'rendered-step-failed' && findings[0].value.includes('no Chrome found'), `dna_check: the reason reaches the findings (got ${JSON.stringify(findings)})`)

    const plain = await capture(() => runRendered({ root, audit: true, chromeCandidates: [] }))
    assert(plain.ret?.code === 0 && plain.ret?.status === 'no-op' && plain.ret?.reason === 'no-chrome', `plain dna check: still exit 0 no-op (got ${JSON.stringify(plain.ret)})`)
    assert(plain.output.includes(`nothing to check (no Chrome found (looked in: ${nope}); set chromePath in config or CHROME_PATH)`), `the note names what was tried (got ${JSON.stringify(plain.output)})`)
  }
} finally {
  stub?.()
  for (const [k, v] of [['PUPPETEER_EXECUTABLE_PATH', savedEnv.P], ['CHROME_PATH', savedEnv.C]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
}

// ── 3/4. (the puppeteer-core-missing cases run first, above: a module the stub made importable stays imported)
if (!hadPuppeteer) {
  const root = missingRoot
  // ── 4. the CLI: --only=render names the step, so it exits 1; a plain run does not ─────
  console.log('\ndna check — the CLI passes whether render was named')
  const run = (...args) => spawnSync(process.execPath, [path.join(dnaRoot, 'bin', 'dna.mjs'), 'check', '--audit', ...args], { cwd: root, encoding: 'utf8', timeout: 60000 })
  const named = run('--only=render')
  assert(named.status === 1 && /✗ check:rendered — could not run: puppeteer-core is not installed/.test(named.stdout + named.stderr), `--only=render exits 1 (got ${named.status}: ${named.stdout}${named.stderr})`)
  const plainCli = run()
  assert(!/could not run/.test(plainCli.stdout + plainCli.stderr) && /nothing to check \(puppeteer-core not installed\)/.test(plainCli.stdout), `a plain run (render not named) keeps the no-op (got ${plainCli.stdout}${plainCli.stderr})`)
}

fs.rmSync(tmpRoot, { recursive: true, force: true })
if (failures) { console.log(`\n✗ rendered-chrome-lookup: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ rendered-chrome-lookup: all checks passed')
