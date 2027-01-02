#!/usr/bin/env node
/**
 * Issue #2: a Tailwind 3 project with a class `prefix` (`tw-p-4`). Before it, every prefixed class
 * was dropped: a file full of them printed "nothing to check" and exited 0.
 *
 * The main check is a pair of twins: one project, written once with no prefix and once with `tw-`.
 * Every command (`start`, `check` staged, in the pre-commit hook, `--audit`, `--json`, `--fix`,
 * `--only=cn`, `similar`, `doctor`, MCP `dna_check`) must say the same of both, and every class it
 * prints or writes must carry the prefix. Tailwind and tailwind-merge are small stand-ins written
 * here, so it runs offline; the last part asks a real Tailwind 3 when npm's cache has one.
 * Then: where the prefix is read from, what is never run, and what is never a prefix.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { stripClassPrefix, splitClassToken } from '../core/class-names.mjs'
import { readClass } from '../core/dialect-tailwind.mjs'
import { readerOpts } from '../core/resolvers.mjs'
import { DETAIL } from '../core/fact.mjs'
import { staticPrefixSetting, resolveClassPrefix, classPrefixWithoutModel, loadTokenConfig } from '../core/source-tailwind-config.mjs'
import { buildModel, themeConfigSkips } from '../core/model.mjs'
import { utilityOf, withClassPrefix, setClassPrefix } from '../core/similar-evidence.mjs'
import { startSession } from './fixtures/mcp-stdio-session.mjs'
import { fullDocument } from './mcp-full-document.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
const TW_CONFIG = 'tailwind.config.js' // generic-ok: test fixture file name
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-tailwind-prefix-')))
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))

let failures = 0
const check = async (name, fn) => {
  try { await fn(); console.log(`  ✓ ${name}`) } catch (e) { failures++; console.log(`  ✗ ${name}\n      ${String(e.message).split('\n').slice(0, 30).join('\n      ')}`) }
}
const write = (dir, files) => {
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text) }
  return dir
}
let n = 0
const project = (files) => write(path.join(tmp, `p${n++}`), files)
const env = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }
const run = (cwd, cmd, args) => new Promise((resolve) => execFile(cmd, args, { cwd, env, maxBuffer: 1 << 26 }, (e, stdout, stderr) => resolve({ code: e ? e.code : 0, stdout, stderr, out: stdout + stderr })))
const dna = (cwd, ...args) => run(cwd, process.execPath, [BIN, ...args])

console.log('\nTailwind 3 class prefix (#2)')

// ── one class ────────────────────────────────────────────────────────────────
await check('[class] the prefix comes off where Tailwind 3.4 reads it', () => {
  for (const [body, prefix, want] of [
    ['tw-p-2', 'tw-', 'p-2'], ['-tw-mt-2', 'tw-', '-mt-2'], ['tw--mt-2', 'tw-', '-mt-2'], ['p-2', 'tw-', null], ['-mt-2', 'tw-', null],
    ['twp-2', 'tw', 'p-2'], ['tw-mt-2', 'tw', '-mt-2'], ['-twmt-2', 'tw', null], ['p-2', '', 'p-2'],
    ['.*+(p-2', '.*+(', 'p-2'], ['xxxxp-2', '.*+(', null], ['$&-p-2', '$&-', 'p-2'],
  ]) assert.equal(stripClassPrefix(body, prefix), want, `${body} with ${prefix}`)
})
const labelOf = (f) => f[DETAIL].item?.raw ?? f[DETAIL].asks?.raw
await check('[class] variants, !, - and modifiers: read as the bare twin, labelled as written', () => {
  const bare = (c, pre) => { const f = readClass(c, { file: 'a', line: 1 }, pre ? { classPrefix: pre } : {}); return f }
  const value = (f) => f && JSON.parse(JSON.stringify(f, (k, v) => (k === 'raw' ? undefined : v)))
  for (const [twin, written, pre] of [
    ['text-[11px]', 'tw-text-[11px]', 'tw-'], ['hover:-mt-2', 'hover:-tw-mt-2', 'tw-'], ['!p-2', '!tw-p-2', 'tw-'], ['hover:!-mt-2', 'hover:!-tw-mt-2', 'tw-'],
    ['md:text-[11px]', 'md:tw-text-[11px]', 'tw-'], ['hover:bg-red-500/50', 'hover:tw-bg-red-500/50', 'tw-'], ['bg-[#2f79da]/[.3]', 'tw-bg-[#2f79da]/[.3]', 'tw-'],
    ['data-[state=open]:p-[13px]', 'data-[state=open]:tw-p-[13px]', 'tw-'], ['rounded-[5px]', 'tw-rounded-[5px]', 'tw-'], ['text-sm', 'twtext-sm', 'tw'], ['-mt-[3px]', 'tw-mt-[3px]', 'tw'],
  ]) {
    const a = bare(twin), b = bare(written, pre)
    assert.ok(a && b, `${written} is read`)
    assert.equal(JSON.stringify(value(b)), JSON.stringify(value(a)), written)
    assert.equal(labelOf(b), written.replace(/\/\d+$/, ''), `${written} keeps its label`)
  }
  for (const c of ['text-[11px]', '-mt-2', 'tw-custom-thing', 'tw-', 'tw-!p-2', '[mask-type:alpha]']) assert.equal(bare(c, 'tw-'), null, `${c} is no utility of a tw- project`)
  assert.equal(JSON.stringify(Object.keys(readerOpts({ classPrefix: undefined }))), JSON.stringify(Object.keys(readerOpts({}))), 'no prefix: the reader settings are what they were')
})
await check('[class] a split token is put back together as written', () => {
  for (const c of ['hover:!-tw-mt-2', 'tw-p-2!', 'md:tw-bg-primry/50', 'tw--mt-2', '[mask-type:alpha]']) { const s = splitClassToken(c, 'tw-'); assert.equal(s.lead + s.base + s.trail, c) }
  assert.equal(splitClassToken('hover:-tw-mt-2', 'tw-').base, 'mt-2')
  assert.equal(splitClassToken('p-2', 'tw-'), null)
})
await check('[similar] the prefix belongs to one run only', () => {
  withClassPrefix(() => { setClassPrefix('tw-'); assert.equal(utilityOf('hover:tw-bg-x'), 'bg-x'); assert.equal(utilityOf('card-base'), 'card-base') })
  assert.equal(utilityOf('tw-bg-x'), 'tw-bg-x')
})

// ── the twins ────────────────────────────────────────────────────────────────
// stand-ins for tailwindcss 3 (its class names carry the config's prefix, after variants and `!`) and
// tailwind-merge (which knows no prefix unless it is configured with one)
const TAILWIND = {
  'node_modules/tailwindcss/package.json': JSON.stringify({ name: 'tailwindcss', version: '3.4.17' }),
  'node_modules/tailwindcss/resolveConfig.js': 'module.exports = (c) => c\n',
  'node_modules/tailwindcss/lib/lib/load-config.js': 'exports.loadConfig = (p) => require(p)\n',
  'node_modules/tailwindcss/lib/lib/setupContextUtils.js': `const ALL = { 'text-sm': 'font-size: 14px', 'text-lg': 'font-size: 18px', 'text-heading': 'font-size: 24px', 'bg-primary': 'background-color: #123456', 'bg-brand': 'background-color: var(--brand)', 'p-2': 'padding: 8px', 'p-4': 'padding: 16px', '-mt-2': 'margin-top: -8px', 'mt-2': 'margin-top: 8px', 'rounded-md': 'border-radius: 6px' }
exports.createContext = (config) => {
  const P = config.prefix || ''
  const named = (k) => (k[0] === '-' ? '-' + P + k.slice(1) : P + k)
  const all = new Map(Object.entries(ALL).map(([k, v]) => [named(k), v]))
  const css = (c) => {
    let b = c.split(/:(?![^[]*\\])/).pop().replace(/^!/, '')
    if (all.has(b)) return all.get(b)
    if (b.startsWith(P + 'bg-[')) return 'background-color: ' + b.slice(P.length + 4, b.indexOf(']'))
    if (b.startsWith(P + 'p-[')) return 'padding: ' + b.slice(P.length + 3, -1)
    return null
  }
  return { css, getClassList: () => [...all.keys()], getClassOrder: (cs) => cs.map((c) => [c, BigInt([...all.keys()].indexOf(c.split(':').pop()))]) }
}
`,
  'node_modules/tailwindcss/lib/lib/generateRules.js': `exports.generateRules = (set, ctx) => [...set].flatMap((c) => { const d = ctx.css(c); return d ? [[{}, { toString: () => '.x { ' + d + ' }' }]] : [] })\n`,
}
const MERGE = {
  'node_modules/tailwind-merge/package.json': JSON.stringify({ name: 'tailwind-merge', version: '2.6.0', main: 'index.js' }),
  'node_modules/tailwind-merge/index.js': `exports.twMerge = (s) => {
  const out = [], seen = new Set()
  for (const t of String(s).split(/\\s+/).filter(Boolean).reverse()) {
    const g = /^(?:p-|mt-|text-(?:sm|lg|heading)$)/.exec(t)?.[0].split('-')[0]
    if (g && seen.has(g)) continue
    if (g) seen.add(g)
    out.unshift(t)
  }
  return out.join(' ')
}
`,
}
const card = (p, name) => `export const ${name} = () => (
  <div className="${p}rounded-md ${p}border ${p}bg-white ${p}p-4 ${p}shadow-sm">
    <h3 className="${p}text-lg ${p}font-semibold ${p}text-gray-900">Title</h3>
    <p className="${p}mt-2 ${p}text-sm ${p}text-gray-500 hover:${p}underline">Body</p>
    <button className="${p}mt-4 ${p}rounded-md ${p}bg-blue-600 ${p}px-3 ${p}py-1 ${p}text-white">Go</button>
  </div>
)
`
// layout classes only: two of these are no copy of each other, which dna can tell only from the bare names
const stack = (p, name) => `export const ${name} = () => (
  <div className="${p}flex ${p}flex-col ${p}gap-4 ${p}items-center ${p}justify-between">
    <div className="${p}flex ${p}flex-row ${p}gap-2"><i>a</i><i>b</i></div>
    <div className="${p}grid ${p}grid-cols-2 ${p}gap-2"><i>a</i><i>b</i></div>
  </div>
)
`
const BAD = (p) => `export const Z = () => (
  <div className="${p}text-[11px] ${p}p-[13px] ${p}bg-[#ff00aa] hover:${p}bg-red-500">
    <i className="md:${p}text-[11px] !${p}p-[13px] hover:-${p}mt-[7px] ${p}bg-[#ff00aa]/50">a</i>
    <b className="${p}text-heding ${p}p-2 ${p}p-4">b</b>
    <u className="${p}bg-[#2f79da]">c</u>
    <s className="tw-custom-card">d</s>
  </div>
)
`
async function twin(p) {
  const files = {
    'package.json': JSON.stringify({ name: 'twin', private: true, devDependencies: { tailwindcss: '^3.4.0' } }),
    [TW_CONFIG]: `module.exports = { ${p ? `prefix: '${p}', ` : ''}content: ['./app/**/*.tsx'], theme: { extend: { colors: { brand: 'var(--brand)' }, fontSize: { heading: '24px' } } } }\n`,
    'ds-lint.config.json': JSON.stringify({ includePaths: ['app'], tokenSources: ['app/**/*.css', 'tailwind.config.*'], inventory: { dirs: ['app/components'] }, cn: { module: 'cn.mjs' } }, null, 2),
    'cn.mjs': `export const cn = (...a) => { if (!a.every((t) => t.startsWith('${p}text-'))) return ''; const o = []; for (const t of a.reverse()) { const k = /heading|xs/.test(t) ? 's' : 'c'; if (!o.some((x) => x.k === k)) o.unshift({ k, t }) } return o.map((x) => x.t).join(' ') }\n`,
    'app/a.css': `@tailwind utilities;\n:root { --brand: #2f79da; }\n.x { @apply ${p}p-4; }\n`,
    'app/components/Card.tsx': card(p, 'Card'), 'app/components/Stack.tsx': stack(p, 'Stack'),
    ...TAILWIND,
  }
  for (let i = 0; i < 12; i++) files[`app/C${i}.tsx`] = `export const C${i} = () => <div className="${p}text-[12px] ${p}p-4 ${p}rounded-md ${p}text-sm">x</div>\n`
  const dir = write(path.join(tmp, p ? 'prefixed' : 'plain', 'app'), files)
  fs.mkdirSync(path.join(dir, 'node_modules/.bin'))
  fs.symlinkSync(BIN, path.join(dir, 'node_modules/.bin/dna')) // what the installed hook runs
  const git = (...a) => run(dir, 'git', a)
  const at = {}
  await git('init', '-q')
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules\n')
  at.start = await dna(dir, 'start', '--yes')
  await git('add', '-A'); await git('commit', '-qm', 'a')
  at.record = await dna(dir, 'check', '--audit', '--record', '--only=lint')
  at.identity = { out: fs.readFileSync(path.join(dir, '.dna/identity.yaml'), 'utf8') }
  at.usage = { out: fs.readFileSync(path.join(dir, '.dna/usage.json'), 'utf8') }
  at.cn = await dna(dir, 'check', '--only=cn')
  at.doctor = await dna(dir, 'doctor')
  await git('add', '-A'); await git('commit', '-qm', 'b')
  // a cn() module would answer the conflict question; the stand-in tailwind-merge does from here on
  write(dir, { 'app/Z.tsx': BAD(p), 'app/Copy.tsx': card(p, 'Copy'), 'app/Stack2.tsx': stack(p, 'Stack2'), 'ds-lint.config.json': JSON.stringify({ includePaths: ['app'], tokenSources: ['app/**/*.css', 'tailwind.config.*'], inventory: { dirs: ['app/components'] } }, null, 2), ...MERGE })
  await git('add', '-A')
  at.diff = await dna(dir, 'check', '--only=lint')
  at.staged = await dna(dir, 'check', '--staged', '--only=lint')
  at.audit = await dna(dir, 'check', '--audit', '--only=lint')
  at.json = await dna(dir, 'check', '--json', '--only=lint')
  at.similar = await dna(dir, 'similar')
  const session = await startSession(dir)
  try { at.mcp = { out: JSON.stringify(await fullDocument(async (a) => { const r = await session.call('dna_check', a); if (!r.payload) throw new Error(`dna_check: ${JSON.stringify(r)}`); return { content: [{ text: JSON.stringify(r.payload) }] } }, {}), null, 1) } } finally { await session.close?.() }
  at.noexec = await dna(dir, 'check', '--only=lint', '--no-exec-config')
  at.hookInstall = await dna(dir, 'hook', 'install')
  at.hook = await run(dir, 'git', ['commit', '-qm', 'c'])
  at.fix = await dna(dir, 'check', '--fix', '--only=lint')
  at.fixWrite = await dna(dir, 'check', '--fix', '--yes', '--only=lint')
  at.fixed = { out: fs.readFileSync(path.join(dir, 'app/Z.tsx'), 'utf8') }
  write(dir, { 'ds-lint.config.json': JSON.stringify({ engine: 'old', includePaths: ['app'], tokenSources: ['app/**/*.css', 'tailwind.config.*'] }, null, 2) })
  at.oldEngine = await dna(dir, 'check', '--audit', '--only=lint')
  return { dir, at }
}
const [plain, prefixed] = await Promise.all([twin(''), twin('tw-')])
// the same text, once the prefix and the two directories' names are taken out; `tw-custom-card` is in both
const norm = (t, { dir }) => t.replaceAll(dir, 'DIR').replaceAll('tw-', '').replace(/\b\d{4}-\d\d-\d\d(?:T[\d:.]+Z)?/g, 'DATE').replace(/"(?:runId|at|durationMs)": ?[^,\n]+/g, '"-"').replace(/\b[0-9a-f]{7,64}\b/g, 'HASH').replace(/\b\d+(?:\.\d+)?m?s\b/g, 'TIME')
for (const step of Object.keys(plain.at)) await check(`[twin] ${step}: the same as without a prefix`, () => {
  assert.equal(prefixed.at[step].code, plain.at[step].code, `exit codes\n${prefixed.at[step].out}`)
  assert.equal(norm(prefixed.at[step].out, prefixed), norm(plain.at[step].out, plain))
})
await check('[twin] the plain twin is not empty: findings, a fix, a clone, a suggestion, a contradiction', () => {
  assert.equal(plain.at.diff.code, 1)
  for (const re of [/text-\[11px\]/, /did you mean text-heading/, /contradicting-utilities/, /bg-\[#ff00aa\]/]) assert.match(plain.at.diff.out, re)
  assert.match(plain.at.fixed.out, /bg-brand/)
  assert.match(plain.at.similar.out, /Copy\.tsx/)
  assert.doesNotMatch(plain.at.similar.out, /app\/Stack2\.tsx:2\s+\d+% match/)
  assert.match(plain.at.cn.out, /pair\(s\) verified/)
  assert.equal(plain.at.hook.code, 1)
  assert.match(plain.at.usage.out, /"12px"/)
})
await check('[twin] every class printed and written keeps the prefix', () => {
  for (const step of ['diff', 'staged', 'audit', 'json', 'mcp', 'hook', 'noexec', 'oldEngine']) {
    const text = prefixed.at[step].out
    for (const c of ['tw-text-[11px]', 'tw-p-[13px]', 'tw-bg-[#ff00aa]', 'md:tw-text-[11px]', '!tw-p-[13px]', 'hover:-tw-mt-[7px]']) assert.ok(text.includes(c), `${step} names ${c}\n${text}`)
    assert.doesNotMatch(text, /(?<!tw-)(?:text-\[11px\]|p-\[13px\]|bg-\[#ff00aa\]|mt-\[7px\])/, step)
  }
  assert.match(prefixed.at.diff.out, /tw-text-heding → did you mean tw-text-heading\?/)
  assert.match(prefixed.at.diff.out, /tw-p-2 tw-p-4/)
  assert.match(prefixed.at.fixed.out, /"tw-bg-brand"/)
  assert.doesNotMatch(prefixed.at.cn.out, /(?<!tw-)text-heading/)
  assert.match(prefixed.at.start.out, /built-in Tailwind size utility: tw-text-lg/)
})
await check('[custom] a bare class and a custom prefixed class are no findings in a prefixed project', async () => {
  write(prefixed.dir, { 'app/Bare.tsx': 'export const Bare = () => <div className="text-[11px] p-[13px] bg-[#ff00aa] -mt-[7px] tw-custom-thing tw-card text-heding p-2 p-4">x</div>\n' })
  await run(prefixed.dir, 'git', ['add', 'app/Bare.tsx'])
  const r = await dna(prefixed.dir, 'check', '--json', '--only=lint', '--files=app/Bare.tsx')
  const doc = JSON.parse(r.stdout)
  assert.ok(Array.isArray(doc.findings), r.out.slice(0, 400))
  assert.deepEqual(doc.findings.filter((f) => f.file === 'app/Bare.tsx'), [])
})
await check('[custom] a prefixed class a stylesheet defines is no typo', async () => {
  write(prefixed.dir, { 'app/D.tsx': 'export const D = () => <div className="md:tw-text-headng hover:tw-text-head-ing">x</div>\n' })
  const typos = async () => { await run(prefixed.dir, 'git', ['add', 'app']); return JSON.parse((await dna(prefixed.dir, 'check', '--json', '--only=lint', '--files=app/D.tsx')).stdout).findings.filter((f) => f.file === 'app/D.tsx').map((f) => f.value.split(' ')[0]) }
  assert.deepEqual((await typos()).sort(), ['hover:tw-text-head-ing', 'md:tw-text-headng'])
  write(prefixed.dir, { 'app/def.css': '.tw-text-headng { color: inherit }\n@utility tw-text-head-* { color: inherit }\n' })
  assert.deepEqual(await typos(), [])
})
await check('[merge] with a prefix, cn() is not said to merge classes dna cannot know it merges', async () => {
  write(prefixed.dir, { 'app/M.tsx': "import { cn } from './cn'\nexport const M = () => <div className={cn('tw-p-2 tw-p-4')}>x</div>\n" })
  await run(prefixed.dir, 'git', ['add', 'app/M.tsx'])
  assert.match((await dna(prefixed.dir, 'check', '--only=lint')).out, /app\/M\.tsx:2\s+tw-p-2 tw-p-4 → both set padding: which one applies depends on whether cn\(\) merges/)
})

// ── where the prefix is read from ────────────────────────────────────────────
await check('[static] a plain string in the exported object is read, a computed one is named', () => {
  const read = (text, file = TW_CONFIG) => staticPrefixSetting(ts, file, text)
  for (const [text, file] of [
    ["module.exports = { prefix: 'tw-' }"], ["export default { 'prefix': \"tw-\" }"], ['export default { prefix: `tw-` } satisfies Config', 'tailwind.config.ts'], // generic-ok: test fixture file name
    ["const config = { prefix: 'tw-' } as Config\nexport default config", 'tailwind.config.ts'], // generic-ok: test fixture file name
    ["const PREFIX = 'tw-'\nmodule.exports = { prefix: PREFIX }"], ["const prefix = 'tw-'\nexport default { prefix }"], ["const base = { prefix: 'tw-' }\nmodule.exports = { ...base, content: [] }"],
    ["const base = { prefix: 'no-' }\nmodule.exports = { ...base, prefix: 'tw-' }"], ["module.exports = { ...require('./base'), prefix: 'tw-' }"], ["module.exports = exports = { prefix: 'tw-' }"],
  ]) assert.deepEqual(read(text, file), { value: 'tw-' }, text)
  for (const [text, want] of [
    ["const a = { prefix: 'tw-' }, b = a\nexport { b as default }", 'tw-'], ["exports.default = { prefix: 'tw-' }", 'tw-'], ["module.exports.default = { prefix: 'tw-' }", 'tw-'],
    ["module.exports = { presets: [{ prefix: 'no-' }, { prefix: 'tw-' }] }", 'tw-'], ["const base = { prefix: 'tw-' }\nmodule.exports = { presets: [base, {}] }", 'tw-'], ["module.exports = { prefix: 'tw-', presets: [require('./base')] }", 'tw-'],
    ["const k = 'prefix'\nmodule.exports = { [k]: 'tw-' }", 'tw-'], ["module.exports = { [require('./k')]: 1, prefix: 'tw-' }", 'tw-'],
    ["const c = { prefix: 'tw-', plugins: [] }\nc.content = []\nif (process.env.P) c.plugins.push(f)\nmodule.exports = c", 'tw-'], ["const presets = [{ prefix: 'tw-' }]\nmodule.exports = { presets, plugins: [] }\nmodule.exports.content = []", 'tw-'],
  ]) assert.deepEqual(read(text), { value: want }, text)
  for (const text of [
    "module.exports = { prefix: process.env.P }", "module.exports = { prefix: 'tw' + '-' }", "module.exports = { get prefix() { return 'tw-' } }", "module.exports = { prefix() { return 'tw-' } }", "let p = 'tw-'\nmodule.exports = { prefix: p }",
    "module.exports = { prefix: 'tw-', ...require('./base') }", "const base = require('./base')\nmodule.exports = { prefix: 'tw-', ...base }", "const k = f()\nmodule.exports = { prefix: 'tw-', [k]: 1 }",
    "const c = {}\nc.prefix = 'tw-'\nmodule.exports = c", "const c = {}\nc['prefix'] = 'tw-'\nmodule.exports = c", "const c = {}\nif (process.env.P) { c.prefix = 'tw-' }\nmodule.exports = c", "const c = {}\nmodule.exports = c\nObject.assign(c, { prefix: 'tw-' })",
    "const c = {}, d = c\nd.prefix = 'tw-'\nmodule.exports = c", "const c = { prefix: 'tw-' }\ndelete c.prefix\nmodule.exports = c", "const c = { prefix: 'tw-' }\nfor (const k of keys) c[k] = 1\nmodule.exports = c", "const c = {}\nObject.defineProperty(c, 'prefix', { value: 'tw-' })\nmodule.exports = c",
    "let c = {}\nc = { prefix: 'tw-' }\nmodule.exports = c", "module.exports = {}\nmodule.exports.prefix = 'tw-'", "exports.prefix = 'tw-'", "if (process.env.P) module.exports = { prefix: 'tw-' }\nelse module.exports = {}",
    "module.exports = withUI({ prefix: 'tw-' })", "module.exports = Object.assign({}, base, { prefix: 'tw-' })", "module.exports = process.env.P ? { prefix: 'tw-' } : {}", "module.exports = { ...(process.env.P && { prefix: 'tw-' }) }",
    "module.exports = (() => ({ prefix: 'tw-' }))()", "function make() { return { prefix: 'tw-' } }\nmodule.exports = make()", "module.exports = { presets: [{ prefix: 'tw-' }, require('./base')] }", 'const a = b, b = a\nmodule.exports = { prefix: a }',
  ]) assert.ok(read(text)?.why, `not read: ${text}`)
  for (const text of ['module.exports = { content: [] }', "module.exports = { plugins: [ui({ prefix: 'ui-' })] }", "// prefix: 'tw-'\nmodule.exports = {}", 'module.exports = { prefix: undefined }', 'module.exports = { prefix: null }', "module.exports = { prefix: undefined, presets: [{ prefix: 'tw-' }] }", "const base = { content: [] }\nmodule.exports = { ...base, presets: [] }", "module.exports = { theme: { prefix: 'ui-' } }"]) assert.deepEqual(read(text), { none: true }, `sets none: ${text}`)
  for (const text of ["module.exports = { ...require('./base') } // prefix", "module.exports = require('./base') // prefix", "module.exports = withUI({ content: [] }, { prefix: 'ui-' })", "module.exports = { presets: [require('./base')] } // prefix", "module.exports = { prefix: 'tw-'", 'const a = { ...b }, b = { ...a }\nmodule.exports = a', "const other = { prefix: 'tw-' }"]) assert.deepEqual(read(text), { unseen: true }, `cannot tell: ${text}`)
  assert.deepEqual(read("module.exports = { prefix: '' }"), { value: '' })
  for (const text of ["module.exports = withUI({ prefix: '', content: [] })", "const config = { prefix: '', content: [] }\nmodule.exports = withUI(config)", "const config = { prefix: '' }\nlog(config)\nmodule.exports = config"]) assert.deepEqual(read(text), { unseen: true }, `an empty prefix in a wrapper is no prefix to warn about: ${text}`)
  assert.deepEqual(read("const config = { prefix: 'tw-' }\nexport default config\nexport type C = typeof config", 'tailwind.config.ts'), { value: 'tw-' }) // generic-ok: test fixture file name
})
// what Node gives for the same file, read as Tailwind 3 reads it: the first of the config and its presets, the
// last one first, that has the key
const nodeSays = (text) => {
  const module = { exports: {} }
  new Function('module', 'exports', 'process', text)(module, module.exports, { env: { P: '1' } })
  const read = (c) => (c && typeof c === 'object' ? ('prefix' in c ? [c.prefix] : [...(c.presets ?? [])].reverse().map(read).find(Boolean)) : undefined)
  return read(module.exports.default ?? module.exports)?.[0] ?? ''
}
const agrees = (text) => {
  const r = staticPrefixSetting(ts, TW_CONFIG, text)
  if (r.value !== undefined || r.none) assert.equal(r.value ?? '', nodeSays(text), `${JSON.stringify(r)} for\n${text}`)
  return r
}
await check('[static] a config changed after it is written is never read as it was written', () => {
  for (const was of ['content: []', "prefix: 'a-'"]) for (const text of [
    `const c = (module.exports = { ${was} })\nc.prefix = 'tw-'`, `function add(c) { c.prefix = 'tw-' }\nconst c = { ${was} }\nadd(c)\nmodule.exports = c`, `const a = { ${was} }\nlet b = a\nb.prefix = 'tw-'\nmodule.exports = a`,
    `module.exports = { ${was} }\nmodule['exports'].prefix = 'tw-'`, `module.exports = { ${was} }\nconst m = module\nm.exports.prefix = 'tw-'`, `const { exports: e } = module\ne.prefix = 'tw-'`, `module.exports = { ${was} }\nObject.assign(module.exports, { prefix: 'tw-' })`,
    `const c = { ${was} }\nReflect.set(c, 'prefix', 'tw-')\nmodule.exports = c`, `const c = { ${was} }\nObject.defineProperties(c, { prefix: { value: 'tw-' } })\nmodule.exports = c`, `const c = { ${was} }\nconst { assign } = Object\nassign(c, { prefix: 'tw-' })\nmodule.exports = c`,
    `const c = { ${was} };\n({ x: c.prefix } = { x: 'tw-' })\nmodule.exports = c`, `const c = { ${was} }\nfor (c.prefix of ['tw-']);\nmodule.exports = c`, `const c = { ${was} };\n[c].forEach((x) => { x.prefix = 'tw-' })\nmodule.exports = c`, `const c = { ${was} }\nconst h = { c }\nh.c.prefix = 'tw-'\nmodule.exports = c`,
    `const c = { ${was} }\nlet k = 'prefix'\ndelete c[k]\nmodule.exports = c`, `const c = { ${was} }\n{ const c = { prefix: 'tw-' }\nmodule.exports = c }`, `var a = { ${was}, ...b }\nvar b = { prefix: 'tw-' }\nmodule.exports = a`, `const c = { ${was} }\nmodule.exports = c\nmodule.exports = { default: { prefix: 'tw-' } }`,
  ]) { const r = agrees(text); assert.ok(r.why || r.unseen, `${JSON.stringify(r)} for\n${text}`) }
  for (const text of [
    "const presets = []\npresets.push({ prefix: 'tw-' })\nmodule.exports = { presets }", "const c = { presets: [] }\nconst p = c.presets\np.push({ prefix: 'tw-' })\nmodule.exports = c", "const c = { presets: [] }\nc.presets.push({ prefix: 'tw-' })\nmodule.exports = c",
    "const presets = [{}]\npresets[0] = { prefix: 'tw-' }\nmodule.exports = { presets }", "const presets = [{}]\npresets['0'] = { prefix: 'tw-' }\nmodule.exports = { presets }", "const c = { presets: [{}] }\nc.presets[0].prefix = 'tw-'\nmodule.exports = c", "const c = { presets: [{ prefix: 'tw-' }] }\nc.presets.length = 0\nmodule.exports = c", "const presets = [{ prefix: 'tw-' }]\npresets.length = 0\nmodule.exports = { presets }",
  ]) { const r = agrees(text); assert.ok(r.why || r.unseen, `${JSON.stringify(r)} for\n${text}`) }
  // the plain ways to set it later are named, not left as "cannot tell"
  for (const text of ["const c = (module.exports = {})\nc.prefix = 'tw-'", "function add(c) { c.prefix = 'tw-' }\nconst c = {}\nadd(c)\nmodule.exports = c", "const presets = []\npresets.push({ prefix: 'tw-' })\nmodule.exports = { presets }", "const c = {}\nObject.assign(c, { prefix: 'tw-' })\nmodule.exports = c"]) assert.ok(staticPrefixSetting(ts, TW_CONFIG, text).why, text)
})
await check('[static] 6,000 generated configs: a plain answer is always what Node gives', () => {
  let seed = Number(process.env.DNA_PREFIX_SEED) || 7
  const pick = (list) => list[(seed = (seed * 48271) % 2147483647) % list.length]
  let plain = 0
  for (let i = 0; i < 6000; i++) {
    const obj = (names, depth = 0) => `{ ${Array.from({ length: seed % 4 }, () => pick([() => "prefix: 'tw-'", () => "prefix: 'b-'", () => 'prefix: P', () => "prefix: ''", () => 'prefix: undefined', () => 'content: []', () => 'presets: []', () => "theme: { prefix: 'x' }", () => `...${pick(names)}`, () => `presets: [${depth < 2 ? obj(names, depth + 1) : '{}'}, ${pick(names)}]`, () => 'presets: list', () => "['prefix']: 'c-'", () => `...(process.env.P ? ${pick(names)} : {})`])()).join(', ')} }`
    const change = () => pick(["a.prefix = 'z-'", "b['prefix'] = 'z-'", 'a.content = []', 'delete b.prefix', "Object.assign(a, { prefix: 'z-' })", "list.push({ prefix: 'z-' })", 'b.presets = [a]', "let d = a; d.prefix = 'z-'", "module.exports.prefix = 'z-'", 'module.exports.theme = {}', "if (process.env.P) b = { prefix: 'z-' }", '', '', '', '', ''])
    const text = `const P = 'p-'\nconst z = ${obj(['{}'])}\nconst list = [${obj(['z'])}]\n${pick(['const', 'let', 'var'])} a = ${obj(['z', '{}'])}\n${change()}\nlet b = ${obj(['a', 'z'])}\n${change()}\n${pick(['module.exports = ', 'module.exports = exports = ', 'exports.default = ', 'const e = module.exports = '])}${pick(['a', 'b', obj(['a', 'b', 'z'])])}\n${change()}`
    try { nodeSays(text) } catch { continue } // a config that throws loads nowhere
    const r = agrees(text)
    if (r.value !== undefined || r.none) plain++
  }
  assert.ok(plain > 400, `${plain} plain answers`)
})
await check('[security] a config written to be slow is read in a moment', () => {
  const chain = (link, n) => ["const a0 = { x: 1 }", ...Array.from({ length: n }, (_, i) => `const a${i + 1} = ${link(`a${i}`)}`), `// prefix\nmodule.exports = a${n}`].join('\n')
  for (const text of [chain((a) => `{ ...${a}, ...${a} }`, 120), chain((a) => `f(${a}, ${a})`, 120), chain((a) => `Object.assign(${a}, ${a})`, 120), chain((a) => `q ? ${a} : ${a}`, 120), chain((a) => `{ presets: [${a}, ${a}] }`, 120), chain((a) => `() => { return ${a}; return ${a} }`, 120), chain((a) => `[${a}, ${a}]`, 120),
    `const c = {}, a = 1\n${'c.f('.repeat(120)}{ presets: [${'{},'.repeat(1e5)}] }${')'.repeat(120)}\nmodule.exports = c // prefix`, `let c = {}\n${'c = '.repeat(120)}{ ${'a,'.repeat(1e5)} }\nmodule.exports = c // prefix`,
    `const p = [${'{},'.repeat(4e4)}]\nmodule.exports = { presets: [${'{ presets: p },'.repeat(4e4)}] } // prefix`, `const c = {}\n${'c.a = 1\n'.repeat(4e4)}${'c.presets.push({})\n'.repeat(2e4)}module.exports = { ...c, presets: [${'c,'.repeat(4e4)}] } // prefix`,
    `const a0 = {}\n${Array.from({ length: 400 }, (_, i) => `const a${i + 1} = a${i}\na${i + 1}.prefix = ''`).join('\n')}\nmodule.exports = a400`]) {
    const t0 = Date.now()
    staticPrefixSetting(ts, TW_CONFIG, text)
    assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms: ${text.slice(0, 60)}`)
  }
})
const TW3 = JSON.stringify({ devDependencies: { tailwindcss: '^3.4.0' } })
const TW4 = JSON.stringify({ devDependencies: { tailwindcss: '^4.1.0' } })
const COMPONENTS = (prefix) => JSON.stringify({ tailwind: { prefix } })
const resolved = async (files, load = false) => {
  const root = project(files)
  return resolveClassPrefix(root, load ? await loadTokenConfig([path.join(root, TW_CONFIG)], root, { announce: false }) : null, Object.keys(files).map((f) => path.join(root, f)))
}
await check('[order] the loaded config, then its source, then components.json', async () => {
  const both = { 'package.json': TW3, 'components.json': COMPONENTS('ui-') }
  assert.equal((await resolved({ ...both, [TW_CONFIG]: "module.exports = { prefix: 'tw' + '-' }" }, true)).prefix, 'tw-', 'a loaded config may compute it')
  assert.equal((await resolved({ ...both, [TW_CONFIG]: "module.exports = { presets: [{ prefix: 'tw-' }] }" }, true)).prefix, 'tw-', 'a preset sets it')
  assert.equal((await resolved({ ...both, [TW_CONFIG]: "module.exports = { prefix: 'tw-' }" })).prefix, 'tw-', 'its source')
  assert.equal((await resolved({ ...both, [TW_CONFIG]: "module.exports = { prefix: '' }" })).prefix, '', 'an empty prefix is an answer')
  for (const load of [true, false]) for (const plain of ['module.exports = {}', 'module.exports = { prefix: undefined, content: [] }', 'module.exports = { prefix: null }']) assert.deepEqual(await resolved({ ...both, [TW_CONFIG]: plain }, load), { prefix: '', problem: null }, `a config that sets none is an answer: ${plain}, loaded: ${load}`)
  assert.equal((await resolved({ ...both, [TW_CONFIG]: "module.exports = { presets: [{ prefix: 'no-' }, { prefix: 'tw-' }] }" }, true)).prefix, 'tw-', 'the last preset')
  for (const load of [true, false]) {
    assert.equal((await resolved({ ...both, [TW_CONFIG]: "exports.default = { prefix: 'tw-' }" }, load)).prefix, 'tw-', `exports.default, as Tailwind takes it, loaded: ${load}`)
    assert.equal((await resolved({ ...both, [TW_CONFIG]: "module.exports = { prefix: undefined, presets: [{ prefix: 'tw-' }] }" }, load)).prefix, '', `the config's own key decides, loaded: ${load}`)
  }
  assert.equal((await resolved({ ...both, [TW_CONFIG]: "module.exports = { presets: [{ prefix: 'tw-' }, { prefix: undefined }] }" }, true)).prefix, '', 'the last preset that has the key decides')
  const inItself = project({ 'package.json': TW3, [TW_CONFIG]: 'const p = {}; p.presets = Array(50).fill(p); module.exports = p' })
  assert.deepEqual(await resolveClassPrefix(inItself, await loadTokenConfig([path.join(inItself, TW_CONFIG)], inItself, { announce: false })), { prefix: '', problem: null })
  const handed = { 'package.json': TW3, [TW_CONFIG]: "const add = require('./add')\nconst c = { content: [] }\nadd(c, 'prefix')\nmodule.exports = c", 'add.js': "module.exports = (c, k) => { c[k] = 'tw-' }" }
  const root = project(handed)
  assert.equal((await classPrefixWithoutModel(root, { configs: [path.join(root, TW_CONFIG)], files: [] })).prefix, 'tw-', '`dna similar` loads a config that names a prefix its source cannot tell')
  assert.equal((await resolved({ ...both, [TW_CONFIG]: 'module.exports = { presets: [() => ({})] }' }, true)).prefix, 'ui-', 'a preset dna does not call cannot tell')
  assert.equal((await resolved({ ...both, [TW_CONFIG]: "module.exports = { ...require('./base') }" })).prefix, 'ui-', 'a source that cannot tell')
  assert.equal((await resolved(both)).prefix, 'ui-', 'components.json alone')
  assert.equal((await resolved({ 'package.json': TW3, [TW_CONFIG]: "module.exports = { prefix: 'tw' }" })).prefix, 'tw', 'without a hyphen, from the config')
  assert.equal((await resolved({ 'package.json': TW3, 'components.json': COMPONENTS('tw') })).prefix, '', 'without a hyphen, never from components.json')
  assert.equal((await resolved({ [TW_CONFIG]: "module.exports = { prefix: 'tw-' }" })).prefix, 'tw-', 'no package.json')
})
await check('[tailwind 4] its prefix is a variant: no class prefix, whatever the files say', async () => {
  for (const files of [{ 'package.json': TW4 }, { 'node_modules/tailwindcss/package.json': JSON.stringify({ version: '4.1.0' }) }]) {
    assert.deepEqual(await resolved({ ...files, 'components.json': COMPONENTS('tw-'), [TW_CONFIG]: "module.exports = { prefix: 'tw' }" }), { prefix: '', problem: null })
  }
  const config = { [TW_CONFIG]: "module.exports = { prefix: 'tw' }" }
  for (const [name, files] of Object.entries({
    'a Tailwind 4 build package': { 'package.json': JSON.stringify({ devDependencies: { '@tailwindcss/vite': '^4.0.0' } }) },
    'an import': { 'app/a.css': '@import "tailwindcss";' }, 'an import with a prefix': { 'app/a.css': "@import 'tailwindcss' prefix(tw);" }, 'the theme import': { 'app/a.css': '@layer theme;\n@import "tailwindcss/theme.css" layer(theme);' },
  })) assert.deepEqual(await resolved({ ...files, ...config }), { prefix: '', problem: null }, name)
  for (const css of ['@tailwind base;', '@import "tailwindcss/base";']) assert.equal((await resolved({ 'app/a.css': css, ...config })).prefix, 'tw', `Tailwind 3: ${css}`)
  for (const files of [{}, { 'app/a.css': '/* @import "tailwindcss"; */ @tailwind utilities;' }, { 'app/a.css': '@import "tailwindcss";', 'app/b.css': '@tailwind base;' }]) {
    const r = await resolved({ ...files, ...config })
    assert.equal(r.prefix, '')
    assert.match(r.problem.detail, /could not tell whether the project uses Tailwind 3 \(twp-4\) or Tailwind 4 \(tw:p-4\)/)
    assert.doesNotMatch(r.problem.detail + r.fix, /plain string/)
  }
  const f = readClass('tw:hover:p-[13px]', { file: 'a', line: 1 }, {})
  assert.equal(labelOf(f), 'tw:hover:p-[13px]')
})
await check('[security] hostile prefixes: plain text only, named and not used, never printed', async () => {
  for (const bad of ['a b', '\u001b[31m', 'x\u202e-', 'x'.repeat(65)]) {
    const r = await resolved({ 'package.json': TW3, [TW_CONFIG]: `module.exports = { prefix: ${JSON.stringify(bad)} }` })
    assert.equal(r.prefix, '')
    assert.equal(r.problem?.reason, 'class-prefix-not-read')
    assert.ok(!r.problem.detail.includes(bad), r.problem.detail)
    assert.equal((await resolved({ 'package.json': TW3, 'components.json': COMPONENTS(`${bad}-`) })).prefix, '')
  }
  const re = '(a+)+$-'
  assert.equal((await resolved({ 'package.json': TW3, [TW_CONFIG]: `module.exports = { prefix: '${re}' }` })).prefix, re)
  const t0 = Date.now()
  for (let i = 0; i < 1e5; i++) stripClassPrefix(`${'a'.repeat(60)}!`, re)
  assert.ok(Date.now() - t0 < 2000)
  assert.match((await resolved({ 'package.json': TW3, [TW_CONFIG]: "module.exports = { get prefix() { throw new Error('x') } }" }, true)).problem.detail, /reading it throws/)
  assert.match((await resolved({ 'package.json': TW3, [TW_CONFIG]: 'module.exports = { prefix: 7 }' }, true)).problem.detail, /a number, not a string/)
})
await check('[security] components.json: not through a link out of the repository, not over the cap, not JSON', async () => {
  const outside = write(path.join(tmp, 'outside'), { 'c.json': COMPONENTS('tw-') })
  const root = project({ 'package.json': TW3, '.git/HEAD': '' })
  fs.symlinkSync(path.join(outside, 'c.json'), path.join(root, 'components.json'))
  assert.equal((await resolveClassPrefix(root, null)).prefix, '')
  assert.equal((await resolved({ 'package.json': TW3, 'components.json': COMPONENTS('tw-') + ' '.repeat(4 * 1024 * 1024) })).prefix, '')
  for (const text of ['{', 'null', '[]', '{"tailwind":null}', '{"tailwind":{"prefix":7}}']) assert.equal((await resolved({ 'package.json': TW3, 'components.json': text })).prefix, '', text)
  if (process.platform !== 'win32') {
    const fifo = project({ 'package.json': TW3 })
    if (spawnSync('mkfifo', [path.join(fifo, 'components.json')]).status === 0) assert.equal((await resolveClassPrefix(fifo, null)).prefix, '')
  }
})

// ── --no-exec-config ─────────────────────────────────────────────────────────
const noExec = async (config, more = {}) => {
  const root = project({
    'package.json': TW3, 'ds-lint.config.json': JSON.stringify({ includePaths: ['app'], tokenSources: ['app/**/*.css', 'tailwind.config.*'], inventory: { dirs: ['app/components'] } }),
    '.dna/identity.yaml': 'scales:\n  type:\n    body: { value: "12", from: code }\n  spacing: 4\n', 'app/a.css': '@tailwind utilities;\n', 'app/components/A.tsx': card('tw-', 'A'),
    'app/Z.tsx': 'export const Z = () => <div className="tw-text-[11px]">x</div>\n', [TW_CONFIG]: `require('fs').writeFileSync(require('path').join(__dirname, 'RAN'), '')\n${config}\n`, ...more,
  })
  let mcp = null
  const session = await startSession(root, { serverArgs: ['--no-exec-config'] })
  try { mcp = (await session.call('dna_similar', { audit: true })).payload } finally { await session.close?.() }
  const [lint, json, doctor, similar] = await Promise.all([dna(root, 'check', '--audit', '--only=lint', '--no-exec-config'), dna(root, 'check', '--audit', '--only=lint', '--json', '--no-exec-config'), dna(root, 'doctor', '--no-exec-config'), dna(root, 'similar', '--audit', '--no-exec-config')])
  return { root, lint, json, doctor, similar, mcp, ran: fs.existsSync(path.join(root, 'RAN')) }
}
await check('[no-exec] a plain string is read without running the config', async () => {
  const r = await noExec("module.exports = { prefix: 'tw-' }")
  assert.equal(r.ran, false)
  assert.match(r.lint.out, /tw-text-\[11px\]/)
  assert.doesNotMatch(r.lint.out + r.doctor.out + r.similar.out, /class-prefix-not-read/)
})
await check('[no-exec] a computed prefix is a ⚠ line in check, doctor and similar, and in --json', async () => {
  const r = await noExec("module.exports = { prefix: process.env.P || 'tw-' }")
  assert.equal(r.ran, false)
  for (const [k, text] of [['check', r.lint.out], ['similar', r.similar.out]]) assert.match(text, /⚠ class-prefix-not-read: tailwind\.config\.js prefix . the config sets a class prefix and dna could not read it: it is not a plain string/, k)
  assert.match(r.doctor.out, /prefix was not read \(class-prefix-not-read\)/)
  assert.equal(r.mcp?.classPrefixNotRead?.reason, 'class-prefix-not-read', `dna_similar: ${JSON.stringify(r.mcp)?.slice(0, 400)}`)
  assert.ok(JSON.parse(r.json.stdout).skipped?.configLoad?.some((s) => s.reason === 'class-prefix-not-read') || /class-prefix-not-read/.test(r.json.stdout))
  assert.match(r.lint.out, /nothing to check .*class prefix not read/)
})
await check('[no-exec] components.json answers for a computed prefix, and the ⚠ stays', async () => {
  const r = await noExec('module.exports = { prefix: process.env.P }', { 'components.json': COMPONENTS('tw-') })
  assert.match(r.lint.out, /tw-text-\[11px\]/)
  assert.match(r.lint.out, /classes are read with the prefix "tw-" of components\.json/)
})
await check('[no-exec] no prefix in the config: no line', async () => {
  const r = await noExec("module.exports = { ...require('./base'), plugins: [require('ui')({ prefix: 'ui-' })] }")
  assert.doesNotMatch(r.lint.out + r.doctor.out + r.similar.out, /prefix/)
  assert.ok(r.mcp && !('classPrefixNotRead' in r.mcp))
})
await check('[model] no prefix: nothing on the model; one not read is in the account every command prints', async () => {
  const cfg = { includePaths: ['app'], tokenSources: ['tailwind.config.*'] } // generic-ok: a token-source pattern in a test config
  const none = await buildModel(cfg, project({ 'package.json': TW3, [TW_CONFIG]: 'module.exports = {}' }))
  assert.ok(!('classPrefix' in none) && !('classPrefixNotRead' in none))
  const bad = await buildModel(cfg, project({ 'package.json': TW3, [TW_CONFIG]: 'module.exports = { prefix: () => "tw-" }' }))
  assert.deepEqual(themeConfigSkips(bad).map((s) => [s.section, s.reason]), [['prefix', 'class-prefix-not-read']])
})

// ── a real Tailwind 3 ────────────────────────────────────────────────────────
{
  const dir = write(path.join(tmp, 'real'), { 'package.json': JSON.stringify({ name: 'real', private: true }) })
  const e = { ...process.env }
  for (const k of Object.keys(e)) if (k.toLowerCase() === 'npm_config_dry_run') delete e[k]
  const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', '--no-package-lock', '--loglevel=error', 'tailwindcss@3.4.17', 'tailwind-merge@2.6.0'], { cwd: dir, encoding: 'utf8', timeout: 90_000, env: e })
  if (r.error || r.status !== 0) console.log('  - skipped: real Tailwind 3: not installable offline from the npm cache')
  else await check('[real] Tailwind 3.4: a typo, a contradiction and no false finding, with the prefix', async () => {
    write(dir, {
      'ds-lint.config.json': JSON.stringify({ engine: 'old', includePaths: ['app'], tokenSources: ['tailwind.config.*'] }), '.dna/identity.yaml': 'scales:\n  spacing: 4\n',
      [TW_CONFIG]: "module.exports = { prefix: 'tw-', content: ['./app/**/*.tsx'], theme: { extend: { fontSize: { heading: '24px' } } } }\n",
      'app/A.tsx': 'export const A = () => <div className="tw-text-heding hover:-tw-mt-2 tw-mt-2 -tw-mx-2 !tw-pt-2 md:tw-bg-red-500/50 [mask-type:alpha] tw-custom-card p-2 p-4 text-heding"><b className="tw-pl-4 tw-pl-2 md:-tw-mt-2">x</b></div>\n',
    })
    const found = JSON.parse((await dna(dir, 'check', '--audit', '--only=lint', '--json')).stdout).findings.filter((f) => /utility|utilities/.test(f.rule)).map((f) => f.value)
    assert.equal(found.length, 2, JSON.stringify(found))
    assert.match(found[0], /^tw-text-heding → did you mean tw-text-heading\?/)
    assert.match(found[1], /^tw-pl-4 tw-pl-2 → both set padding-left/)
  })
}

console.log(failures ? `\n✗ tailwind-prefix: ${failures} check(s) failed` : '\n✓ tailwind-prefix: all checks passed')
process.exit(failures ? 1 : 0)
