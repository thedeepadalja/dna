#!/usr/bin/env node
/**
 * Issue #5: the class props of a component are read like `className`.
 *   [name]     `*ClassName` and the `classAttributes` names: every rule, `unknown-utility` included
 *   [class]    `*Class`: design values and `--fix`, never `unknown-utility`
 *   [domain]   a prop holding a value of the domain (`assetClass="residential"`): no finding, no note
 *   [unread]   what is not read in them is named
 *   [config]   a malformed `classAttributes` is refused when the config is loaded
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readClassAttributes } from '../core/class-names.mjs'
import { withProjectTypescript } from '../core/ts-capability.mjs'
import { JSTS_FILE_READER } from '../core/reader-jsts.mjs'
import { loadConfig, ConfigInvalidError } from '../core/lint.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-class-props-')))
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))
let failures = 0
const check = async (name, fn) => {
  try { await fn(); console.log(`  ✓ ${name}`) } catch (e) { failures++; console.log(`  ✗ ${name}\n      ${String(e.message).split('\n').slice(0, 30).join('\n      ')}`) }
}
const DIALECTS = { read: () => true, reads: () => false, unread: () => null }
const CONFIG = ['ds-lint', 'config', 'json'].join('.')
// a Tailwind 4 that knows a few names, for unknown-utility
const TAILWIND = {
  'package.json': JSON.stringify({ name: 'fixture', private: true, devDependencies: { tailwindcss: '*' } }),
  'node_modules/tailwindcss/package.json': JSON.stringify({ name: 'tailwindcss', version: '4.1.0', main: 'lib.js', style: 'index.css' }),
  'node_modules/tailwindcss/index.css': '',
  'node_modules/tailwindcss/lib.js': `const KNOWN = { 'text-sm': 'font-size: 14px', 'p-2': 'padding: 8px', 'text-heading': 'font-size: 24px' }
exports.__unstable__loadDesignSystem = async (css, { base, loadStylesheet }) => {
  for (const m of css.matchAll(/@import\\s+["']([^"']+)["']/g)) await loadStylesheet(m[1], base)
  return { getClassList: () => Object.keys(KNOWN).map((n) => [n, { modifiers: [] }]), candidatesToCss: (cs) => cs.map((c) => (KNOWN[c] ? '.x { ' + KNOWN[c] + ' }' : null)), getClassOrder: (cs) => cs.map((c) => [c, 0n]) }
}
`,
}
const CSS = '@import "tailwindcss";\n@theme { --spacing-a: 4px; --spacing-b: 8px; --spacing-c: 12px; --text-xs: 12px; --text-sm: 14px; --text-lg: 18px; --color-brand: #3b82f6; --radius-md: 8px; }\n'
const BASE = 'export const Base = () => <i className="p-[8px] m-[12px] text-[14px] rounded-[8px]">x</i>\n'
const ENGINES = ['old', 'learned']
const RULES = { 'unknown-utility': 'error', 'contradicting-utilities': 'off' }
const write = (dir, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text) } }
const dna = (dir, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8', maxBuffer: 2 ** 26 })
let n = 0
/** A project whose identity is from `BASE`, then given `source` as app/New.tsx. */
function project(engine, source, config = {}) {
  const dir = path.join(tmp, `p${n++}`)
  write(dir, { ...TAILWIND, 'app/theme.css': CSS, 'app/Base.tsx': BASE, [CONFIG]: JSON.stringify({ engine, includePaths: ['app'], tokenSources: ['app/**/*.css'], rules: RULES, ...config }) })
  const s = dna(dir, 'start', '--yes')
  assert.equal(s.status, 0, s.stdout + s.stderr)
  write(dir, { 'app/New.tsx': source })
  return dir
}
/** The findings of app/New.tsx as `line class` (sorted), the names unknown-utility reports, and what was not read. */
function read(dir) {
  const r = dna(dir, 'check', '--audit', '--json', '--only=lint')
  const doc = JSON.parse(r.stdout)
  const own = doc.findings.filter((f) => f.file === 'app/New.tsx')
  const of = (list) => [...new Set(list.map((f) => `${f.line} ${f.value.split(' ')[0]}`))].sort()
  assert.deepEqual((doc.rulesNotRun ?? []).map((x) => x.rule), [], r.stdout.slice(0, 2000))
  return { values: of(own.filter((f) => f.rule !== 'unknown-utility')), unknown: of(own.filter((f) => f.rule === 'unknown-utility')), unread: doc.unreadClassExpressions?.counts ?? null }
}
const jsx = (...lines) => `export const New = ({ on, x }) => <div>\n${lines.join('\n')}\n</div>\n`

console.log('\nclass props of a component (#5)')

await check('[name] *ClassName is read exactly like className: values, lines, helpers, unknown-utility', () => {
  const body = (attr) => jsx(`  <P ${attr}="text-[11px] p-[13px]" />`, '  <P', `    ${attr}={cn('m-[13px]', on && 'text-hedding')}`, '  />', `  <P ${attr}={\`text-[\${x}px] p-[5px]\`} />`, `  <P ${attr}={my('p-[3px]')} />`, `  <P ${attr}={(row) => (row ? 'p-[7px]' : 'residential')} />`)
  for (const engine of ENGINES) {
    const like = read(project(engine, body('className')))
    assert.deepEqual(like.values, ['2 p-[13px]', '2 text-[11px]', '4 m-[13px]', '6 p-[5px]', '8 p-[7px]'], engine)
    assert.deepEqual(like.unknown, ['4 text-hedding'])
    for (const attr of ['iconClassName', 'h1ClassName']) assert.deepEqual(read(project(engine, body(attr))), like, `${engine} ${attr}`)
    assert.deepEqual(read(project(engine, body('tw'), { classAttributes: ['tw'] })), like, `${engine} a listed name`)
    assert.deepEqual(read(project(engine, body('tw'))), { values: [], unknown: [], unread: null }, `${engine} a name nobody listed`)
  }
})
await check('[name] names of another form are not read', () => {
  const names = ['ClassName', 'IconClassName', 'icon-className', 'icon_ClassName', 'classNames', 'iconClassNames', 'classId', 'subclass', 'on:iconClass']
  assert.deepEqual(read(project('learned', jsx(...names.map((a) => `  <P ${a}="p-[13px]" />`)))), { values: [], unknown: [], unread: null })
})
await check('[class] *Class gives its design values and never an unknown utility, unless it is listed', () => {
  const body = jsx('  <P valueClass="text-[#467fd8]" />', '  <P', '    labelClass={cn("p-[13px] flex", on ? "rounded-[3px]" : "text-hedding")}', '  />', '  <P wrapperClass="md:hover:m-[13px]" innerClass={`-mt-[13px] ${x}`} />')
  for (const engine of ENGINES) {
    const values = ['2 text-[#467fd8]', '4 p-[13px]', '4 rounded-[3px]', '6 -mt-[13px]', '6 md:hover:m-[13px]']
    assert.deepEqual(read(project(engine, body)), { values, unknown: [], unread: null }, engine)
    assert.deepEqual(read(project(engine, body, { classAttributes: ['labelClass'] })), { values, unknown: ['4 text-hedding'], unread: null }, engine)
  }
})
await check('[class] the identity and the usage counts of `dna start` hold them too', () => {
  const dir = path.join(tmp, `p${n++}`)
  write(dir, { ...TAILWIND, 'app/theme.css': CSS, 'app/A.tsx': jsx('  <P iconClassName="p-[20px]" valueClass="text-[#467fd8]" tw="p-[28px]" assetClass="residential" />'), [CONFIG]: JSON.stringify({ engine: 'learned', includePaths: ['app'], tokenSources: ['app/**/*.css'], classAttributes: ['tw'] }) })
  assert.equal(dna(dir, 'start', '--yes').status, 0)
  const usage = fs.readFileSync(path.join(dir, '.dna/usage.json'), 'utf8')
  for (const held of ['20', '28', '#467fd8']) assert.ok(usage.includes(held), `${held}: ${usage}`)
})
await check('[class] a Tailwind class prefix is no part of the form', () => withProjectTypescript(tmp, () => {
  const held = (cls, classPrefix) => JSTS_FILE_READER.read('app/A.tsx', `<P valueClass="${cls}" />`, { classPrefix }, DIALECTS).classStrings.length
  assert.deepEqual([held('tw-p-4', 'tw-'), held('-tw-mt-4', 'tw-'), held('p-4', 'tw-'), held('tw-first', 'tw-'), held('tw-p-4')], [1, 1, 0, 0, 0])
}))
await check('[class] JSX passed in a class prop is read once, as the element it is', () => {
  const dir = project('learned', jsx('  <P iconClass={<i className="p-[13px]" />} rowClassName={() => <b className="m-[13px]">text-hedding</b>} />'))
  const own = JSON.parse(dna(dir, 'check', '--audit', '--json', '--only=lint').stdout).findings.filter((f) => f.file === 'app/New.tsx')
  assert.deepEqual(own.map((f) => f.value.split(' ')[0]).sort(), ['m-[13px]', 'p-[13px]'])
})
await check('[domain] a value of the domain gives no finding and no note, on both engines', () => {
  const body = jsx(
    '  <P assetClass="residential" taxClass="A" seatClass="first" classType="admin" />',
    '  <P taxClass="B" seatClass="economy" assetClass="real-estate" fareClass={x} vehicleClass={"suv"} />',
    '  <P seatClass={label("economy")} tierClass={`tier-${x}`} rowClass={"row-" + x} shipClass={{ a: "b" }} />',
    '  <P riskClass="a:b" gradeClass="!!" bondClass="AA+ (x" shapeClass="rounded" />',
    '  <P toneClass="text-heavy" lawClass="border-security" trainClass="to-london from-paris" />',
  )
  for (const engine of ENGINES) assert.deepEqual(read(project(engine, body)), { values: [], unknown: [], unread: null }, engine)
})
await check('[unread] an object, a class in pieces and an unknown helper are named', () => {
  const body = jsx('  <P iconClassName={{ root: "p-[13px]" }} tw={({ a: "x" })} />', '  <P pillClassName={on ? { root: "p-[13px]" } : "text-[11px]"} rowClassName={on && { "p-[13px]": my("p-[13px]") }} />', '  <P valueClass={{ root: "p-[13px]" }} labelClass={`bg-${x}`} boxClass={my("p-[13px]")} />', '  <P barClassName={{}} className="p-[8px]" />')
  const { values, unread } = read(project('learned', body, { classAttributes: ['tw'] }))
  assert.deepEqual(values.filter((v) => !v.endsWith('p-[8px]')), ['3 text-[11px]'])
  assert.deepEqual(unread, { 'a class joined to a ${…}': 1, 'an object in iconClassName': 1, 'an object in pillClassName': 1, 'an object in rowClassName': 1, 'an object in tw': 1, 'an object in valueClass': 1, 'unknown helper my': 1 })
  const doctor = dna(project('learned', body), 'doctor').stdout
  assert.match(doctor, /app\/New\.tsx:2 {2}an object in iconClassName/)
  assert.match(doctor, /an object of classes passed to a prop/)
})
await check('[fix] --fix rewrites an exact token in each of them as in className (colors only), and nothing else', () => {
  const before = jsx('  <P iconClassName="text-[#3b82f6] p-[8px]" valueClass={on ? "text-[#3b82f6]" : "flex"} />', '  <P tw="text-[#3b82f6]" other="text-[#3b82f6]" assetClass="residential" className="text-[#3b82f6] p-[8px]" />', '  <P valueClass="text-[#467fd8]" />')
  const after = before.replaceAll('text-[#3b82f6]', 'text-brand').replace('other="text-brand"', 'other="text-[#3b82f6]"')
  for (const engine of ENGINES) {
    const dir = project(engine, before, { classAttributes: ['tw'] })
    // the names --fix writes are asked of Tailwind: this one knows them
    write(dir, { 'node_modules/tailwindcss/lib.js': TAILWIND['node_modules/tailwindcss/lib.js'].replace('const KNOWN = {', "const KNOWN = { 'text-brand': 'color: #3b82f6', 'text-[#3b82f6]': 'color: #3b82f6',") })
    const r = dna(dir, 'check', '--audit', '--fix', '--yes', '--only=lint')
    assert.equal(fs.readFileSync(path.join(dir, 'app/New.tsx'), 'utf8'), after, `${engine}\n${r.stdout.split('check --fix').slice(1).join()}${r.stderr}`)
  }
})
await check('[config] a malformed classAttributes stops the run, names the entry and writes nothing', () => {
  for (const [value, said] of [['tw', /"classAttributes" is "tw", not a list/], [null, /is null, not a list/], [{}, /is \{\}, not a list/], [['tw', ''], /entry 2 is "", not an attribute name/], [[5], /entry 1 is 5/], [['a b'], /entry 1 is "a b"/], [[' tw'], /entry 1 is " tw"/], [[['tw']], /entry 1 is \["tw"\]/]]) {
    const dir = path.join(tmp, `p${n++}`)
    write(dir, { 'app/theme.css': CSS, [CONFIG]: JSON.stringify({ includePaths: ['app'], classAttributes: value }) })
    assert.throws(() => loadConfig(dir), (e) => e instanceof ConfigInvalidError && said.test(e.message), JSON.stringify(value))
    for (const cmd of [['start', '--yes'], ['check', '--audit']]) {
      const r = dna(dir, ...cmd)
      assert.equal(r.status, 1, `${cmd}: ${r.stdout}${r.stderr}`)
      assert.match(r.stderr, said)
      assert.doesNotMatch(r.stderr, /\n\s+at /)
    }
    assert.equal(fs.existsSync(path.join(dir, '.dna')), false)
    assert.match(dna(dir, 'doctor').stdout, /write "classAttributes" in .* as a list of JSX attribute names/)
  }
  // a long value, or many, is cut
  const dir = path.join(tmp, `p${n++}`)
  write(dir, { [CONFIG]: JSON.stringify({ classAttributes: Array(900).fill('a '.repeat(900)) }) })
  assert.throws(() => loadConfig(dir), (e) => e.message.length < 1000 && /; and 895 more\. /.test(e.message))
  assert.deepEqual(readClassAttributes({}), { names: [], problems: [] })
  assert.deepEqual(readClassAttributes({ classAttributes: ['tw', 'data-class', 'class:list', 'tw'] }), { names: ['tw', 'data-class', 'class:list'], problems: [] })
})

console.log(failures ? `\n✗ custom-class-props: ${failures} check(s) failed` : '\n✓ custom-class-props: all checks passed')
process.exit(failures ? 1 : 0)
