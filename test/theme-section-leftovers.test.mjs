#!/usr/bin/env node
/**
 * Issue #324 — leftovers from #277 (theme sections written as functions).
 *
 *   1. An async function reached through a lookup is named as what it is, with the path the
 *      section took to reach it: `theme.spacing is a function — it looks up theme.width,
 *      which is an async function …` (it said "it is an async function": spacing, which is not).
 *   2. A theme key dna does not read, whose function throws (or looks itself up, or never
 *      returns) when called as Tailwind calls it, is named once by `dna start` and `dna
 *      doctor` (`theme-key-fails`): Tailwind's own build fails on it. Nothing dna reads
 *      changes, and `dna check` is unchanged.
 *   3. A missed lookup with a `/` is worded as a colour with an opacity modifier only under a
 *      colour key; `theme('width.1/2')` is worded as what Tailwind does with it.
 *   4. The carried-forward line of `dna start --force` lists only the unread sections that
 *      feed the axes it carries.
 *   5. Section functions run in a worker thread (core/theme-isolate.mjs) that dna ends as
 *      soon as their results arrive: a Promise continuation that loops, a wrapper around an
 *      async function that loops, a timer — none hangs a command, wedges `dna mcp`, or
 *      outlives the evaluation. Both wall-clock limits, the worker ending early, the value
 *      codec, the output routing, the per-config single evaluation and the re-evaluation of
 *      an edited config in `dna mcp` are covered. EVERY run that could hang has a hard
 *      deadline: a hang fails the test instead of stalling the suite.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { mergeThemeExtend } from '../core/model.mjs'
import { resolveThemeSections, themeFunctionPlan } from '../core/theme-sections.mjs'
import { encodeValue, decodeValue } from '../core/theme-isolate.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DNA_BIN = path.join(HERE, '..', 'bin', 'dna.mjs')
const ISOLATE_URL = pathToFileURL(path.join(HERE, '..', 'core', 'theme-isolate.mjs')).href
const MODEL_URL = pathToFileURL(path.join(HERE, '..', 'core', 'model.mjs')).href
const DEADLINE = 30000
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg.replace(/ \(got[\s\S]*$/, '')}`) }
const J = JSON.stringify
console.log('\ntheme-section-leftovers (issue #324) — wording, unread keys that fail, and section functions run where dna can stop them')

let twResolve = null
if (process.env.DNA_TAILWIND_ORACLE) {
  try { twResolve = createRequire(path.join(process.env.DNA_TAILWIND_ORACLE, 'x.js'))(path.join(process.env.DNA_TAILWIND_ORACLE, 'resolveConfig.js')) }
  catch (e) { failures++; console.log(`  ✗ DNA_TAILWIND_ORACLE is set but resolveConfig could not be loaded from it (${e.message})`) }
}
const evaluate = (config) => resolveThemeSections(config, mergeThemeExtend)
const detailOf = (got, section) => got.unread.find((u) => u.section === `theme.${section}`)?.detail ?? ''

// ── 1. the async message names the function that is async ──────────────────────
{
  const direct = evaluate({ theme: { width: async () => ({ 4: '16px' }), spacing: ({ theme }) => ({ a: theme('width.4') }) } })
  const d = detailOf(direct, 'spacing')
  expect(/^theme\.spacing is a function — it looks up theme\.width, which is an async function, which dna does not call: Tailwind would take the Promise it returns as the value/.test(d) && !/it is an async function/.test(d), `[1] a section that looks up an async key names that key (got ${J(d)})`)
  const chain = evaluate({ theme: { width: async () => ({ 4: '16px' }), height: ({ theme }) => ({ x: theme('width.4') }), spacing: ({ theme }) => ({ a: theme('height.x') }) } })
  expect(/it looks up theme\.height, which looks up theme\.width, which is an async function/.test(detailOf(chain, 'spacing')), `[1] ...and the path through a chain of keys (got ${J(detailOf(chain, 'spacing'))})`)
  // the same async key reached by two sections along different paths: each its own path
  const two = evaluate({ theme: { width: async () => ({ 4: '16px' }), height: ({ theme }) => ({ x: theme('width.4') }), fontSize: ({ theme }) => ({ a: theme('height.x') }), spacing: ({ theme }) => ({ a: theme('width.4') }) } })
  expect(/it looks up theme\.height, which looks up theme\.width, which/.test(detailOf(two, 'fontSize')) && /— it looks up theme\.width, which is an async/.test(detailOf(two, 'spacing')), `[1] ...each section with its own path, though the key was met once (got ${J(two.unread)})`)
  // a read section that is itself looked up first, then evaluated as a section
  const both = evaluate({ theme: { spacing: async () => ({ a: '1px' }), fontSize: ({ theme }) => ({ a: theme('spacing.a') }) } })
  expect(/theme\.spacing is a function — it is an async function/.test(detailOf(both, 'spacing')) && /theme\.fontSize is a function — it looks up theme\.spacing, which is an async function/.test(detailOf(both, 'fontSize')), `[1] ...a section met first through another one's lookup is still "it is an async function" itself (got ${J(both.unread)})`)
  const side = evaluate({ theme: { width: { 4: '1px' }, extend: { width: async () => ({ 5: '2px' }) }, spacing: ({ theme }) => ({ a: theme('width.4') }) } })
  expect(/it looks up theme\.extend\.width, which is an async function/.test(detailOf(side, 'spacing')), `[1] ...naming the extend side when that is the async one (got ${J(detailOf(side, 'spacing'))})`)
  const nested = evaluate({ theme: { sizes: { big: async () => '40px' }, height: ({ theme }) => ({ a: theme('sizes.big') }), spacing: ({ theme }) => ({ a: theme('height.a') }) } })
  expect(/it looks up theme\.height, which looks up theme\('sizes\.big'\), which is an async function/.test(detailOf(nested, 'spacing')), `[1] ...and a value looked up inside a looked-up key (got ${J(detailOf(nested, 'spacing'))})`)
  const unchanged = evaluate({ theme: { spacing: async () => ({ a: '4px' }) } })
  expect(/theme\.spacing is a function — it is an async function, which dna does not call/.test(detailOf(unchanged, 'spacing')), '[1] a section that is itself async keeps its wording')
}

// ── 2. a theme key dna does not read, whose function fails ──────────────────────
{
  const got = evaluate({ theme: { boxShadow: () => { throw new Error('x') }, spacing: { 1: '4px' } } })
  expect(got.failing.length === 1 && got.failing[0].section === 'theme.boxShadow' && /^theme\.boxShadow is a function — it threw \(x\): Tailwind's own build fails on it/.test(got.failing[0].detail) && J(got.theme.spacing) === '{"1":"4px"}' && !got.unread.length, `[2] a throwing key dna does not read is named once, and spacing is read as before (got ${J(got)})`)
  const ext = evaluate({ theme: { spacing: { 1: '4px' }, extend: { width: () => { throw new Error('y') } } } })
  expect(ext.failing.length === 1 && /theme\.extend\.width is a function — it threw \(y\)/.test(ext.failing[0].detail), `[2] ...an extend function too (got ${J(ext.failing)})`)
  const cyc = evaluate({ theme: { width: ({ theme }) => ({ a: theme('width.b') }) } })
  expect(cyc.failing.length === 1 && /endless recursion.*Tailwind's own build fails on it/.test(cyc.failing[0].detail), `[2] ...a key that looks itself up (got ${J(cyc.failing)})`)
  // dna's own refusals are not the build's failures: nothing named
  const quiet = evaluate({ theme: { width: ({ theme }) => ({ a: theme('borderRadius.lg') }), height: async () => { throw new Error('later') }, padding: ({ colors }) => ({ a: colors.red }) } })
  expect(!quiet.failing.length && !quiet.unread.length, `[2] a lookup of Tailwind's defaults, an async function or a helper dna does not provide is not named (got ${J(quiet.failing)})`)
  let called = 0
  const blocked = evaluate({ presets: [{}], theme: { boxShadow: () => { called++; throw new Error('x') }, spacing: { 1: '4px' } } })
  expect(called === 0 && !blocked.failing.length, `[2] with presets nothing is called, so nothing is named (got ${called} call(s))`)
  // a key looked up by a read section that failed is named on its own line too
  const shared = evaluate({ theme: { width: () => { throw new Error('w') }, spacing: ({ theme }) => ({ a: theme('width.4') }) } })
  expect(/it threw \(w\)/.test(detailOf(shared, 'spacing')) && shared.failing.length === 1 && shared.failing[0].section === 'theme.width', `[2] ...and a failing key a section looked up is named as well as the section (got ${J(shared)})`)
  if (twResolve) {
    let threw = false
    try { twResolve({ theme: { boxShadow: () => { throw new Error('x') }, spacing: { 1: '4px' } } }) } catch { threw = true }
    expect(threw, "[2] (oracle) Tailwind's resolveConfig fails on that config")
  }
}

// ── 3. a missed lookup with a `/` ───────────────────────────────────────────────
{
  const width = evaluate({ presets: [], theme: { width: { 4: '1px' }, spacing: ({ theme }) => ({ a: theme('width.1/2') }) } })
  const d = detailOf(width, 'spacing')
  expect(/it looks up theme\('width\.1\/2'\), which this config does not declare: Tailwind then looks up theme\('width\.1'\) instead, and applies `2` to it only when that value parses as a colour, which dna does not check/.test(d) && !/a colour with an opacity modifier/.test(d), `[3] a non-colour lookup is not worded as a colour with an opacity modifier (got ${J(d)})`)
  const colour = evaluate({ theme: { colors: { red: { 500: '#f00' } }, spacing: ({ theme }) => ({ a: theme('colors.red.500 / 50%') }) } })
  expect(/a colour with an opacity modifier, which Tailwind computes and dna does not/.test(detailOf(colour, 'spacing')), '[3] a colour lookup keeps the opacity-modifier wording')
  const textColor = evaluate({ theme: { textColor: { ink: '#111' }, spacing: ({ theme }) => ({ a: theme('textColor.ink/50') }) } })
  expect(/a colour with an opacity modifier/.test(detailOf(textColor, 'spacing')), '[3] ...and so does another colour key (textColor)')
  if (twResolve) {
    // why dna cannot answer it: the answer depends on whether the value parses as a colour
    const len = twResolve({ presets: [], theme: { width: { 1: '4px' }, spacing: ({ theme }) => ({ a: theme('width.1/2') }) } }).theme.spacing.a
    const col = twResolve({ presets: [], theme: { width: { 1: '#ff0000' }, spacing: ({ theme }) => ({ a: theme('width.1/2') }) } }).theme.spacing.a
    expect(len === '4px' && col !== '#ff0000', `[3] (oracle) Tailwind answers theme('width.1/2') with theme('width.1') as is for a length, and applies the modifier to a colour (got tailwind ${J(len)}, ${J(col)})`)
  }
}

// ── 5 (codec) — what crosses back from the worker ───────────────────────────────
{
  class Size { constructor() { this.v = '4px' } toString() { return '4px!' } }
  const shared = { s: '1px' }
  const value = { a: '8px', n: 3, u: undefined, nul: null, big: 10n, fn: function named() { return 1 }, inst: new Size(), arr: ['1px', , '3px'], np: Object.assign(Object.create(null), { k: 'v' }), x: shared, y: shared, sym: Symbol('s') } // eslint-disable-line no-sparse-arrays
  Object.defineProperty(value, 'bad', { enumerable: true, get() { throw new Error('getter-x') } })
  value.self = value
  const back = decodeValue(structuredClone(encodeValue(value)))
  let badMsg = null
  try { void back.bad } catch (e) { badMsg = e.message }
  expect(back.a === '8px' && back.n === 3 && 'u' in back && back.u === undefined && back.nul === null && back.big === 10n, '[5] codec: primitives')
  expect(typeof back.fn === 'function' && String(back.fn) === String(value.fn), '[5] codec: a function stays a function, with its source as its text')
  expect(String(back.inst) === '4px!' && back.inst.v === '4px' && Object.getPrototypeOf(Object.getPrototypeOf(back.inst)) !== null && J(Object.keys(back.inst)) === '["v"]', '[5] codec: an object that is not plain keeps its entries and its String() text')
  expect(back.arr.length === 3 && !(1 in back.arr) && back.arr[2] === '3px' && Object.getPrototypeOf(back.np) === null && back.np.k === 'v', '[5] codec: array holes and null-prototype objects')
  expect(back.x === back.y && back.self === back && typeof back.sym === 'symbol' && badMsg === 'getter-x' && J(Object.keys(back)) === J(Object.keys(value)), `[5] codec: shared and cyclic references, a symbol, a throwing getter, key order (got ${badMsg})`)
}

// ── end to end ──────────────────────────────────────────────────────────────────
const CSS = ':root { --ink: #111111; }\n.a { color: var(--ink); padding: 8px; }\n'
function project(name, config, file = 'tailwind.config.cjs') {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-324-${name}-`)))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'a.css'), CSS)
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), J({ includePaths: ['styles'], tokenSources: ['styles/**/*.css', 'tailwind.config.*'] }))
  if (config != null) fs.writeFileSync(path.join(tmp, file), config)
  return tmp
}
const run = (tmp, ...args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8', timeout: DEADLINE })
  return { hung: r.error?.code === 'ETIMEDOUT', code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', out: (r.stdout ?? '') + (r.stderr ?? '') }
}
const idOf = (tmp) => fs.readFileSync(path.join(tmp, '.dna', 'identity.yaml'), 'utf8')
const count = (text, re) => (text.match(re) || []).length
const doctorTheme = (tmp) => { const d = run(tmp, 'doctor', '--json'); try { return JSON.parse(d.stdout).checks.find((x) => x.id === 'theme-config') } catch { return 'unparsed' } }

/** A `dna mcp` session: `steps` are `{ send }` (a request) or `{ wait: ms }` / `{ edit: [file, text] }`.
 *  Returns the answers by id, all stdout lines and stderr. Killed at the deadline. */
function mcpSession(tmp, steps, { settle } = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [DNA_BIN, 'mcp', `--cwd=${tmp}`], { cwd: tmp })
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8')
    let out = '', err = ''
    const answers = new Map()
    const waiters = []
    p.stdout.on('data', (c) => {
      out += c
      for (const line of out.split('\n').slice(0, -1)) { try { const m = JSON.parse(line); if (m.id != null && !answers.has(m.id)) answers.set(m.id, { m, errLen: err.length }) } catch { /* reported below */ } }
      for (const w of waiters.splice(0)) w()
    })
    p.stderr.on('data', (c) => { err += c })
    const killer = setTimeout(() => { p.kill('SIGKILL') }, DEADLINE)
    const until = (id) => new Promise((r) => { const check = () => (answers.has(id) ? r() : waiters.push(check)); check() })
    let hung = false
    p.on('exit', () => { clearTimeout(killer); for (const w of waiters.splice(0)) w() })
    ;(async () => {
      p.stdin.write(J({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } } }) + '\n')
      p.stdin.write(J({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n')
      for (const s of steps) {
        if (s.wait) await new Promise((r) => setTimeout(r, s.wait))
        else if (s.edit) fs.writeFileSync(s.edit[0], s.edit[1])
        else if (s.send) {
          p.stdin.write(J({ jsonrpc: '2.0', ...s.send }) + '\n')
          let timer
          await Promise.race([until(s.send.id), new Promise((r) => { timer = setTimeout(() => { hung = true; r() }, DEADLINE - 2000) })])
          clearTimeout(timer)
          if (hung) break
        }
      }
      // #425 — stdout and stderr are two pipes: the answer can be read before the last stderr bytes of what the
      // section printed. `settle(err)` says the stderr this test looks at is all here (its last marker line has
      // arrived); wait for that, not for a line count, and give up at the deadline (the assertion then fails).
      if (settle && !hung) for (const end = Date.now() + DEADLINE - 2000; !settle(err) && Date.now() < end && p.exitCode === null;) await new Promise((r) => setTimeout(r, 25))
      const lines = out.split('\n').filter(Boolean)
      p.kill('SIGKILL')
      resolve({ hung, answers, lines, err })
    })()
  })
}
const resolveCall = (id, cwd, value = '8px') => ({ send: { id, method: 'tools/call', params: { name: 'dna_resolve', arguments: { cwd, value } } } })

// ── 1. end to end ──
{
  const tmp = project('async-lookup', "module.exports = { theme: { width: async () => ({ 4: '16px' }), spacing: ({ theme }) => ({ a: theme('width.4') }) } }\n")
  const s = run(tmp, 'start')
  expect(!s.hung && /⚠ theme-section-not-read: tailwind\.config\.cjs theme\.spacing — theme\.spacing is a function — it looks up theme\.width, which is an async function, which dna does not call/.test(s.out), `[1] dna start names the async key by its path (got:\n${s.out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 2. end to end ──
{
  const failingCfg = "module.exports = { theme: { boxShadow: () => { throw new Error('x') }, spacing: { 1: '4px' } } }\n"
  const plainCfg = "module.exports = { theme: { spacing: { 1: '4px' } } }\n"
  const tmp = project('key-fails', failingCfg)
  const s = run(tmp, 'start')
  const LINE = /⚠ theme-key-fails: tailwind\.config\.cjs theme\.boxShadow — theme\.boxShadow is a function — it threw \(x\): Tailwind's own build fails on it/g
  expect(!s.hung && count(s.out, LINE) === 1 && !/theme section\(s\) skipped/.test(s.out) && /^ {2}spacingScale: \[4\]$/m.test(idOf(tmp)), `[2] dna start names it once, skips nothing, and reads spacing (got:\n${s.out})`)
  const theme = doctorTheme(tmp)
  expect(theme?.status === 'warn' && /theme\.boxShadow \(theme-key-fails\)/.test(theme.detail) && theme.themeKeysFailing?.[0]?.section === 'theme.boxShadow' && !theme.themeSectionsNotRead, `[2] dna doctor warns, naming the key (got ${J(theme)})`)
  // what dna reads is unchanged: check and resolve print what they print for the same theme without the key
  const plain = project('key-fails-plain', plainCfg)
  run(plain, 'start')
  fs.copyFileSync(path.join(tmp, '.dna', 'identity.yaml'), path.join(plain, '.dna', 'identity.yaml'))
  const norm = (t, dir) => t.split(dir).join('<root>')
  for (const args of [['check', '--audit'], ['resolve', '4px']]) {
    const a = run(tmp, ...args), b = run(plain, ...args)
    expect(norm(a.out, tmp) === norm(b.out, plain) && a.code === b.code, `[2] dna ${args.join(' ')} is the same as without the failing key (got:\n${a.out}\n---\n${b.out})`)
  }
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(plain, { recursive: true, force: true })
}

// ── 4. the carried-forward line lists only the sections that feed the carried axes ──
{
  const tmp = project('carried', "module.exports = { theme: { spacing: { a: '12px' }, colors: { ink: '#111111' } } }\n")
  run(tmp, 'start')
  expect(/^ {2}spacingScale: \[12\]$/m.test(idOf(tmp)), '[4] setup: spacing [12]')
  fs.writeFileSync(path.join(tmp, 'tailwind.config.cjs'), "module.exports = { theme: { spacing: ({ colors }) => ({ a: colors.x }), colors: ({ colors }) => ({ ink: colors.x }) } }\n")
  const f = run(tmp, 'start', '--force')
  const line = f.out.split('\n').find((l) => l.startsWith('  ⚠ carried forward, not re-verified')) ?? ''
  expect(/— tailwind\.config\.cjs theme\.spacing could not be read/.test(line) && !/theme\.colors/.test(line) && /theme-section-not-read: tailwind\.config\.cjs theme\.colors/.test(f.out), `[4] the carried line names theme.spacing and not theme.colors, which is still named on its own line (got:\n${f.out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 5. section functions run where dna can stop them ──
{
  const LOOP = "module.exports = { theme: { spacing: () => Promise.resolve().then(() => { for (;;) {} }), fontSize: { body: '16px' } } }\n"
  const tmp = project('loop', LOOP)
  const NAMED = /theme-section-not-read: tailwind\.config\.cjs theme\.spacing — theme\.spacing is a function — it returned an object that is not a plain one/
  const s = run(tmp, 'start')
  expect(!s.hung && s.code === 0 && NAMED.test(s.out) && /^ {4}body: /m.test(idOf(tmp)), `[5] a section whose Promise continuation loops: dna start finishes and names it (got hung=${s.hung}:\n${s.out})`)
  for (const args of [['start', '--force'], ['check', '--audit'], ['resolve', '8px'], ['doctor', '--json']]) {
    const r = run(tmp, ...args)
    expect(!r.hung && /it returned an object that is not a plain one/.test(r.out), `[5] ...dna ${args.join(' ')} finishes and names it (hung: ${r.hung})`)
  }
  const m = await mcpSession(tmp, [resolveCall(1, tmp), { send: { id: 2, method: 'tools/list', params: {} } }])
  expect(!m.hung && /it returned an object that is not a plain one/.test(J(m.answers.get(1)?.m)) && m.answers.get(2)?.m.result?.tools?.length, `[5] ...dna mcp answers dna_resolve, naming it, and then tools/list (hung: ${m.hung})`)
  // a plain wrapper around an async function that loops after its first await
  fs.writeFileSync(path.join(tmp, 'tailwind.config.cjs'), "const f = async () => { await null; for (;;) {} }\nmodule.exports = { theme: { spacing: () => f(), fontSize: { body: '16px' } } }\n")
  const w = run(tmp, 'start', '--force')
  expect(!w.hung && NAMED.test(w.out), `[5] a plain wrapper around a looping async function: dna start finishes (hung: ${w.hung})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // a timer a section starts does not outlive the evaluation, in `dna mcp` above all
  const tmp = project('timer', "module.exports = { theme: { spacing: () => { setInterval(() => process.stderr.write('tick\\n'), 20); return { a: '4px' } } } }\n")
  run(tmp, 'start')
  const m = await mcpSession(tmp, [resolveCall(1, tmp), { wait: 800 }, { send: { id: 2, method: 'tools/list', params: {} } }])
  const ticks = count(m.err, /tick/g)
  expect(!m.hung && m.answers.has(1) && ticks <= 1, `[5] a timer started by a section is not running in dna mcp after the call (got ${ticks} tick(s) in 800 ms)`)
  expect(m.lines.every((l) => { try { return JSON.parse(l).jsonrpc === '2.0' } catch { return false } }), '[5] ...and dna mcp stdout carries only protocol messages')
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // output: a section's console output goes where it went before (CLI stdout; MCP stderr);
  // the config's top-level output is printed once, not again by the worker's import
  const tmp = project('output', "console.log('from-top')\nmodule.exports = { theme: { spacing: () => { console.log('from-section'); return { a: '4px' } } } }\n")
  const s = run(tmp, 'start')
  expect(count(s.stdout, /from-top/g) === 1 && count(s.stdout, /from-section/g) === 1 && /^ {2}spacingScale: \[4\]$/m.test(idOf(tmp)), `[5] CLI: the top-level line once, the section's line once, on stdout (got:\n${s.out})`)
  const c = run(tmp, 'check', '--audit')
  expect(count(c.out, /from-section/g) === 1, `[5] ...one evaluation per command, though dna check builds the model several times (got ${count(c.out, /from-section/g)})`)
  const m = await mcpSession(tmp, [resolveCall(1, tmp, '4px')], { settle: (err) => /from-section/.test(err) })
  expect(m.answers.has(1) && /from-section/.test(m.err) && m.lines.every((l) => !/from-/.test(l)), `[5] dna mcp: the section's output is on stderr, never on the protocol stream (got stderr ${J(m.err.slice(0, 200))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // a plain theme starts no worker: its config is imported once (its top level prints once)
  const tmp = project('plain', "console.log('top-once')\nmodule.exports = { theme: { spacing: { a: '4px' } } }\n")
  const s = run(tmp, 'start')
  expect(count(s.stdout, /top-once/g) === 1 && themeFunctionPlan({ theme: { spacing: { a: '4px' } } }).calls === false, '[5] a plain theme: no worker, the config imported once')
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // a section that ends its thread (process.exit) no longer ends dna
  const tmp = project('exit', "module.exports = { theme: { spacing: () => process.exit(3), fontSize: { body: '16px' } } }\n")
  const s = run(tmp, 'start')
  expect(!s.hung && s.code === 0 && /theme\.spacing is a function — project code called process\.exit\(3\), which ended the worker dna evaluates theme functions in before they returned/.test(s.out) && /^ {4}body: /m.test(idOf(tmp)), `[5] a section that calls process.exit ends the worker, not dna, and is named (got:\n${s.out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // a getter that throws in what a section returned: the config does not load, as before
  const tmp = project('getter', "module.exports = { theme: { spacing: () => ({ a: '4px', get b() { throw new Error('getter-x') } }) } }\n")
  const s = run(tmp, 'start')
  expect(!s.hung && /⚠ config-load-error: tailwind\.config\.cjs — getter-x/.test(s.out), `[5] a throwing getter in a section's value is the same config-load-error it was (got:\n${s.out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // ESM syntax in a .js file with no "type": "module" (in memory on Node 18, #260), with a
  // relative import and import.meta: read the same through the worker
  const tmp = project('esm-js', null)
  fs.writeFileSync(path.join(tmp, 'sizes.mjs'), "export const width = { 4: '16px' }\n")
  fs.writeFileSync(path.join(tmp, 'tailwind.config.js'), "import { width } from './sizes.mjs'\nconst u = import.meta.url\nexport default { theme: { width, spacing: ({ theme }) => ({ a: theme('width.4'), b: u.startsWith('file:') ? '20px' : '1px' }) } }\n") // generic-ok: test fixture filename, matches model.mjs's tailwind.config.* discovery
  const s = run(tmp, 'start')
  expect(!s.hung && /^ {2}spacingScale: \[16, 20\]$/m.test(idOf(tmp)) && count(s.stderr, /To load an ES module/g) <= 1, `[5] an ESM-syntax .js config is evaluated in the worker as dna loaded it (got:\n${s.out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
if (process.features?.typescript) {
  const tmp = project('ts', "const gap: string = '12px'\nexport default { theme: { spacing: () => ({ a: gap }) } }\n", 'tailwind.config.ts') // generic-ok: test fixture filename, matches model.mjs's tailwind.config.* discovery
  const s = run(tmp, 'start')
  expect(!s.hung && /^ {2}spacingScale: \[12\]$/m.test(idOf(tmp)) && count(s.stderr, /ExperimentalWarning/g) <= 1, `[5] a .ts config on a Node that strips types: evaluated in the worker, any warning printed once (got:\n${s.out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
} else console.log(`  - [5] .ts config: this Node (${process.version}) does not import TypeScript; not exercised`)
{
  // dna mcp re-evaluates an edited config (a new config object) — #278's re-read
  const tmp = project('mcp-edit', "module.exports = { theme: { spacing: () => Promise.resolve({ a: '4px' }) } }\n")
  run(tmp, 'start')
  const file = path.join(tmp, 'tailwind.config.cjs')
  const m = await mcpSession(tmp, [resolveCall(1, tmp), { edit: [file, "module.exports = { theme: { spacing: () => ({ a: '4px' }) } }\n"] }, { wait: 50 }, resolveCall(2, tmp)])
  expect(/theme-section-not-read/.test(J(m.answers.get(1)?.m)) && m.answers.has(2) && !/theme-section-not-read/.test(J(m.answers.get(2)?.m)), `[5] dna mcp: an edited config is evaluated again (got ${J(m.answers.get(2)?.m)?.slice(0, 300)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // the two wall-clock limits, at module level, in a child with a deadline
  const tmp = project('limits', null)
  const script = (cfg, limits) => `
    import { evaluateThemeSections } from ${J(ISOLATE_URL)}
    import { mergeThemeExtend } from ${J(MODEL_URL)}
    const file = ${J(path.join(tmp, 'tailwind.config.cjs'))}
    const fs = await import('node:fs'); fs.writeFileSync(file, ${J(cfg)})
    const ns = await import(file)
    const t0 = Date.now()
    const r = await evaluateThemeSections(ns.default, mergeThemeExtend, { file, namespace: ns, ...${J(limits)} })
    console.log(JSON.stringify({ ms: Date.now() - t0, unread: r.unread, theme: r.theme }))`
  const child = (cfg, limits) => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script(cfg, limits)], { cwd: tmp, encoding: 'utf8', timeout: DEADLINE })
    try { return { hung: r.error?.code === 'ETIMEDOUT', ...JSON.parse(r.stdout.trim().split('\n').pop()) } } catch { return { hung: r.error?.code === 'ETIMEDOUT', raw: r.stdout + r.stderr } }
  }
  // the import, in the worker only, never finishes
  const imp = child("if (!require('node:worker_threads').isMainThread) { for (;;) {} }\nmodule.exports = { theme: { spacing: () => ({ a: '4px' }), fontSize: { b: '16px' } } }\n", { importLimitMs: 500 })
  expect(!imp.hung && imp.ms < 5000 && /theme\.spacing is a function — dna evaluates theme functions in a worker that imports the config again, and that import did not finish within 0\.5 s; the worker was stopped/.test(J(imp.unread)) && J(imp.theme?.fontSize) === '{"b":"16px"}', `[5] the import limit stops the worker and names the section (got ${J(imp)})`)
  // the evaluation as a whole outlasts its limit (each call is under the 2 s stop)
  const ev = child("module.exports = { theme: { spacing: () => { const t = Date.now(); while (Date.now() - t < 1500) {} return { a: '4px' } } } }\n", { evaluateLimitMs: 300 })
  expect(!ev.hung && ev.ms < 1400 && /evaluating the theme's functions did not finish within 0\.3 s, and the worker dna ran them in was stopped/.test(J(ev.unread)), `[5] the evaluation limit stops the worker and names the section (got ${J(ev)})`)
  // the file changes between dna's import and the worker's
  const changed = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { evaluateThemeSections, fileHash } from ${J(ISOLATE_URL)}
    import { mergeThemeExtend } from ${J(MODEL_URL)}
    import fs from 'node:fs'
    const file = ${J(path.join(tmp, 'tailwind.config.cjs'))}
    fs.writeFileSync(file, "module.exports = { theme: { spacing: () => ({ a: '4px' }) } }\\n")
    const hash = fileHash(file)
    const ns = await import(file)
    fs.writeFileSync(file, "module.exports = { theme: { spacing: () => ({ a: '8px' }) } }\\n")
    const r = await evaluateThemeSections(ns.default, mergeThemeExtend, { file, namespace: ns, hash })
    console.log(JSON.stringify(r.unread))`], { cwd: tmp, encoding: 'utf8', timeout: DEADLINE })
  expect(/the config file changed while dna was reading it/.test(changed.stdout), `[5] a config edited between the two imports is named, not read from the other bytes (got ${changed.stdout}${changed.stderr})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── review round 1 (F1-F3) ──────────────────────────────────────────────────────
{
  // F1 — everything a section prints arrives, in order, before the worker is ended
  const N = 3000
  const tmp = project('many-lines', `module.exports = { theme: { spacing: () => { for (let i = 0; i < ${N}; i++) { console.log('out-' + i); console.error('err-' + i) } return { a: '4px' } } } }\n`)
  const inOrder = (text, prefix) => { const got = text.split('\n').filter((l) => l.startsWith(prefix)); return got.length === N && got.every((l, i) => l === `${prefix}${i}`) }
  const s = run(tmp, 'start')
  expect(!s.hung && inOrder(s.stdout, 'out-') && inOrder(s.stderr, 'err-') && /^ {2}spacingScale: \[4\]$/m.test(idOf(tmp)), `[F1] CLI: all ${N} stdout and ${N} stderr lines of a section, in order (got ${count(s.stdout, /^out-/gm)} / ${count(s.stderr, /^err-/gm)})`)
  // (#425: waits for the last marker lines of both streams, so the assertion never depends on when the pipe is read; it still demands every line, in order)
  const m = await mcpSession(tmp, [resolveCall(1, tmp, '4px')], { settle: (err) => err.includes(`\nout-${N - 1}\n`) && err.includes(`\nerr-${N - 1}\n`) })
  expect(!m.hung && m.answers.has(1) && inOrder(m.err, 'out-') && inOrder(m.err, 'err-') && m.lines.every((l) => !/^(out|err)-/.test(l)), `[F1] dna mcp: all of both on stderr, in order, none on the protocol stream (got ${count(m.err, /^out-/gm)} / ${count(m.err, /^err-/gm)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // F2 — under a V8 / process option the worker still starts and the section is read
  const tmp = project('v8-flag', "module.exports = { theme: { spacing: () => ({ a: '4px' }) } }\n")
  for (const flag of ['--max-old-space-size=512', '--stack-size=2000']) {
    fs.rmSync(path.join(tmp, '.dna'), { recursive: true, force: true })
    const r = spawnSync(process.execPath, [flag, DNA_BIN, 'start'], { cwd: tmp, encoding: 'utf8', timeout: DEADLINE })
    expect(r.error?.code !== 'ETIMEDOUT' && /^ {2}spacingScale: \[4\]$/m.test(idOf(tmp)) && !/theme-section-not-read/.test(r.stdout + r.stderr), `[F2] node ${flag} dna start reads the function section (got:\n${r.stdout}${r.stderr})`)
  }
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // F3 — deeply nested values are read (through the worker), never named as an exit or an import failure
  const tmp = project('deep', null)
  for (const depth of [2500, 6000]) {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { evaluateThemeSections } from ${J(ISOLATE_URL)}
      import { mergeThemeExtend } from ${J(MODEL_URL)}
      import fs from 'node:fs'
      const file = ${J(path.join(tmp, 'tailwind.config.cjs'))}
      fs.writeFileSync(file, "const nest = (n) => { let v = '#123456'; for (let i = 0; i < n; i++) v = { x: v }; return v }\\nmodule.exports = { theme: { colors: () => ({ deep: nest(${depth}) }) } }\\n")
      const ns = await import(file)
      const r = await evaluateThemeSections(ns.default, mergeThemeExtend, { file, namespace: ns })
      let v = r.theme.colors?.deep, n = 0
      while (v && typeof v === 'object') { v = v.x; n++ }
      console.log(JSON.stringify({ unread: r.unread, n, leaf: v }))`], { cwd: tmp, encoding: 'utf8', timeout: DEADLINE })
    let got = null
    try { got = JSON.parse(r.stdout.trim().split('\n').pop()) } catch { /* reported below */ }
    expect(got && !got.unread.length && got.n === depth && got.leaf === '#123456', `[F3] a value nested ${depth} levels deep is read as it was in-thread (got ${J(got) ?? r.stdout + r.stderr})`)
  }
  fs.rmSync(tmp, { recursive: true, force: true })
}

if (failures) { console.log(`\n✗ theme-section-leftovers: ${failures} failure(s).`); process.exit(1) }
console.log('\n✓ theme-section-leftovers: the #277 leftovers are fixed, and section functions run where dna can stop them.')
