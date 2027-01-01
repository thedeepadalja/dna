#!/usr/bin/env node
/**
 * Issue #481 — class strings dna used to skip silently.
 *
 *   1. the one variant stripper (core/class-names.mjs `splitVariants`): every variant form —
 *      `data-[…]:`, `has-[…]:`, `aria-[…]:`, `supports-[…]:`, `[&_svg]:`, `group-hover/name:`,
 *      `peer-checked/name:`, `*:`, `**:`, `@md:`, `@[17.5rem]:`, `has-(--x):`, `2xl:` — with
 *      nested brackets and brackets holding spaces, quotes and colons; `splitClassToken` splits
 *      the same way;
 *   2. the class behind such a variant is read exactly as without it (every rule, `dna start`):
 *      `group-hover/item:bg-[#…]` gives the finding `hover:bg-[#…]` gives; `dark:` is unchanged;
 *      the plain zero utility keeps a bracketed variant;
 *   3. never silent: a class whose variants cannot be told from the class (an unbalanced
 *      bracket, an empty segment, a segment of no variant form) and a class joined to a `${…}`
 *      or a `+` are each counted once per expression in the "class expressions dna could not
 *      read" line, with its own label, and `dna doctor` lists them — an @apply too;
 *   4. `dna check --fix` keeps the variant chain byte for byte and asks Tailwind about the exact
 *      class (a stub Tailwind 3 that makes only the classes its config lists);
 *   5. a project without such classes: the splitter agrees with the old variant regex on every
 *      token, and nothing is counted.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runLint } from '../core/index.mjs'
import { classifyClass } from '../core/resolvers.mjs'
import { splitVariants, splitClassToken } from '../core/class-names.mjs'
import { activeTypescript, loadDefaultTypescript } from '../core/ts-capability.mjs'

await loadDefaultTypescript()

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const tmps = []
function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-variants-glued-'))
  tmps.push(root)
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  return root
}
async function quiet(fn) {
  const log = console.log, err = console.error
  console.log = () => {}; console.error = () => {}
  try { return await fn() } finally { console.log = log; console.error = err }
}
const dna = (root, args) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } })
const IDENTITY = 'palette:\n  brand: { value: "#2f79da", from: code, at: 2026-10-26 }\nscales:\n  spacing: { value: "4", from: code, at: 2026-10-26 }\n'
const BASE = { 'ds-lint.config.json': JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'] }), '.dna/identity.yaml': IDENTITY, 'app/tokens.css': ':root { --brand: #2f79da; }\n' }
const all = (ret) => [...ret.errors, ...ret.warnings]
const OLD_VARIANTS = /^(?:[a-z][a-z0-9-]*:)+/ // the variant regex before #481

console.log('\nvariants and glued classes (#481): every class string read, or counted as not read')
expect(!!activeTypescript().ts, 'typescript is available (the JS/TS cases need it)')

// ── 1. the splitter ─────────────────────────────────────────────────────────────
{
  const cases = [
    ['data-[state=open]:bg-accent', 'data-[state=open]:', 'bg-accent'],
    ['has-[>svg]:px-2.5', 'has-[>svg]:', 'px-2.5'],
    ['aria-[sort=ascending]:p-2', 'aria-[sort=ascending]:', 'p-2'],
    ['supports-[display:grid]:grid', 'supports-[display:grid]:', 'grid'],
    ['[&_svg]:size-4', '[&_svg]:', 'size-4'],
    ['group-hover/item:p-2', 'group-hover/item:', 'p-2'],
    ['peer-checked/toggle:p-2', 'peer-checked/toggle:', 'p-2'],
    ['group-[.is-open]/item:p-2', 'group-[.is-open]/item:', 'p-2'],
    // labels Tailwind 3.4 and 4.1 both make: an arbitrary one, an empty one (#481 review)
    ['group-hover/[x]:p-2', 'group-hover/[x]:', 'p-2'],
    ['peer-checked/[a_b]:p-2', 'peer-checked/[a_b]:', 'p-2'],
    ['group-[.x]/[y]:p-2', 'group-[.x]/[y]:', 'p-2'],
    ['group-hover/:p-2', 'group-hover/:', 'p-2'],
    ['group-hover/[]:p-2', 'group-hover/[]:', 'p-2'],
    // a `:` inside parentheses outside brackets does not split (the parenthesis depth)
    ['supports-(display:grid):grid', 'supports-(display:grid):', 'grid'],
    ['has-(:hover):p-2', 'has-(:hover):', 'p-2'],
    ['*:p-2', '*:', 'p-2'],
    ['**:p-2', '**:', 'p-2'],
    ['@md:p-2', '@md:', 'p-2'],
    ['@max-md/main:p-2', '@max-md/main:', 'p-2'],
    ['@[17.5rem]:p-2', '@[17.5rem]:', 'p-2'],
    ['has-(--x):p-2', 'has-(--x):', 'p-2'],
    ['2xl:p-2', '2xl:', 'p-2'],
    ['md:data-[state=open]:hover:p-2', 'md:data-[state=open]:hover:', 'p-2'],
    // nested brackets, and brackets holding colons, quotes and spaces
    ['[&_[cmdk-group-heading]]:py-1.5', '[&_[cmdk-group-heading]]:', 'py-1.5'],
    ['[&_[cmdk-group]:not([hidden])_~[cmdk-group]]:pt-0', '[&_[cmdk-group]:not([hidden])_~[cmdk-group]]:', 'pt-0'],
    ['[&:not(:first-child)]:mt-6', '[&:not(:first-child)]:', 'mt-6'],
    ['[&[data-x="a:]b"]]:p-2', '[&[data-x="a:]b"]]:', 'p-2'],
    ["[&[data-x='a b']]:p-2", "[&[data-x='a b']]:", 'p-2'],
    ['[&_p:has(a[href^="x:y"])]:p-2', '[&_p:has(a[href^="x:y"])]:', 'p-2'],
    // a `]` and a `:` inside quotes close nothing and split nothing
    ['content-["]:x"]', '', 'content-["]:x"]'],
    ["md:content-[']:x']", 'md:', "content-[']:x']"],
    // what the class itself is stays as written: `!`, a trailing `!`, a sign, a bracketed value with a colon
    ['md:!p-2', 'md:', '!p-2'],
    ['md:p-2!', 'md:', 'p-2!'],
    ['hover:-mt-2', 'hover:', '-mt-2'],
    ['md:[mask-type:alpha]', 'md:', '[mask-type:alpha]'],
    ['bg-[url(a:b)]', '', 'bg-[url(a:b)]'],
  ]
  const bad = cases.filter(([t, v, r]) => { const s = splitVariants(t); return s.problem !== null || s.variants !== v || s.rest !== r })
  expect(!bad.length, `every variant form is split into its variants (byte for byte) and the class (wrong: ${JSON.stringify(bad.map(([t]) => [t, splitVariants(t)]))})`)
  const tokenBad = cases.filter(([t, v]) => { const s = splitClassToken(t); return !s || s.variants !== v || s.lead + s.base + s.trail !== t })
  expect(!tokenBad.length, `splitClassToken (unknown-utility, contradicting-utilities, --fix) splits each the same way (wrong: ${JSON.stringify(tokenBad.map(([t]) => t))})`)
  const problems = [['hover::p-2', 'empty-segment'], [':p-2', 'empty-segment'], ['hover:', 'empty-segment'], ['data-[state=open:p-2', 'unbalanced'], ['[&_svg:p-2', 'unbalanced'], ['data-[x]]:p-2', 'unbalanced'], ['[&[data-x="a]:p-2', 'unbalanced'], ['!hover:p-2', 'unknown-form'], ['Hover:p-2', 'unknown-form'], ['data-[a]x[b]:p-2', 'unknown-form'], ['group-hover/[x]y:p-2', 'unknown-form'], ['group-hover/a/b:p-2', 'unknown-form']]
  const pbad = problems.filter(([t, p]) => splitVariants(t).problem !== p)
  expect(!pbad.length, `a variant part dna cannot parse is named: unbalanced, empty segment, unknown form (wrong: ${JSON.stringify(pbad.map(([t]) => [t, splitVariants(t).problem]))})`)
  expect(splitVariants('bg-[#fff').problem === null, 'an unbalanced bracket in a class with no `:` is not a variant problem (the class itself is judged as before)')
}

// ── 2. the class behind a variant is read as without it ───────────────────────────
{
  const model = { fontTokens: new Map(), colorTokens: new Set(['brand']), readFonts: false }
  const strip = (it) => (it ? JSON.stringify({ ...it, raw: undefined, file: undefined, line: undefined }) : 'null')
  const pairs = [
    ['data-[state=open]:p-[13px]', 'p-[13px]'], ['has-[>svg]:px-2.5', 'px-2.5'], ['[&_svg]:bg-[#123456]', 'bg-[#123456]'],
    ['group-hover/item:bg-[#123456]', 'bg-[#123456]'], ['*:mt-[7px]', 'mt-[7px]'], ['**:text-[15px]', 'text-[15px]'],
    ['@md:rounded-[3px]', 'rounded-[3px]'], ['[&_[cmdk-group-heading]]:py-1.5', 'py-1.5'], ['aria-[x]:bg-brand', 'bg-brand'],
    ['data-[x]:-mt-[6px]', '-mt-[6px]'], ['2xl:p-[13px]', 'p-[13px]'], ['supports-[display:grid]:bg-red-500/50', 'bg-red-500/50'],
  ]
  const off = pairs.filter(([v, plain]) => strip(classifyClass(v, model, {})) !== strip(classifyClass(plain, model, {})))
  expect(!off.length, `the item is the item of the class without its variants (differs: ${JSON.stringify(off.map(([v]) => v))})`)
  expect(classifyClass('data-[state=open]:p-[13px]', model, {})?.raw === 'data-[state=open]:p-[13px]', 'the item keeps the variants in its label, as written')
  expect(classifyClass('hover::p-[13px]', model, {}) === null && classifyClass('data-[x:p-[13px]', model, {}) === null, 'a token whose variants cannot be parsed gives no item (it is counted, case 3)')
  // dark: exactly as before #481
  expect(strip(classifyClass('dark:bg-[#123456]', model, {})) === strip(classifyClass('bg-[#123456]', model, {})) && classifyClass('dark:md:bg-[#123456]', model, {})?.raw === 'dark:md:bg-[#123456]', 'dark: is a variant as before (dark:bg-[#…], dark:md:bg-[#…])')
}
{
  const root = project({ ...BASE, 'app/A.tsx': [
    'export const A = () => (', // 1
    '  <div>', // 2
    '    <p className="hover:bg-[#123456]" />', // 3
    '    <p className="group-hover/item:bg-[#123456]" />', // 4
    '    <p className="data-[state=open]:bg-[#123456] has-[>svg]:px-[13px]" />', // 5
    '    <p className="dark:bg-[#123456]" />', // 6
    '    <p className="data-[x]:-m-[0px]" />', // 7
    '  </div>', // 8
    ')', // 9
    '',
  ].join('\n') })
  const ret = await quiet(() => runLint({ root, audit: true }))
  const on = (line) => all(ret).filter((f) => f.file === 'app/A.tsx' && f.line === line).map((f) => `${f.rule} ${f.value}`).sort()
  const hover = on(3)
  expect(hover.length === 1 && on(4).join() === hover.join().replace(/hover:/g, 'group-hover/item:'), `group-hover/item:bg-[#…] gives the finding hover:bg-[#…] gives, its own variant named (got ${JSON.stringify([hover, on(4)])})`)
  expect(on(5).length === 2 && on(5).some((v) => v.includes('data-[state=open]:bg-[#123456]')) && on(5).some((v) => v.includes('has-[>svg]:px-[13px]')), `data-[…]: and has-[…]: classes are checked (got ${JSON.stringify(on(5))})`)
  expect(on(6).length === 1 && on(6)[0] === hover[0].replace(/hover:/g, 'dark:'), `dark: unchanged (got ${JSON.stringify(on(6))})`)
  expect(on(7).some((v) => v.includes('(data-[x]:m-0)')), `the plain zero utility keeps a bracketed variant: data-[x]:-m-[0px] → data-[x]:m-0 (got ${JSON.stringify(on(7))})`)
  expect(!ret.unreadClassExpressions, 'every class here is read: nothing is counted')
}

// ── 3. never silent ──────────────────────────────────────────────────────────────
{
  const root = project({ ...BASE,
    'app/A.tsx': [
      'import { cva } from "class-variance-authority"', // 1
      'export const v = cva("hover::p-[21px]", { variants: { s: { a: `p-${n}` } } })', // 2 one call: a variant problem and a glued class
      'export const A = ({ on, tone, n }) => (', // 3
      '  <div>', // 4
      '    <p className={`${on ? "bg-[#2f79da]" : ""}/50`} />', // 5 glued to ${…}
      '    <p className={`bg-${tone}-500 p-[22px]`} />', // 6 glued; p-[22px] still read
      '    <p className={"bg-" + tone} />', // 7 joined with +
      '    <p className="hover::p-[23px] data-[x:p-[24px] p-[25px]" />', // 8 two problems, one expression
      '    <p className={cn("[&_svg:p-[26px]", `m-${n}`)} />', // 9 a problem and a glue in one expression
      '    <p className={`p-2 ${on ? "p-[27px]" : ""} m-2`} />', // 10 nothing glued
      '    <p className={"p-2 " + tone} />', // 11 nothing glued (the string ends in a space)
      '  </div>', // 12
      ')', // 13
      '',
    ].join('\n'),
    'app/s.css': '.a { @apply hover::p-[28px] p-2; }\n.b { @apply data-[state=open]:p-[29px]; }\n',
  })
  const ret = await quiet(() => runLint({ root, audit: true }))
  const u = ret.unreadClassExpressions
  const c = u?.counts ?? {}
  expect(c['a class joined to a ${…}'] === 4 && c['a class joined with +'] === 1 && c['a class whose variants dna cannot parse'] === 4 && u.total === 9, `each counted once per expression, with its own label (got ${JSON.stringify(u)})`)
  const vals = all(ret).filter((f) => f.file === 'app/A.tsx').map((f) => f.value)
  expect(vals.some((v) => v.includes('p-[22px]')) && vals.some((v) => v.includes('p-[25px]')) && vals.some((v) => v.includes('p-[27px]')), 'the whole classes beside them are still read (p-[22px], p-[25px], p-[27px])')
  expect(!vals.some((v) => /p-\[2[1346]px\]|bg-\[#2f79da\]/.test(v)), 'no class that was not read gives a finding (no invented findings)')
  expect(all(ret).some((f) => f.file === 'app/s.css' && String(f.value).includes('data-[state=open]:p-[29px]')), 'an @apply with a bracketed variant is read')
  const check = dna(root, ['check', '--audit'])
  expect(/ℹ 9 class expressions dna could not read \(a class joined to a \$\{…\} ×4, a class whose variants dna cannot parse ×4, a class joined with \+ ×1\) — see `dna doctor`/.test(check.stdout), `dna check names them in its one closing line (got ${JSON.stringify(check.stdout.split('\n').find((l) => /could not read/.test(l)))})`)
  const dj = JSON.parse(dna(root, ['doctor', '--json']).stdout).checks.find((x) => x.id === 'unread-class-expressions')
  const sites = (dj?.unreadClassExpressions.sites ?? []).map((s) => `${s.file}:${s.line} ${s.kind}${s.kind === 'variant' ? ' ' + s.name : ''}`)
  const want = ['app/A.tsx:2 glued', 'app/A.tsx:2 variant hover::p-[21px]', 'app/A.tsx:5 glued', 'app/A.tsx:6 glued', 'app/A.tsx:7 glued', 'app/A.tsx:8 variant hover::p-[23px]', 'app/A.tsx:9 glued', 'app/A.tsx:9 variant [&_svg:p-[26px]', 'app/s.css:1 variant hover::p-[28px]']
  expect(JSON.stringify(sites.sort()) === JSON.stringify(want.sort()), `dna doctor lists the same ${want.length}, each at its expression (got ${JSON.stringify(sites)})`)
  expect(/write each whole class out/.test(dj?.fix ?? '') && /cannot tell from the class/.test(dj?.fix ?? ''), `doctor says what to do about each kind (got ${JSON.stringify(dj?.fix)})`)
  const text = dna(root, ['doctor']).stdout
  expect(/app\/A\.tsx:8 {2}a class whose variants dna cannot parse \(hover::p-\[23px\]\)/.test(text), 'doctor names the token a variant problem is about')
}

// ── 3b. a `${…}` that only adds a space-led class, or nothing, glues nothing (#481 review) ──
{
  const root = project({ ...BASE, 'app/A.tsx': [
    'export const A = ({ on, img, x }) => (', // 1
    '  <div>', // 2
    '    <p className={`p-[31px]${on ? " in-view" : ""}`} />', // 3 read, not counted
    '    <p className={`${on ? "in-view " : ""}p-[32px]`} />', // 4 the mirror: read, not counted
    '    <p className={`p-[33px]${on && " in-view"}`} />', // 5 && renders "false": counted
    '    <p className={`ab-tilt-${img.tilt}`} />', // 6 counted
    '    <p className={`p-[34px]${on ? "in-view" : ""}`} />', // 7 a branch without a leading space: counted
    '    <p className={`p-[35px]${on ? "" : " x"}m-[36px]`} />', // 8 the empty branch makes p-[35px]m-[36px]: counted
    '    <p className={`p-[37px]${(on ? \' a\' : ` b`)} ${x}`} />', // 9 parenthesized, a no-substitution template: read
    '    <p className={`p-[38px]${on ? " a" : ""}${x ? " b" : ""}`} />', // 10 two spaced ${…} in a row: read
    '    <p className={`p-[39px]${on ? " a" : ""}${x ? ` ${x}` : ""}`} />', // 11 a template branch led by a space: read
    '    <p className={`p-[40px]${x ? `${x}` : ""}`} />', // 12 a template branch with no leading text: counted
    '    <p className={`p-[41px]${x ? `b ${x}` : ""}`} />', // 13 a template branch with no leading space: counted
    '    <p className={`p-[42px]${on ? ` case-device case-device-${x}` : ""}`} />', // 14 read; its inner case-device- is glued: counted once
    '    <p className={`${x ? `${x} ` : ""}p-[43px]`} />', // 15 the mirror, a tail ending in a space: read
    '    <p className={`p-[44px]${on ? null : " a"}`} />', // 16 a null branch: counted
    '    <p className={`p-[45px]${on ? x : " a"}`} />', // 17 an identifier branch: counted
    '    <p className={`p-[46px]${on ? (x ? " a" : " b") : " c"}`} />', // 18 a nested ?: branch: counted
    '    <p className={`${x}-[47px] p-2`} />', // 19 glue only at the token's start: counted
    '    <p className={x + "-[48px] p-2"} />', // 20 the same with +: counted
    '  </div>', // 21
    ')', // 22
    '',
  ].join('\n') })
  const ret = await quiet(() => runLint({ root, audit: true, fixes: true }))
  const vals = all(ret).filter((f) => f.file === 'app/A.tsx').map((f) => `${f.line} ${f.value}`)
  const has = (line, v) => vals.some((x) => x.startsWith(`${line} `) && x.includes(v))
  expect(has(3, 'p-[31px]') && has(4, 'p-[32px]') && has(9, 'p-[37px]') && has(10, 'p-[38px]') && has(11, 'p-[39px]') && has(14, 'p-[42px]') && has(15, 'p-[43px]'), `a static class beside \`\${on ? " x" : ""}\` (and its mirror) is read as a whole class (got ${JSON.stringify(vals)})`)
  expect(!has(5, 'p-[33px]') && !has(7, 'p-[34px]') && !has(8, 'p-[35px]') && !has(8, 'm-[36px]') && !has(12, 'p-[40px]') && !has(13, 'p-[41px]') && ![16, 17, 18].some((l) => vals.some((x) => x.startsWith(`${l} `))), 'a token beside &&, a branch without a space, or an empty branch that joins two tokens is not read')
  const sites = []
  const dj = JSON.parse(dna(root, ['doctor', '--json']).stdout).checks.find((c) => c.id === 'unread-class-expressions')
  for (const s of dj?.unreadClassExpressions.sites ?? []) sites.push(`${s.line} ${s.kind}`)
  expect(JSON.stringify(sites) === JSON.stringify(['5 glued', '6 glued', '7 glued', '8 glued', '12 glued', '13 glued', '14 glued', '16 glued', '17 glued', '18 glued', '19 glued', '20 glued']), `counted: &&, \`ab-tilt-\${img.tilt}\`, a branch without a space, the joining empty branch, template branches with no leading space, an inner \`case-device-\${x}\` once, a null / identifier / nested ?: branch, and glue only at a token's start (\${…} and +) — not lines 3, 4, 9, 10, 11, 15 (got ${JSON.stringify(sites)})`)
  const labels = Object.keys(ret.unreadClassExpressions?.counts ?? {}).sort()
  expect(JSON.stringify(labels) === JSON.stringify(['a class joined to a ${…}', 'a class joined with +']), `the + one is labelled as such (got ${JSON.stringify(labels)})`)
  const why = ret.fixPlan?.notFixed.filter((n) => n.line === 3).map((n) => n.reason) ?? []
  expect(!(ret.fixPlan?.edits ?? []).some((e) => e.line === 3), `--fix still rewrites nothing in that interpolated string (${JSON.stringify(why)})`)
}

// ── 4. --fix keeps the variant chain, asks Tailwind about the exact class ──────────
{
  const TW3_STUB = {
    'node_modules/tailwindcss/package.json': JSON.stringify({ name: 'tailwindcss', version: '3.4.0' }),
    'node_modules/tailwindcss/resolveConfig.js': 'module.exports = (c) => c\n',
    'node_modules/tailwindcss/lib/lib/load-config.js': 'exports.loadConfig = (p) => require(p)\n',
    'node_modules/tailwindcss/lib/lib/setupContextUtils.js': 'exports.createContext = (config) => { const all = { ...(config.extraClasses || {}) }; return { all, getClassList: () => Object.keys(all), getClassOrder: (cs) => cs.map((c) => [c, 0n]) } }\n',
    'node_modules/tailwindcss/lib/lib/generateRules.js': "exports.generateRules = (set, ctx) => { const out = []; for (const c of set) if (Object.hasOwn(ctx.all, c)) out.push([{}, { toString: () => '.x { ' + ctx.all[c] + ' }' }]); return out }\n",
  }
  const TW = ['tailwind', 'config', 'js'].join('.')
  const made = {
    'data-[state=open]:bg-[#2f79da]': 'background-color: #2f79da', 'data-[state=open]:bg-brand': 'background-color: #2f79da',
    "[&[data-x='a:b']]:hover:bg-[#2f79da]/50": 'background-color: color-mix(in oklab, #2f79da 50%, transparent)', "[&[data-x='a:b']]:hover:bg-brand/50": 'background-color: color-mix(in oklab, #2f79da 50%, transparent)',
    'group-hover/item:text-[#2f79da]': 'color: #2f79da', 'group-hover/item:text-brand': 'color: #2f79da',
    'has-[>svg]:bg-[#2f79da]': 'background-color: #2f79da', // has-[>svg]:bg-brand is not made: refused
  }
  const src = 'export const A = () => <div className="data-[state=open]:bg-[#2f79da] [&[data-x=\'a:b\']]:hover:bg-[#2f79da]/50 group-hover/item:text-[#2f79da] has-[>svg]:bg-[#2f79da]">x</div>\n'
  const root = project({
    'package.json': JSON.stringify({ name: 'fixture', private: true, devDependencies: { tailwindcss: '*' } }), ...TW3_STUB,
    'ds-lint.config.json': JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css', TW], rules: { 'unknown-utility': { severity: 'off' }, 'contradicting-utilities': { severity: 'off' } } }),
    [TW]: `module.exports = { theme: { extend: { colors: { brand: '#2f79da' } } }, extraClasses: ${JSON.stringify(made)} }\n`,
    'app/tokens.css': ':root { --brand: #2f79da; }\n', '.dna/identity.yaml': IDENTITY, 'app/A.tsx': src,
  })
  const ret = await quiet(() => runLint({ root, audit: true, fixes: true }))
  const plan = ret.fixPlan
  const edit = (from, to) => plan?.edits.some((e) => e.from === from && e.to === to)
  expect(edit('data-[state=open]:bg-[#2f79da]', 'data-[state=open]:bg-brand'), 'data-[state=open]:bg-[#…] → data-[state=open]:bg-brand')
  expect(edit("[&[data-x='a:b']]:hover:bg-[#2f79da]/50", "[&[data-x='a:b']]:hover:bg-brand/50"), 'an arbitrary variant with quotes and a colon in its brackets, and the opacity modifier, kept byte for byte')
  expect(edit('group-hover/item:text-[#2f79da]', 'group-hover/item:text-brand'), 'group-hover/item: kept')
  const refused = plan?.notFixed.find((n) => n.raw === 'has-[>svg]:bg-[#2f79da]')
  expect(refused?.reason === 'not-a-class' && /has-\[>svg\]:bg-brand/.test(refused.detail), `the exact class is asked of Tailwind: has-[>svg]:bg-brand is not made, so it is refused, named (got ${JSON.stringify(refused)})`)
  const w = dna(root, ['check', '--audit', '--fix', '--yes'])
  const after = fs.readFileSync(path.join(root, 'app/A.tsx'), 'utf8')
  expect(after === src.replace('data-[state=open]:bg-[#2f79da]', 'data-[state=open]:bg-brand').replace("hover:bg-[#2f79da]/50", 'hover:bg-brand/50').replace('group-hover/item:text-[#2f79da]', 'group-hover/item:text-brand'), `--fix --yes writes exactly those three, every other byte kept (exit ${w.status}; got ${JSON.stringify(after)})`)
}

// ── 5. a project without such classes ────────────────────────────────────────────
{
  const plain = ['p-2', 'md:p-2', 'hover:bg-[#123456]', 'dark:md:hover:text-[15px]', 'lg:-mt-2', '!p-2', 'md:!p-2', 'p-2!', 'bg-x/50', 'focus-visible:ring-2', 'sm:w-1/2', '[mask-type:alpha]', 'md:[mask-type:alpha]', 'bg-[url(a:b)]', 'motion-safe:animate-spin']
  const off = plain.filter((t) => { const s = splitVariants(t); return s.problem || s.variants !== (t.match(OLD_VARIANTS)?.[0] ?? '') })
  expect(!off.length, `on plain classes the splitter is the old variant regex, token for token (differs: ${JSON.stringify(off)})`)
  const root = project({ ...BASE, 'app/A.tsx': 'export const A = ({ x }) => <div className={`md:p-[13px] hover:bg-[#123456] ${x} p-2`}><p className={"p-2 " + x} /></div>\n' })
  const ret = await quiet(() => runLint({ root, audit: true }))
  expect(!('unreadClassExpressions' in ret) && !/could not read/.test(dna(root, ['check', '--audit']).stdout), 'nothing is counted and no line is printed')
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n✗ variants and glued classes — ${failures} failed`); process.exit(1) }
console.log('\n✓ variants and glued classes — every class string read, or counted as not read.')
