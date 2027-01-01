#!/usr/bin/env node
/**
 * Issue #280, item 2 — the stub `puppeteer-core` the rendered-check tests plant is never
 * left in `node_modules`, however the planting process ends, and a real package is never
 * touched.
 *
 * `test/fixtures/puppeteer-stub.mjs` plants it. Here a child process plants it in a scratch
 * root and ends in each way a test can end; the stub must be gone afterwards. Then the three
 * tests that really plant one are run against this package, and `node_modules/puppeteer-core`
 * must be exactly as it was before (absent, or the real one untouched).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.join(HERE, '..')
const STUB_MODULE = path.join(HERE, 'fixtures', 'puppeteer-stub.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\npuppeteer-stub (issue #280) — the planted stub never outlives its process')

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-pstub-'))
const stubOf = (root) => path.join(root, 'node_modules', 'puppeteer-core')
const mkroot = (name) => { const r = path.join(scratch, name); fs.mkdirSync(r, { recursive: true }); return r }
const plantSource = (root, after) => `import { plantPuppeteerStub } from ${JSON.stringify('file://' + STUB_MODULE)}
const remove = plantPuppeteerStub('x', { root: ${JSON.stringify(root)} })
console.log('planted')
${after}`

// A planting child that ends in the given way; resolves once it has exited.
function endsWith(root, after, { signal } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', plantSource(root, after)], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => { out += d; if (signal && out.includes('planted')) child.kill(signal) })
    child.on('exit', (code, sig) => resolve({ code, sig, planted: out.includes('planted') }))
  })
}

for (const [name, after, signal] of [
  ['a normal end', '', null],
  ['an uncaught throw', "throw new Error('the test itself failed')", null],
  ['process.exit(1)', 'process.exit(1)', null],
  ['an explicit remove(), twice', 'remove(); remove()', null],
  ['SIGTERM', 'setInterval(() => {}, 1000)', 'SIGTERM'],
  ['SIGINT', 'setInterval(() => {}, 1000)', 'SIGINT'],
]) {
  const root = mkroot(name.replace(/\W+/g, '-'))
  const r = await endsWith(root, after, { signal })
  expect(r.planted, `[${name}] fixture: the child planted the stub`)
  expect(!fs.existsSync(stubOf(root)), `[${name}] the stub is gone afterwards`, () => JSON.stringify(fs.readdirSync(path.join(root, 'node_modules'))))
}

{
  // left behind by a killed run (SIGKILL cannot be handled): recognised, replaced, removed
  const root = mkroot('stale')
  fs.mkdirSync(stubOf(root), { recursive: true })
  fs.writeFileSync(path.join(stubOf(root), 'package.json'), JSON.stringify({ name: 'puppeteer-core', version: '0.0.0-stub' }))
  const r = await endsWith(root, '')
  expect(r.planted && !fs.existsSync(stubOf(root)), '[stale] a stub a killed run left behind is not mistaken for the real package: it is replaced, and removed')
}
{
  // a real package: neither planted over nor removed
  const root = mkroot('real')
  fs.mkdirSync(stubOf(root), { recursive: true })
  fs.writeFileSync(path.join(stubOf(root), 'package.json'), JSON.stringify({ name: 'puppeteer-core', version: '24.1.0' }))
  fs.writeFileSync(path.join(stubOf(root), 'index.js'), '// the real one\n')
  await endsWith(root, '')
  const read = (f) => { try { return fs.readFileSync(path.join(stubOf(root), f), 'utf8') } catch { return null } }
  expect(read('index.js') === '// the real one\n' && read('package.json') !== null && JSON.parse(read('package.json')).version === '24.1.0', '[real] an installed puppeteer-core is left exactly as it was', () => `index.js ${JSON.stringify(read('index.js'))}, package.json ${JSON.stringify(read('package.json'))}`)
}

// The tests that plant one for real. The state of node_modules/puppeteer-core before and
// after must be the same (this package's own install has none, so: absent both times).
{
  const target = stubOf(PKG)
  const stateOf = () => (fs.existsSync(target) ? fs.readFileSync(path.join(target, 'package.json'), 'utf8') : 'absent')
  const before = stateOf()
  for (const t of ['rendered-routes-shape', 'rendered-spawn-failure', 'rendered-foreign-server', 'rendered-chrome-lookup']) {
    const r = spawnSync(process.execPath, [path.join(HERE, `${t}.test.mjs`)], { encoding: 'utf8', timeout: 90000 })
    expect(r.status === 0, `[real tests] ${t} passes`, () => `exit ${r.status}\n${(r.stdout || '').slice(-400)}`)
    expect(stateOf() === before, `[real tests] ...and leaves node_modules/puppeteer-core as it found it (${before === 'absent' ? 'absent' : 'present'})`, () => stateOf())
  }
}

fs.rmSync(scratch, { recursive: true, force: true })
if (failures) { console.log(`\n✗ puppeteer-stub: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ puppeteer-stub: all checks passed')
