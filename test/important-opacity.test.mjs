#!/usr/bin/env node
/**
 * Issue #487 — a class with the important modifier (`!p-2`, `md:!bg-[#…]`, `p-2!`) or an arbitrary
 * opacity (`bg-[#…]/[.3]`) was read by no rule, and not counted either.
 *
 *   1. the modifier reader (core/class-names.mjs `splitModifiers`, on `splitClassToken`): every
 *      shape, TW3 and TW4, and every token it cannot read gets a named problem;
 *   2. the class behind `!` / `…!` and `/[…]` is judged as it is without them, and the finding
 *      names the class as written (`md:!bg-[#2f79da]`), on both engines; a bare `/30` is unchanged;
 *   3. never silent: `!!p-2`, `!p-2!`, `bg-[#fff]/[]`, `bg-[#fff/[.3`, a nested `[`, a line break
 *      in the brackets, text after the `]` and two `/[…]` are counted once per expression ("a class
 *      whose ! or /[…] modifier dna cannot parse"), in `dna check`, `dna doctor` (an @apply too);
 *      what is echoed is escaped and capped;
 *   4. `dna check --fix` keeps the modifier byte for byte and asks Tailwind about the exact class
 *      (TW3 and TW4 stubs); a class dna did not fully parse is never rewritten;
 *   5. linear: a ~200k-character class and long runs of `!`, `[` and `/` read in milliseconds;
 *   6. a project without these shapes: nothing is counted, and the output is what it was.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runLint } from '../core/index.mjs'
import { classifyClass } from '../core/resolvers.mjs'
import { splitModifiers, modifierProblem, showToken } from '../core/class-names.mjs'
import { activeTypescript, loadDefaultTypescript } from '../core/ts-capability.mjs'

await loadDefaultTypescript()

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const tmps = []
function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-important-opacity-'))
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
const model = { fontTokens: new Map(), colorTokens: new Set(['brand']), readFonts: false }
const strip = (it) => (it ? JSON.stringify({ ...it, raw: undefined, file: undefined, line: undefined }) : 'null')

console.log('\nimportant modifier and arbitrary opacity (#487): read, or counted as not read')
expect(!!activeTypescript().ts, 'typescript is available (the JS/TS cases need it)')

// ── 1. the modifier reader ───────────────────────────────────────────────────────
{
  const shapes = [
    // token, important, body, opacity
    ['!bg-[#2f79da]', '!', 'bg-[#2f79da]', ''], ['md:!bg-[#2f79da]', '!', 'bg-[#2f79da]', ''],
    ['aria-[sort=ascending]:!bg-[#2f79da]', '!', 'bg-[#2f79da]', ''], ['bg-[#2f79da]!', '!end', 'bg-[#2f79da]', ''],
    ['md:bg-[#2f79da]!', '!end', 'bg-[#2f79da]', ''], ['!-mt-[13px]', '!', '-mt-[13px]', ''], ['-mt-[13px]!', '!end', '-mt-[13px]', ''],
    ['bg-[#2f79da]/[.3]', '', 'bg-[#2f79da]', '/[.3]'], ['bg-[#2f79da]/(--o)', '', 'bg-[#2f79da]', '/(--o)'], ['!bg-[#2f79da]/(--o)', '!', 'bg-[#2f79da]', '/(--o)'], ['[&>*]:bg-[#2f79da]/[.3]', '', 'bg-[#2f79da]', '/[.3]'],
    ['!bg-[#2f79da]/[.3]', '!', 'bg-[#2f79da]', '/[.3]'], ['bg-[#2f79da]/[.3]!', '!end', 'bg-[#2f79da]', '/[.3]'],
    ['bg-[#2f79da]/[calc(1/2)]', '', 'bg-[#2f79da]', '/[calc(1/2)]'], ['bg-[url(a/[b])]', '', 'bg-[url(a/[b])]', ''],
    ["content-['!']", '', "content-['!']", ''], ['bg-red-500/50', '', 'bg-red-500/50', ''],
  ]
  const bad = shapes.filter(([t, i, b, o]) => { const m = splitModifiers(t); return m.problem !== null || m.important !== i || m.body !== b || m.slash !== o })
  expect(!bad.length, `every shape splits into its important modifier, class and opacity (wrong: ${JSON.stringify(bad.map(([t]) => [t, splitModifiers(t)]))})`)
  const problems = [
    ['!!p-2', 'important'], ['!p-2!', 'important'], ['p-2!!', 'important'], ['-!p-2', 'important'], ['!!', 'important'], ['md:!!p-2', 'important'],
    ['bg-[#fff/[.3', 'unbalanced'], ['bg-[#fff]/[.3', 'unbalanced'], ['!bg-[#fff', 'unbalanced'], ["bg-['a/[.3]", 'unbalanced'],
    ['bg-[#fff]/[]', 'slash'], ['bg-[#fff]/()', 'slash'], ['bg-[#fff]/(--o)x', 'slash'], ['bg-[#fff]/(--o', 'unbalanced'], ['bg-[#fff]/[[.3]]', 'slash'], ['bg-[#fff]/[.3]x', 'slash'], ['bg-[#fff]/[.3]/[.4]', 'slash'],
    ['bg-[#fff]/[.3\r]', 'slash'], ['bg-[#fff]/[.3\n]', 'slash'], ['bg-[#fff]/[.3\u2028]', 'slash'], ['bg-[#fff]/[.3\u2029]', 'slash'],
    ['bg-[#123456]/[\u001bc]', 'slash'], ['p-[13px]/[\u001b7]', 'slash'], ['text-[13px]/[\u202eevil]', 'slash'], ['bg-[#123456]/[\u{e0001}x]', 'slash'], ['bg-[#123456]/(\u001b)', 'slash'], ['bg-[#123456]/[\u0000]', 'slash'],
  ]
  const pbad = problems.filter(([t, p]) => splitModifiers(t).problem !== p || modifierProblem(t) !== p)
  expect(!pbad.length, `a token whose modifiers dna cannot tell from the class is named (wrong: ${JSON.stringify(pbad.map(([t]) => [t, splitModifiers(t).problem]))})`)
  const quiet0 = ['!', '-', 'p-2', 'bg-[#fff', 'bg-red-500/50', '!important', 'w-1/2', 'md:!', 'hover::p-2', 'data-[x:p-2!']
  const qbad = quiet0.filter((t) => modifierProblem(t) !== null)
  expect(!qbad.length, `a lone !, an unbalanced bracket with no ! and no /[, !important, a bare opacity and a variant problem are not a modifier problem (wrong: ${JSON.stringify(qbad)})`)
}

// ── 2. the class behind the modifier is read as without it ────────────────────────
{
  const pairs = [
    ['!bg-[#123456]', 'bg-[#123456]'], ['md:!bg-[#123456]', 'bg-[#123456]'], ['aria-[sort=ascending]:!bg-[#123456]', 'bg-[#123456]'], ['bg-[#123456]!', 'bg-[#123456]'],
    ['bg-[#123456]/[.3]', 'bg-[#123456]'], ['bg-[#123456]/(--o)', 'bg-[#123456]'], ['[&>*]:bg-[#123456]/[.3]', 'bg-[#123456]'], ['!bg-[#123456]/[.3]', 'bg-[#123456]'], ['bg-[#123456]/[.3]!', 'bg-[#123456]'],
    ['!p-[13px]', 'p-[13px]'], ['p-[13px]!', 'p-[13px]'], ['!-mt-[13px]', '-mt-[13px]'], ['!text-[15px]', 'text-[15px]'], ['text-[15px]!', 'text-[15px]'],
    ['!rounded-[3px]', 'rounded-[3px]'], ['!bg-brand', 'bg-brand'], ['bg-brand/[.3]', 'bg-brand'], ['!bg-red-500/50', 'bg-red-500/50'], ['bg-red-500/50!', 'bg-red-500/50'],
  ]
  const off = pairs.filter(([w, plain]) => strip(classifyClass(w, model, {})) !== strip(classifyClass(plain, model, {})) || classifyClass(w, model, {}) === null)
  expect(!off.length, `the item is the item of the class without the modifier (differs: ${JSON.stringify(off.map(([w]) => w))})`)
  expect(['!bg-[#123456]', 'md:!bg-[#123456]', 'bg-[#123456]!', 'bg-[#123456]/[.3]', '[&>*]:bg-[#123456]/[.3]'].every((t) => classifyClass(t, model, {})?.raw === t), 'the label is the class as written, modifier included')
  expect(classifyClass('bg-[#123456]/30', model, {})?.raw === 'bg-[#123456]' && classifyClass('md:bg-[#123456]/30', model, {})?.raw === 'md:bg-[#123456]', 'a bare /30 is read and labelled exactly as before')
  expect(['!!p-[13px]', 'bg-[#123456]/[]', 'bg-[#123456/[.3', 'bg-[#123456]/[.3]x', '!'].every((t) => classifyClass(t, model, {}) === null), 'a token whose modifiers cannot be parsed gives no item (it is counted, case 3)')
  const root = project({ ...BASE, 'app/A.tsx': [
    'export const A = () => (', // 1
    '  <div>', // 2
    '    <p className="bg-[#2f79da]" />', // 3
    '    <p className="!bg-[#2f79da]" />', // 4
    '    <p className="md:!bg-[#2f79da]" />', // 5
    '    <p className="aria-[sort=ascending]:!bg-[#2f79da]" />', // 6
    '    <p className="bg-[#2f79da]!" />', // 7
    '    <p className="bg-[#2f79da]/[.3]" />', // 8
    '    <p className="[&>*]:bg-[#2f79da]/[.3]" />', // 9
    '    <p className="bg-[#2f79da]/30" />', // 10
    '    <p className="!p-[13px] p-[14px]! !-m-[0px] m-[0px]!" />', // 11
    '  </div>', // 12
    ')', // 13
    '',
  ].join('\n') })
  for (const engine of ['old', 'learned']) {
    if (engine === 'learned') fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'], engine: 'learned' }))
    const ret = await quiet(() => runLint({ root, audit: true }))
    const on = (line) => all(ret).filter((f) => f.file === 'app/A.tsx' && f.line === line).map((f) => `${f.rule} ${f.value}`).sort()
    const plain = on(3)
    expect(plain.length === 1 && plain[0].startsWith('prefer-token-class bg-[#2f79da]'), `[${engine}] the plain class gives prefer-token-class (got ${JSON.stringify(plain)})`)
    const named = (line, cls) => on(line).length === 1 && on(line)[0] === plain[0].replace('bg-[#2f79da]', cls)
    expect(named(4, '!bg-[#2f79da]') && named(5, 'md:!bg-[#2f79da]') && named(6, 'aria-[sort=ascending]:!bg-[#2f79da]') && named(7, 'bg-[#2f79da]!') && named(8, 'bg-[#2f79da]/[.3]') && named(9, '[&>*]:bg-[#2f79da]/[.3]'),
      `[${engine}] the same finding, the class named as written (got ${JSON.stringify([4, 5, 6, 7, 8, 9].map(on))})`)
    expect(on(10).length === 1 && on(10)[0] === plain[0], `[${engine}] bg-[#2f79da]/30 is unchanged (got ${JSON.stringify(on(10))})`)
    expect(on(11).some((v) => v.includes('!p-[13px]')) && on(11).some((v) => v.includes('p-[14px]!')) && on(11).some((v) => v.includes('(!m-0)')) && on(11).some((v) => v.includes('(m-0!)')),
      `[${engine}] a spacing class with ! is read, and its plain zero utility keeps the modifier (got ${JSON.stringify(on(11))})`)
    expect(!ret.unreadClassExpressions, `[${engine}] every class here is read: nothing is counted`)
  }
}

// ── 2b. a control or format character in the /[…] is counted and escaped, never judged and printed raw ──
{
  const shown = showToken('bg-[#123456]/[\u001bc\u202e\u{e0001}]')
  expect(shown === 'bg-[#123456]/[\\u001bc\\u202e\\u{E0001}]', `showToken escapes ESC, a bidi mark and an astral format character whole (got ${shown})`)
  const astral = showToken('a'.repeat(79) + '\u{1f600}\u{1f600}')
  expect(astral === 'a'.repeat(79) + '\u{1f600}…', `showToken never cuts a surrogate pair at the cap (got ${JSON.stringify(astral.slice(75))})`)
  expect(showToken('x'.repeat(200000)).length === 81, 'showToken caps a 200k token at 80 characters and a mark')
  const root = project({ ...BASE, 'app/A.tsx': 'export const A = () => <p className={"bg-[#123456]/[\\u001bc] p-[13px]/[\\u001b7] text-[13px]/[\\u202eevil] bg-[#123456]/[.3]"} />\n' })
  const ret = await quiet(() => runLint({ root, audit: true }))
  const vals = all(ret).map((f) => f.value).join('\n')
  expect(!/[\u001b\u202e]/.test(vals), 'no finding carries a raw ESC or bidi character')
  expect(ret.unreadClassExpressions?.counts?.['a class whose ! or /[…] modifier dna cannot parse'] === 1, `they are counted, once per expression (got ${JSON.stringify(ret.unreadClassExpressions)})`)
  const out = dna(root, ['check', '--audit']).stdout + dna(root, ['doctor']).stdout
  expect(!/[\u001b\u202e]/.test(out.replace(/\u001b\[[0-9;]*m/g, '')), 'check and doctor print no raw ESC or bidi character')
}

// ── 3. never silent ──────────────────────────────────────────────────────────────
{
  const root = project({ ...BASE,
    'app/A.tsx': [
      'import { cva } from "class-variance-authority"', // 1
      'export const v = cva("!!p-[21px]", { variants: { s: { a: "bg-[#fff]/[] p-[22px]" } } })', // 2 one call: one modifier problem
      'export const A = () => (', // 3
      '  <div>', // 4
      '    <p className="bg-[#2f79da]/[.3] p-[23px]" />', // 5 read
      '    <p className="bg-[#fff/[.3 p-[24px]" />', // 6 unbalanced
      '    <p className="!p-[25px]! p-[26px]" />', // 7 two !
      '    <p className="bg-[#2f79da]/[[.3]] bg-[#2f79da]/[.3]x" />', // 8 two problems, one expression
      '    <p className="hover::p-[27px] !!p-[28px]" />', // 9 a variant problem and a modifier problem: both counted
      '    <p className="p-[29px]!" />', // 10 read
      '  </div>', // 11
      ')', // 12
      '',
    ].join('\n'),
    'app/s.css': '.a { @apply !!p-[30px] p-2; }\n.b { @apply !p-[31px] bg-[#2f79da]/[.3]; }\n',
  })
  const ret = await quiet(() => runLint({ root, audit: true }))
  const u = ret.unreadClassExpressions
  const c = u?.counts ?? {}
  expect(c['a class whose ! or /[…] modifier dna cannot parse'] === 6 && c['a class whose variants dna cannot parse'] === 1 && u.total === 7, `each counted once per expression, with its own label (got ${JSON.stringify(u)})`)
  const vals = all(ret).filter((f) => f.file === 'app/A.tsx').map((f) => f.value)
  expect(vals.some((v) => v.includes('p-[23px]')) && vals.some((v) => v.includes('p-[29px]!')), 'the whole classes beside them are still read (p-[23px], p-[29px]!)')
  expect(!vals.some((v) => /p-\[(21|25|28)px\]/.test(v)), 'no class that was not read gives a finding')
  expect(vals.some((v) => v.includes('p-[24px]')), 'the class beside an unreadable one (p-[24px]) is read')
  expect(all(ret).some((f) => f.file === 'app/s.css' && String(f.value).includes('!p-[31px]')) && all(ret).some((f) => f.file === 'app/s.css' && String(f.value).includes('bg-[#2f79da]/[.3]')), 'an @apply with ! or /[…] is read')
  const check = dna(root, ['check', '--audit'])
  expect(/ℹ 7 class expressions dna could not read \(a class whose ! or \/\[…\] modifier dna cannot parse ×6, a class whose variants dna cannot parse ×1\) — see `dna doctor`/.test(check.stdout), `dna check names them in its one closing line (got ${JSON.stringify(check.stdout.split('\n').find((l) => /could not read/.test(l)))})`)
  const dj = JSON.parse(dna(root, ['doctor', '--json']).stdout).checks.find((x) => x.id === 'unread-class-expressions')
  const sites = (dj?.unreadClassExpressions.sites ?? []).map((s) => `${s.file}:${s.line} ${s.kind}${s.kind === 'modifier' ? ' ' + s.name : ''}`)
  const want = ['app/A.tsx:2 modifier !!p-[21px]', 'app/A.tsx:6 modifier bg-[#fff/[.3', 'app/A.tsx:7 modifier !p-[25px]!', 'app/A.tsx:8 modifier bg-[#2f79da]/[[.3]]', 'app/A.tsx:9 modifier !!p-[28px]', 'app/A.tsx:9 variant', 'app/s.css:1 modifier !!p-[30px]']
  const got = sites.map((s) => (s.includes(' variant') ? s.replace(/ variant.*/, ' variant') : s))
  expect(JSON.stringify(got.sort()) === JSON.stringify(want.sort()), `dna doctor lists the same ${want.length}, each at its expression (got ${JSON.stringify(sites)})`)
  expect(/modifier dna cannot tell from the class/.test(dj?.fix ?? ''), `doctor says what to do (got ${JSON.stringify(dj?.fix)})`)
  const text = dna(root, ['doctor']).stdout
  expect(/app\/A\.tsx:7 {2}a class whose ! or \/\[…\] modifier dna cannot parse \(!p-\[25px\]!\)/.test(text), 'doctor names the token')
  // what is echoed is escaped and capped
  const odd = project({ ...BASE, 'app/A.tsx': `export const A = () => <p className={"bg-[#fff]/[.3\\u2028] ${'!'.repeat(5)}p-2 !" + "!".repeat(1)} />\nexport const B = () => <p className="!!${'x'.repeat(300)}" />\n` })
  const od = JSON.parse(dna(odd, ['doctor', '--json']).stdout).checks.find((x) => x.id === 'unread-class-expressions')
  const names = (od?.unreadClassExpressions.sites ?? []).filter((s) => s.kind === 'modifier').map((s) => s.name)
  expect(names.length >= 1 && names.every((n) => n.length <= 81 && !/[\u2028\u2029\r\n]/.test(n)), `an echoed token is capped at 80 characters and has no raw line break (got ${JSON.stringify(names)})`)
  expect(!/\u2028/.test(dna(odd, ['doctor']).stdout), 'the text doctor prints no raw U+2028')
}

// ── 4. --fix keeps the modifier byte for byte, asks Tailwind about the exact class ──
{
  const TW = ['tailwind', 'config', 'js'].join('.')
  const asked = (made) => ({
    // a stub Tailwind 3 that makes only the classes it is given
    'node_modules/tailwindcss/package.json': JSON.stringify({ name: 'tailwindcss', version: '3.4.0' }),
    'node_modules/tailwindcss/resolveConfig.js': 'module.exports = (c) => c\n',
    'node_modules/tailwindcss/lib/lib/load-config.js': 'exports.loadConfig = (p) => require(p)\n',
    'node_modules/tailwindcss/lib/lib/setupContextUtils.js': 'exports.createContext = (config) => { const all = { ...(config.extraClasses || {}) }; return { all, getClassList: () => Object.keys(all), getClassOrder: (cs) => cs.map((c) => [c, 0n]) } }\n',
    'node_modules/tailwindcss/lib/lib/generateRules.js': "exports.generateRules = (set, ctx) => { const out = []; for (const c of set) if (Object.hasOwn(ctx.all, c)) out.push([{}, { toString: () => '.x { ' + ctx.all[c] + ' }' }]); return out }\n",
    [TW]: `module.exports = { theme: { extend: { colors: { brand: '#2f79da' } } }, extraClasses: ${JSON.stringify(made)} }\n`,
  })
  const BG = 'background-color: #2f79da', MIX = 'background-color: color-mix(in oklab, #2f79da 30%, transparent)'
  const made = {
    '!bg-[#2f79da]': BG, '!bg-brand': BG, 'md:!bg-[#2f79da]': BG, 'md:!bg-brand': BG, 'aria-[sort=ascending]:!bg-[#2f79da]': BG, 'aria-[sort=ascending]:!bg-brand': BG,
    'bg-[#2f79da]!': BG, // bg-brand! is not made (Tailwind 3 has no trailing !): refused
    'bg-[#2f79da]/[.3]': MIX, 'bg-brand/[.3]': MIX, '[&>*]:bg-[#2f79da]/[.3]': MIX, '[&>*]:bg-brand/[.3]': MIX,
    '!bg-[#2f79da]/[.3]': MIX, // !bg-brand/[.3] is not made: refused
  }
  const src = 'export const A = () => <div className="!bg-[#2f79da] md:!bg-[#2f79da] aria-[sort=ascending]:!bg-[#2f79da] bg-[#2f79da]! bg-[#2f79da]/[.3] [&>*]:bg-[#2f79da]/[.3] !bg-[#2f79da]/[.3] bg-[#fff/[.3 !!bg-[#2f79da]">x</div>\n'
  const root = project({
    'package.json': JSON.stringify({ name: 'fixture', private: true, devDependencies: { tailwindcss: '*' } }), ...asked(made),
    'ds-lint.config.json': JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css', TW], rules: { 'unknown-utility': { severity: 'off' }, 'contradicting-utilities': { severity: 'off' } } }),
    'app/tokens.css': ':root { --brand: #2f79da; }\n', '.dna/identity.yaml': IDENTITY, 'app/A.tsx': src,
  })
  const ret = await quiet(() => runLint({ root, audit: true, fixes: true }))
  const plan = ret.fixPlan
  const edit = (from, to) => plan?.edits.some((e) => e.from === from && e.to === to)
  expect(edit('!bg-[#2f79da]', '!bg-brand') && edit('md:!bg-[#2f79da]', 'md:!bg-brand') && edit('aria-[sort=ascending]:!bg-[#2f79da]', 'aria-[sort=ascending]:!bg-brand'), `[TW3] ! is kept byte for byte, with its variants (got ${JSON.stringify(plan?.edits.map((e) => [e.from, e.to]))})`)
  expect(edit('bg-[#2f79da]/[.3]', 'bg-brand/[.3]') && edit('[&>*]:bg-[#2f79da]/[.3]', '[&>*]:bg-brand/[.3]'), '[TW3] /[.3] is kept byte for byte')
  const r1 = plan?.notFixed.find((n) => n.raw === 'bg-[#2f79da]!')
  expect(r1?.reason === 'not-a-class' && /bg-brand!/.test(r1.detail), `[TW3] bg-brand! is asked of Tailwind, is not made, and is refused, named (got ${JSON.stringify(r1)})`)
  const r2 = plan?.notFixed.find((n) => n.raw === '!bg-[#2f79da]/[.3]')
  expect(r2?.reason === 'not-a-class' && /!bg-brand\/\[\.3\]/.test(r2.detail), `[TW3] the exact class — ! and /[.3] together — is what is asked (got ${JSON.stringify(r2)})`)
  expect(!plan?.edits.some((e) => /fff|!!/.test(e.from)) && !plan?.notFixed.some((n) => /fff|!!/.test(n.raw)), 'a class dna did not fully parse (bg-[#fff/[.3, !!bg-[#…]) is neither rewritten nor offered')
  const w = dna(root, ['check', '--audit', '--fix', '--yes'])
  const after = fs.readFileSync(path.join(root, 'app/A.tsx'), 'utf8')
  const want = src.replace('"!bg-[#2f79da] ', '"!bg-brand ').replace('md:!bg-[#2f79da]', 'md:!bg-brand').replace('aria-[sort=ascending]:!bg-[#2f79da]', 'aria-[sort=ascending]:!bg-brand').replace(' bg-[#2f79da]/[.3] ', ' bg-brand/[.3] ').replace('[&>*]:bg-[#2f79da]/[.3]', '[&>*]:bg-brand/[.3]')
  expect(after === want, `--fix --yes writes exactly those five, every other byte kept (exit ${w.status}; got ${JSON.stringify(after)})`)

  // Tailwind 4: the trailing ! is the one form; the stub makes only bg-brand!
  const TW4 = {
    'node_modules/tailwindcss/package.json': JSON.stringify({ name: 'tailwindcss', version: '4.1.0', main: 'dist/lib.js' }),
    'node_modules/tailwindcss/dist/lib.js': `exports.__unstable__loadDesignSystem = () => {
  const all = { 'bg-[#2f79da]!': 'background-color: #2f79da', 'bg-brand!': 'background-color: var(--brand)', 'md:bg-[#2f79da]!': 'background-color: #2f79da', 'md:bg-brand!': 'background-color: var(--brand)', 'bg-[#2f79da]/[.3]': 'background-color: color-mix(in oklab, #2f79da 30%, transparent)', 'bg-brand/[.3]': 'background-color: color-mix(in oklab, var(--brand) 30%, transparent)' }
  return { getClassList: () => Object.keys(all).map((c) => [c, {}]), candidatesToCss: (cs) => cs.map((c) => (Object.hasOwn(all, c) ? '.x { ' + all[c] + '; }' : null)), getClassOrder: (cs) => cs.map((c) => [c, 0n]) }
}
`,
  }
  const src4 = 'export const A = () => <div className="bg-[#2f79da]! md:bg-[#2f79da]! bg-[#2f79da]/[.3] !bg-[#2f79da]">x</div>\n'
  const root4 = project({
    'package.json': JSON.stringify({ name: 'fixture', private: true, devDependencies: { tailwindcss: '^4' } }), ...TW4,
    'ds-lint.config.json': JSON.stringify({ includePaths: ['app'], tokenSources: ['app/theme.css'], rules: { 'unknown-utility': { severity: 'off' }, 'contradicting-utilities': { severity: 'off' } } }),
    'app/theme.css': '@import "tailwindcss";\n:root { --brand: #2f79da; }\n@theme inline { --color-brand: var(--brand); }\n', '.dna/identity.yaml': 'palette:\n  brand: { value: "#2f79da", from: code, at: 2026-10-26 }\n  color-brand: { value: "var(--brand)", resolves: "#2f79da", from: code, at: 2026-10-26 }\nscales:\n  spacing: { value: "4", from: code, at: 2026-10-26 }\n', 'app/A.tsx': src4,
  })
  const ret4 = await quiet(() => runLint({ root: root4, audit: true, fixes: true }))
  const p4 = ret4.fixPlan
  const e4 = (from, to) => p4?.edits.some((e) => e.from === from && e.to === to)
  expect(e4('bg-[#2f79da]!', 'bg-brand!') && e4('md:bg-[#2f79da]!', 'md:bg-brand!') && e4('bg-[#2f79da]/[.3]', 'bg-brand/[.3]'), `[TW4] bg-[#…]! → bg-brand! and /[.3] are kept byte for byte (got ${JSON.stringify(p4?.edits.map((e) => [e.from, e.to]))}; not fixed ${JSON.stringify(p4?.notFixed)})`)
  const n4 = p4?.notFixed.find((n) => n.raw === '!bg-[#2f79da]')
  expect(n4?.reason === 'not-a-class' && /!bg-brand/.test(n4.detail), `[TW4] the exact class is asked: !bg-brand is not made by this stub, so it is refused, named (got ${JSON.stringify(n4)})`)
  dna(root4, ['check', '--audit', '--fix', '--yes'])
  const after4 = fs.readFileSync(path.join(root4, 'app/A.tsx'), 'utf8')
  expect(after4 === 'export const A = () => <div className="bg-brand! md:bg-brand! bg-brand/[.3] !bg-[#2f79da]">x</div>\n', `[TW4] --fix --yes writes exactly those three (got ${JSON.stringify(after4)})`)
}

// ── 5. linear ─────────────────────────────────────────────────────────────────────
{
  const n = 200000
  const long = [
    ['a 200k-character class', `!bg-[${'1'.repeat(n)}]/[.3]`], ['a 200k digit run', `!p-${'1'.repeat(n)}x`], ['a 200k arbitrary length', `!text-[${'1'.repeat(n)}x]`], ['200k !', '!'.repeat(n)],
    ['200k [', `!bg-${'['.repeat(n)}`], ['200k /[', `bg-[#fff]${'/['.repeat(n / 2)}`], ['200k /', `bg-[#fff]${'/'.repeat(n)}`], ['200k ( in brackets', `bg-[rgb${'('.repeat(n)}]/[.3]`],
    ['200k !!p-2 pairs', `${'!!'.repeat(n / 2)}p-2`], ['200k -', `${'-'.repeat(n)}p-2!`], ['200k quote', `bg-['${"'".repeat(n)}]/[.3]`],
  ]
  for (const [name, t] of long) {
    const t0 = process.hrtime.bigint()
    const item = classifyClass(t, model, { file: 'a', line: 1 })
    const prob = modifierProblem(t)
    const ms = Number(process.hrtime.bigint() - t0) / 1e6
    expect(ms < 1500, `${name}: read in ${ms.toFixed(0)} ms (item ${item ? item.kind : 'none'}, problem ${prob})`)
  }
  const bigAttr = project({ ...BASE, 'app/A.tsx': `export const A = () => <p className="${'!bg-[#2f79da]/[.3] '.repeat(5000)}!!x ${'['.repeat(n)}!" />\n` })
  const t0 = Date.now()
  const r = dna(bigAttr, ['check', '--audit'])
  expect(Date.now() - t0 < 30000 && r.status !== null, `a className of 5000 shaped classes and a 200k run of [ finishes (exit ${r.status}, ${Date.now() - t0} ms)`)
}

// ── 6. a project without these shapes ────────────────────────────────────────────
{
  const plain = ['p-2', 'md:p-2', 'hover:bg-[#123456]', 'bg-x/50', 'sm:w-1/2', '[mask-type:alpha]', 'bg-[url(a:b)]', 'bg-[#123456', "content-['!']", 'bg-[#123456]/30', 'hover::p-2', '!', 'w-1/2', 'inset-x-1/2']
  const same = plain.every((t) => { const m = splitModifiers(t); return m.problem === null && m.important === '' && m.slash === '' })
  expect(same, 'on these tokens the modifier reader finds no modifier and no problem')
  const root = project({ ...BASE, 'app/A.tsx': 'export const A = ({ x }) => <div className={`md:p-[13px] hover:bg-[#123456] bg-[#123456]/30 ${x} p-2 w-1/2`}><p className={"p-2 " + x} /></div>\n' })
  const ret = await quiet(() => runLint({ root, audit: true }))
  expect(!ret.unreadClassExpressions && !/could not read/.test(dna(root, ['check', '--audit']).stdout.replace(/class expression.*glued.*/g, '')), 'nothing about modifiers is counted')
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n✗ important modifier and arbitrary opacity — ${failures} failed`); process.exit(1) }
console.log('\n✓ important modifier and arbitrary opacity — every class read, or counted as not read.')
