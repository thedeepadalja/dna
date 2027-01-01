#!/usr/bin/env node
/**
 * Issue #369 — `dna check --fix`: rewrite ONLY the findings with exactly one exact token answer.
 *
 *   1. what is rewritten: an arbitrary colour class one declared token holds (variants and an
 *      opacity modifier kept), and — with prefer-token on — a CSS colour value one custom
 *      property holds → var(--token); an @apply class too;
 *   2. what never is, each listed once with its reason: several holders, near only, an observed
 *      colour's display name, a value kept by hand, a token with another value under `.dark`,
 *      a class the project's Tailwind does not make, a style object, an ignored line, a compared
 *      string, an interpolated string, a colour that is part of a longer value, a spacing token;
 *   3. preview by default (unified diff, nothing written, exit 1), `--yes` writes, the second
 *      `--fix` is a fixed point, the re-check lists what remains;
 *   4. CRLF and a BOM kept byte for byte; a file changed between read and write is refused;
 *   5. the MCP `fix` field; flag combinations; a project with nothing to fix prints exactly what
 *      `dna check` prints.
 *
 * Offline: the project's Tailwind is a stub `tailwindcss` 3 package (the same shape
 * test/utility-classes.test.mjs uses) whose classes the fixture's config lists.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runLint, runFixes } from '../core/index.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { notFixedLines as notFixedText, linkProblem, NOT_FIXED } from '../core/fix.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const tmps = []
function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-check-fix-'))
  tmps.push(root)
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  return root
}
const dna = (root, args) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } })
const read = (root, f) => fs.readFileSync(path.join(root, f), 'utf8')
async function quiet(fn) {
  const log = console.log, err = console.error
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  console.error = (...a) => { out += a.join(' ') + '\n' }
  try { return { ret: await fn(), out } } finally { console.log = log; console.error = err }
}

// ── the stub Tailwind 3: a class is real only when the config's `extraClasses` lists it EXACTLY
// (variants and an opacity modifier included — `bg-brand` listed does not make `bg-brand/50`) ──
const TW3_STUB = {
  'node_modules/tailwindcss/package.json': JSON.stringify({ name: 'tailwindcss', version: '3.4.0' }),
  'node_modules/tailwindcss/resolveConfig.js': 'module.exports = (c) => c\n',
  'node_modules/tailwindcss/lib/lib/load-config.js': 'exports.loadConfig = (p) => require(p)\n',
  'node_modules/tailwindcss/lib/lib/setupContextUtils.js': `exports.createContext = (config) => {
  const all = { ...(config.extraClasses || {}) }
  return { all, getClassList: () => Object.keys(all), getClassOrder: (cs) => cs.map((c) => [c, 0n]) }
}
`,
  // #469 — an arbitrary colour class makes the CSS Tailwind makes for it (`bg-[#hex]` →
  // background-color: #hex), so `--fix` can compare the new class's CSS with it
  'node_modules/tailwindcss/lib/lib/generateRules.js': `const ARB_PROP = { bg: 'background-color', text: 'color', border: 'border-color', decoration: 'text-decoration-color', outline: 'outline-color', ring: '--tw-ring-color', shadow: '--tw-shadow-color' }
const arbitrary = (c) => { const m = /^(?:[a-z-]+:)*(bg|text|border|decoration|outline|ring|shadow)-\\[(#[0-9a-fA-F]{3,8})\\](?:\\/(\\d+))?$/.exec(c); return m ? ARB_PROP[m[1]] + ': ' + (m[3] ? 'color-mix(in oklab, ' + m[2] + ' ' + m[3] + '%, transparent)' : m[2]) : null }
exports.generateRules = (set, ctx) => { const out = []; for (const c of set) { const css = Object.hasOwn(ctx.all, c) ? ctx.all[c] : arbitrary(c); if (css) out.push([{}, { toString: () => '.x { ' + css + ' }' }]) } return out }
`,
}
const PKG = JSON.stringify({ name: 'fixture', private: true, devDependencies: { tailwindcss: '*' } })
const TW = ['tailwind', 'config', 'js'].join('.') // the fixture's theme config file name
const CONFIG = JSON.stringify({ engine: 'old', includePaths: ['app'], tokenSources: ['app/tokens.css', TW], rules: { 'prefer-token': { severity: 'warn' }, 'unknown-utility': { severity: 'off' }, 'contradicting-utilities': { severity: 'off' } } })
const TW_CONFIG = (colors, classes) => `module.exports = { theme: { extend: { colors: ${JSON.stringify(colors)} } }, extraClasses: ${JSON.stringify(classes)} }\n`
const IDENTITY = (entries) => `palette:\n${entries.map(([n, v, from = 'code']) => `  ${n}: { value: "${v}", from: ${from}, at: 2026-10-25 }`).join('\n')}\nscales:\n  spacing: { value: "4", from: code, at: 2026-10-25 }\n`
const base = (extra) => ({ 'package.json': PKG, ...TW3_STUB, 'ds-lint.config.json': CONFIG, ...extra })

console.log('\ncheck --fix (#369): exact token answers only, preview by default, --yes writes')

// ── 1 + 2. what is rewritten, and what never is ────────────────────────────────
{
  const root = project(base({
    [TW]: TW_CONFIG({ 'border-info': '#2f79da', 'no-class': '#123123', flip: '#222222' }, { 'bg-border-info': 'background-color: #2f79da', 'hover:text-border-info/50': 'color: color-mix(in oklab, #2f79da 50%, transparent)', 'bg-flip': 'background-color: #222222' }),
    'app/tokens.css': ':root {\n  --border-info: #2f79da;\n  --dup-a: #111111;\n  --dup-b: #111111;\n  --flip: #222222;\n  --pinned: #333333;\n}\n.dark { --flip: #eeeeee; }\n',
    '.dna/identity.yaml': IDENTITY([['border-info', '#2f79da'], ['dup-a', '#111111'], ['dup-b', '#111111'], ['seen', '#abcdef'], ['flip', '#222222'], ['pinned', '#333333', 'human'], ['no-class', '#123123']]),
    'app/App.tsx': [
      'export function App({ v, x }) {',
      '  return (',
      '    <div className="bg-[#2f79da] hover:text-[#2f79da]/50 border-[#111111] bg-[#abcdef] bg-[#222222] bg-[#333333] bg-[#123123] bg-[#2f79db]">',
      '      <p className={\'bg-[#2f79da]\' === v ? \'p-2\' : \'p-4\'} />',
      '      <p className={`bg-[#2f79da] ${x}`} />',
      '      <p style={{ color: \'#2f79da\' }} />',
      '      <p',
      '        // ds-lint-ignore-next-line prefer-token-class — kept on purpose',
      '        className="bg-[#2f79da]" />',
      '      <p className={"\\tbg-[#2f79da]"} />',
      '      <p className={"bg-[#2f79da] " + x} />',
      '      <p className="p-2',
      '        bg-[#2f79da]" />',
      '    </div>',
      '  )',
      '}',
      '',
    ].join('\n'),
    'app/app.css': '.a { color: #2f79da; }\n.b { border: 1px solid #2f79da; }\n.c { @apply bg-[#2f79da]; }\n.d { color: #2F79DA ; }\n',
  }))
  const { ret } = await quiet(() => runLint({ root, audit: true, fixes: true }))
  const plan = ret.fixPlan
  const edit = (file, from, to) => plan.edits.some((e) => e.file === file && e.from === from && e.to === to)
  expect(edit('app/App.tsx', 'bg-[#2f79da]', 'bg-border-info'), 'a class one declared token holds: bg-[#2f79da] → bg-border-info')
  expect(edit('app/App.tsx', 'hover:text-[#2f79da]/50', 'hover:text-border-info/50'), 'its variants and opacity modifier are kept: hover:text-[#2f79da]/50 → hover:text-border-info/50')
  expect(edit('app/app.css', '#2f79da', 'var(--border-info)'), 'with prefer-token on, a CSS colour value one custom property holds: #2f79da → var(--border-info)')
  expect(edit('app/app.css', 'bg-[#2f79da]', 'bg-border-info'), 'an @apply class: bg-[#2f79da] → bg-border-info')
  expect(edit('app/app.css', '#2F79DA', 'var(--border-info)'), 'a value with a space before its semicolon is a whole value: color: #2F79DA ; → var(--border-info)')
  const multi = plan.edits.find((e) => e.file === 'app/App.tsx' && e.line === 13)
  expect(multi && multi.from === 'bg-[#2f79da]' && multi.column === 9, `a className written over two lines: the rewrite is placed at the token's own line and column (13:9; got ${multi ? `${multi.line}:${multi.column}` : 'none'})`)
  expect(plan.edits.length === 6, `exactly those 6 rewrites (got ${plan.edits.length}: ${plan.edits.map((e) => `${e.file}:${e.line} ${e.from}`).join(', ')})`)
  const reason = (raw, line, file = 'app/App.tsx') => plan.notFixed.filter((n) => n.file === file && n.line === line && (n.raw === raw || String(n.value).startsWith(raw))).map((n) => n.reason)
  expect(reason('border-[#111111]', 3).join() === 'several-holders', 'never: a value two tokens hold (several holders)')
  expect(reason('bg-[#abcdef]', 3).join() === 'not-declared', 'never: an observed colour\'s display name (declared nowhere)')
  expect(reason('bg-[#222222]', 3).join() === 'other-values', 'never: a token with another value under .dark')
  expect(reason('bg-[#333333]', 3).join() === 'kept-by-hand', 'never: an identity entry kept by hand (from: human)')
  expect(reason('bg-[#123123]', 3).join() === 'not-a-class', 'never: a class the project\'s Tailwind does not make')
  expect(reason('bg-[#2f79db]', 3).join() === 'near-only', 'never: a value only near a token (near only)')
  // #470 — a compared string is not a class string: the one walk does not read it, so it gives no finding to rewrite
  expect(reason('bg-[#2f79da]', 4).length === 0 && !plan.edits.some((e) => e.file === 'app/App.tsx' && e.line === 4) && ![...ret.errors, ...ret.warnings].some((f) => f.file === 'app/App.tsx' && f.line === 4), 'never: a compared string (\'bg-[…]\' === v) is not read at all — no finding, no rewrite')
  expect(reason('bg-[#2f79da]', 5).join() === 'interpolated-string', 'never: inside an interpolated string')
  expect(reason('color', 6).join() === 'style-object', 'never: inside a style object')
  expect(reason('bg-[#2f79da]', 9).join() === 'ignored', 'never: a line with a ds-lint-ignore')
  expect(reason('bg-[#2f79da]', 10).join() === 'escaped-string', 'never: a string whose source holds an escape sequence ("\\tbg-[…]")')
  expect(reason('bg-[#2f79da]', 11).join() === 'interpolated-string', 'never: a string joined with + ("bg-[…] " + x)')
  expect(!plan.edits.some((e) => e.file === 'app/App.tsx' && (e.line === 10 || e.line === 11)), '...and nothing on those lines is rewritten')
  expect(reason('border', 2, 'app/app.css').join() === 'not-whole-value', 'never: a colour that is part of a longer value')
  const counted = new Map()
  for (const n of plan.notFixed) { const k = `${n.file}:${n.line}:${n.raw}:${n.value}`; counted.set(k, (counted.get(k) ?? 0) + 1) }
  expect([...counted.values()].every((n) => n === 1), 'each finding not fixed is listed once')
  // the MCP finding carries `fix` exactly when there is a rewrite
  const withFix = [...ret.errors, ...ret.warnings].filter((f) => f.fix)
  expect(withFix.length === 6 && withFix.every((f) => typeof f.fix.line === 'number' && typeof f.fix.column === 'number' && f.fix.from && f.fix.to), 'every rewritten finding carries fix: { file, line, column, from, to }')
  const appLines = read(root, 'app/App.tsx').split('\n')
  expect(withFix.every((f) => { const l = (f.fix.file === 'app/App.tsx' ? appLines : read(root, f.fix.file).split('\n'))[f.fix.line - 1]; return l.slice(f.fix.column - 1, f.fix.column - 1 + f.fix.from.length) === f.fix.from }), 'fix.from is the text at that line and 1-based column')
  const log = read(root, '.dna/log.jsonl')
  expect(!log.includes('"fix"'), 'the log carries no fix field (it is the same with and without fixes)')
  // the spacing axis is listed, never rewritten
  const sp = project(base({ [TW]: TW_CONFIG({}, {}), 'app/tokens.css': ':root { --a: #2f79da; }\n', '.dna/identity.yaml': IDENTITY([['a', '#2f79da']]).replace('  spacing: { value: "4", from: code, at: 2026-10-25 }', '  spacing: { value: "4", from: code, at: 2026-10-25 }\n  spacingScale: [16]'), 'app/A.tsx': 'export const A = () => <div className="p-[16px]" />\n' }))
  const s = (await quiet(() => runLint({ root: sp, audit: true, fixes: true }))).ret.fixPlan
  expect(s.edits.length === 0 && s.notFixed.some((n) => n.reason === 'not-colour' && n.raw === 'p-[16px]'), 'never: a spacing prefer-token-class finding (not a colour), listed with its reason')
  expect(notFixedText(s.notFixed).filter((l) => /colours only/.test(l)).every((l) => l.split('colours only').length === 2 && !/not a colour: this version/.test(l)), 'the not-colour reason says "colours only" once')
}
// #470 — the strings the one class-string walk now reads: a plain literal in cn(), a ternary
// branch, the right of &&, a clsx key and a string inside ${…} are rewritten at their own line and
// column; a template with ${…}, a string joined with + and an escaped string stay refused; an
// object value is not read at all
{
  const src = [
    'export function App({ on, x }) {',
    '  return (<>',
    '    <p className={cn(\'bg-[#2f79da]\', x)} />',
    '    <p className={on ? \'bg-[#2f79da]\' : \'p-2\'} />',
    '    <p className={cn(',
    '      \'p-2\',',
    '      on && \'bg-[#2f79da]\',',
    '      `bg-[#2f79da] ${x}`,',
    '      \'bg-[#2f79da] \' + x,',
    '      { \'bg-[#2f79da]\': on },',
    '      \'\\tbg-[#2f79da]\',',
    '    )} />',
    '    <p className={`${on ? \'bg-[#2f79da]\' : \'\'}`} />',
    '    <p className={cn({ a: \'bg-[#2f79da]\' })} />',
    '    <p className={`${on ? \'bg-[#2f79da]\' : \'\'}/50`} />',
    '    <p className={`hover:${on ? \'bg-[#2f79da]\' : \'\'}`} />',
    '    <p className={`${on ? \'p-2 bg-[#2f79da]\' : \'\'} m-1`} />',
    '    <p className={`${on ? \'bg-[#2f79da] p-2\' : \'\'}/50`} />',
    '  </>)',
    '}',
    '',
  ].join('\n')
  const root = project({ ...FIXABLE(), 'app/app.css': '', 'app/App.tsx': src })
  const { ret } = await quiet(() => runLint({ root, audit: true, fixes: true }))
  const plan = ret.fixPlan
  const at = (line) => plan.edits.filter((e) => e.file === 'app/App.tsx' && e.line === line)
  const lines = src.split('\n')
  const placed = (e) => lines[e.line - 1].slice(e.column - 1, e.column - 1 + e.from.length) === e.from
  expect(at(3).length === 1 && at(3)[0].to === 'bg-border-info' && placed(at(3)[0]), "cn('bg-[#2f79da]', x): the cn() argument is rewritten, at its own column")
  expect(at(4).length === 1 && at(4)[0].column === lines[3].indexOf('bg-[#2f79da]') + 1, "on ? 'bg-[#2f79da]' : 'p-2': the ternary branch is rewritten, at its own column")
  expect(at(7).length === 1 && at(7)[0].column === 14 && placed(at(7)[0]), `a multi-line cn(): the && argument is rewritten on its own line and column (7:14; got ${at(7).map((e) => `${e.line}:${e.column}`)})`)
  expect(at(10).length === 1 && placed(at(10)[0]), "clsx-style object key { 'bg-[#2f79da]': on } is rewritten")
  expect(at(13).length === 1 && placed(at(13)[0]), "a string inside a template's ${…} is rewritten")
  const reason = (line) => plan.notFixed.filter((n) => n.file === 'app/App.tsx' && n.line === line).map((n) => n.reason).join()
  expect(reason(8) === 'interpolated-string' && reason(9) === 'interpolated-string' && reason(11) === 'escaped-string', `a template with \${…}, a string joined with + and an escaped string stay refused (got ${reason(8)} / ${reason(9)} / ${reason(11)})`)
  expect(![...ret.errors, ...ret.warnings].some((f) => f.file === 'app/App.tsx' && f.line === 14), 'an object value (cn({ a: … })) is not read: no finding')
  // #470 review — a ${…} glued to the template's static text: the class is bg-[#2f79da]/50 or
  // hover:bg-[#2f79da], which Tailwind was never asked about, so no finding and no rewrite
  expect(at(15).length === 0 && at(16).length === 0 && ![...ret.errors, ...ret.warnings].some((f) => f.file === 'app/App.tsx' && (f.line === 15 || f.line === 16)), "`${on ? 'bg-[…]' : ''}/50` and `hover:${…}`: the glued string gives no finding, so nothing is rewritten")
  expect(at(17).length === 1 && placed(at(17)[0]), "`${on ? 'p-2 bg-[…]' : ''} m-1`: separated by whitespace, the inner string is rewritten")
  expect(at(18).length === 0 && reason(18) === 'interpolated-string', `\`\${on ? 'bg-[…] p-2' : ''}/50\`: the glued string's whole first class is read but refused as interpolated (got ${reason(18)})`)
  expect(plan.edits.length === 6, `exactly 6 rewrites (got ${plan.edits.length})`)
  const yes = dna(root, ['check', '--audit', '--only=lint', '--fix', '--yes'])
  const after = read(root, 'app/App.tsx').split('\n')
  expect(yes.status === 0 && [3, 4, 7, 10, 13, 17].every((l) => after[l - 1] === lines[l - 1].replace('bg-[#2f79da]', 'bg-border-info')) && [8, 9, 11, 14, 15, 16, 18].every((l) => after[l - 1] === lines[l - 1]), '--yes writes exactly those 6 and leaves the refused and glued lines byte for byte')
  const again = (await quiet(() => runLint({ root, audit: true, fixes: true }))).ret.fixPlan
  expect(again.edits.length === 0, 'the second --fix is a fixed point')
}
// #473 — a cva(…) declared outside JSX: its base, a variant value and a compound class are
// rewritten at their own line and column, with every gate unchanged (a + string stays refused);
// a variant name, a value key and defaultVariants are never read, so never rewritten
{
  const src = [
    'import { cva } from "class-variance-authority"', // 1
    'export const button = cva("p-2 bg-[#2f79da]", {', // 2 base
    '  variants: {', // 3
    '    tone: {', // 4
    '      brand: "bg-[#2f79da] p-1",', // 5 a variant value
    '      joined: "bg-[#2f79da] " + x,', // 6 + : refused
    '      "bg-[#2f79da]": "p-2",', // 7 a value key: not read
    '    },', // 8
    '  },', // 9
    '  compoundVariants: [{ tone: "bg-[#2f79da]", class: "m-1 bg-[#2f79da]" }],', // 10 condition not read, class read
    '  defaultVariants: { tone: "bg-[#2f79da]" },', // 11 not read
    '})', // 12
    '',
  ].join('\n')
  const root = project({ ...FIXABLE(), 'app/app.css': '', 'app/button.tsx': src })
  const { ret } = await quiet(() => runLint({ root, audit: true, fixes: true }))
  const plan = ret.fixPlan
  const lines = src.split('\n')
  const at = (line) => plan.edits.filter((e) => e.file === 'app/button.tsx' && e.line === line)
  const placed = (e) => lines[e.line - 1].slice(e.column - 1, e.column - 1 + e.from.length) === e.from
  expect([2, 5].every((l) => at(l).length === 1 && placed(at(l)[0]) && at(l)[0].to === 'bg-border-info'), 'cva base and a variant value: rewritten at their own line and column')
  expect(at(10).length === 1 && at(10)[0].column === lines[9].lastIndexOf('bg-[#2f79da]') + 1, `compoundVariants class: rewritten, the condition beside it is not (got ${at(10).map((e) => e.column)})`)
  const reason = (line) => plan.notFixed.filter((n) => n.file === 'app/button.tsx' && n.line === line).map((n) => n.reason).join()
  expect(reason(6) === 'interpolated-string', `a + string in a variant value stays refused (got ${reason(6)})`)
  expect(at(7).length === 0 && at(11).length === 0 && ![...ret.errors, ...ret.warnings].some((f) => f.file === 'app/button.tsx' && (f.line === 7 || f.line === 11)), 'a value key and defaultVariants: no finding, nothing rewritten')
  const yes = dna(root, ['check', '--audit', '--only=lint', '--fix', '--yes'])
  const after = read(root, 'app/button.tsx').split('\n')
  const rewritten = (l) => (l === 10 ? lines[l - 1].slice(0, lines[l - 1].lastIndexOf('bg-[#2f79da]')) + 'bg-border-info' + lines[l - 1].slice(lines[l - 1].lastIndexOf('bg-[#2f79da]') + 12) : lines[l - 1].replace('bg-[#2f79da]', 'bg-border-info'))
  expect(yes.status === 0 && [2, 5, 10].every((l) => after[l - 1] === rewritten(l)) && [6, 7, 11].every((l) => after[l - 1] === lines[l - 1]), `--yes writes the 3 cva rewrites and leaves the rest byte for byte (exit ${yes.status})`)
}
// #473 review — a `classHelpers` helper: --fix reads it with the config's helpers, as the check does
{
  const src = 'export const App = ({ on }) => <div className={myCn("p-2 bg-[#2f79da]", on && "bg-[#2f79da]")}>x</div>\n'
  const root = project({ ...FIXABLE(), 'ds-lint.config.json': JSON.stringify({ ...JSON.parse(CONFIG), classHelpers: ['myCn'] }), 'app/app.css': '', 'app/App.tsx': src })
  const { ret } = await quiet(() => runLint({ root, audit: true, fixes: true }))
  const edits = ret.fixPlan.edits.filter((e) => e.file === 'app/App.tsx')
  expect(edits.length === 2 && edits.every((e) => e.to === 'bg-border-info'), `myCn("…") listed in classHelpers: both of its classes are rewritten (got ${edits.length})`)
  const yes = dna(root, ['check', '--audit', '--only=lint', '--fix', '--yes'])
  expect(yes.status === 0 && read(root, 'app/App.tsx') === src.replaceAll('bg-[#2f79da]', 'bg-border-info'), `--yes writes them (exit ${yes.status})`)
}
// #482 — a cva(…) imported from a module the config lists in `variantModules`: --fix rewrites it
// with every gate unchanged (a + string stays refused); an unlisted module's cva is untouched
{
  const src = [
    'import { cva } from "@/lib/cva"', // 1
    'export const button = cva("p-2 bg-[#2f79da]", {', // 2 base
    '  variants: { tone: { brand: "bg-[#2f79da] p-1", joined: "bg-[#2f79da] " + x } },', // 3 a value; a + string
    '  compoundVariants: [{ tone: "bg-[#2f79da]", class: "m-1 bg-[#2f79da]" }],', // 4 condition not read, class read
    '})', // 5
    '',
  ].join('\n')
  const other = src.replace('@/lib/cva', '@/lib/unlisted')
  const cfg = (extra) => JSON.stringify({ ...JSON.parse(CONFIG), ...extra })
  const root = project({ ...FIXABLE(), 'ds-lint.config.json': cfg({ variantModules: { '@/lib/cva': 'cva' } }), 'app/app.css': '', 'app/button.tsx': src, 'app/other.tsx': other })
  const { ret } = await quiet(() => runLint({ root, audit: true, fixes: true }))
  const plan = ret.fixPlan
  const at = (file, line) => plan.edits.filter((e) => e.file === file && e.line === line)
  expect([2, 3, 4].every((l) => at('app/button.tsx', l).length === 1 && at('app/button.tsx', l)[0].to === 'bg-border-info'), 'a listed module\'s cva: base, a variant value and a compound class are rewritten')
  expect(plan.notFixed.some((n) => n.file === 'app/button.tsx' && n.line === 3 && n.reason === 'interpolated-string'), 'a + string in its variant value stays refused')
  expect(plan.edits.every((e) => e.file !== 'app/other.tsx'), 'an unlisted module\'s cva: nothing rewritten')
  const yes = dna(root, ['check', '--audit', '--only=lint', '--fix', '--yes'])
  const after = read(root, 'app/button.tsx').split('\n')
  expect(yes.status === 0 && after[1] === 'export const button = cva("p-2 bg-border-info", {' && after[3] === '  compoundVariants: [{ tone: "bg-[#2f79da]", class: "m-1 bg-border-info" }],' && after[2].endsWith('"bg-[#2f79da] " + x } },') && read(root, 'app/other.tsx') === other, `--yes writes the listed module's rewrites and leaves the rest byte for byte (exit ${yes.status})`)
}
// B1 — the EXACT class is asked of Tailwind: `bg-brand` made does not mean `hover:bg-brand/50` is
// (Tailwind 3 applies no opacity to a `var()` colour without <alpha-value>)
{
  const root = project(base({
    [TW]: TW_CONFIG({ brand: 'var(--brand)' }, { 'bg-brand': 'background-color: var(--brand)', 'hover:bg-brand': 'background-color: var(--brand)' }),
    'app/tokens.css': ':root { --brand: #2f79da; }\n',
    '.dna/identity.yaml': IDENTITY([['brand', '#2f79da']]),
    'app/A.tsx': 'export const A = () => <div className="bg-[#2f79da] hover:bg-[#2f79da]/50">x</div>\n',
  }))
  const plan = (await quiet(() => runLint({ root, audit: true, fixes: true }))).ret.fixPlan
  const op = plan.notFixed.find((n) => n.raw === 'hover:bg-[#2f79da]')
  expect(plan.edits.length === 1 && plan.edits[0].to === 'bg-brand', 'the class Tailwind makes is rewritten (bg-[#2f79da] → bg-brand)')
  expect(op?.reason === 'not-a-class' && /hover:bg-brand\/50/.test(op.detail), `never: an opacity class Tailwind does not make — hover:bg-[#2f79da]/50 is refused, naming hover:bg-brand/50 (got ${JSON.stringify(op)})`)
}
// tailwind-not-asked — no Tailwind installed: nothing is rewritten as a class, and it says why
{
  const root = project({ 'package.json': PKG, 'ds-lint.config.json': CONFIG, [TW]: TW_CONFIG({ brand: '#2f79da' }, {}), 'app/tokens.css': ':root { --brand: #2f79da; }\n', '.dna/identity.yaml': IDENTITY([['brand', '#2f79da']]), 'app/A.tsx': 'export const A = () => <div className="bg-[#2f79da]">x</div>\n' })
  const plan = (await quiet(() => runLint({ root, audit: true, fixes: true }))).ret.fixPlan
  expect(plan.edits.length === 0 && plan.notFixed.some((n) => n.reason === 'tailwind-not-asked' && /tailwind-not-installed/.test(n.detail)), 'never: a class when Tailwind could not be asked (not installed) — named, with the reason')
}
// B3 — a bare channel triple a theme colour wraps is not "another value"
{
  const root = project(base({
    [TW]: TW_CONFIG({ brand: 'hsl(var(--brand))' }, { 'bg-brand': 'background-color: hsl(var(--brand))' }),
    'app/tokens.css': ':root {\n  --brand: 213 70% 52%;\n}\n',
    '.dna/identity.yaml': IDENTITY([['brand', '#2f7cda']]),
    'app/A.tsx': 'export const A = () => <div className="bg-[#2f7cda]">x</div>\n',
  }))
  const plan = (await quiet(() => runLint({ root, audit: true, fixes: true }))).ret.fixPlan
  const n = plan.notFixed.find((x) => x.raw === 'bg-[#2f7cda]')
  expect(n?.reason === 'value-not-read' && /bare channel triple/.test(n.detail) && /app\/tokens\.css:2/.test(n.detail) && !/another value/.test(n.detail), `a shadcn channel triple (--brand: 213 70% 52%) is named as one dna does not read as a colour, never as another value (got ${JSON.stringify(n)})`)
}
// B2 — links: never written through; one file planned once
{
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-check-fix-outside-'))
  tmps.push(outside)
  const CLS = 'export const A = () => <div className="bg-[#2f79da]">x</div>\n'
  fs.writeFileSync(path.join(outside, 'Shared.tsx'), CLS)
  const root = project({ ...FIXABLE(), 'app/app.css': '', 'app/App.tsx': CLS, 'app/H1.tsx': CLS })
  fs.symlinkSync(path.join(outside, 'Shared.tsx'), path.join(root, 'app/Shared.tsx'))
  fs.symlinkSync('App.tsx', path.join(root, 'app/Inner.tsx'))
  fs.linkSync(path.join(root, 'app/H1.tsx'), path.join(root, 'app/H2.tsx'))
  const r = dna(root, ['check', '--audit', '--only=lint', '--fix', '--yes'])
  // #613: a link leading out of the repository is not read at all, so it has no finding to fix; it is named as not read
  expect(read(outside, 'Shared.tsx') === CLS && /file\(s\) or folder\(s\) not read .*app\/Shared\.tsx \(a link leading outside the repository\)/.test(r.stdout), 'a link to a file outside the project is never written through (nor read), and is named')
  expect(/app\/Inner\.tsx:1 {2}prefer-token-class {2}bg-\[#2f79da\] — a link: its path leads through a link to app\/App\.tsx/.test(r.stdout) && read(root, 'app/App.tsx').includes('bg-border-info'), 'a link inside the project is refused by name; the file it points at is rewritten under its own path')
  expect(/app\/H2\.tsx:1 {2}prefer-token-class {2}bg-\[#2f79da\] — the same file as another path: it is the same file as app\/H1\.tsx/.test(r.stdout) && read(root, 'app/H1.tsx').includes('bg-border-info'), 'two paths to one file (a hard link): planned once, the second named')
  expect(r.status === 0 && !/changed since dna read it/.test(r.stdout), `no false "changed since dna read it", exit 0 (got ${r.status})`)
}
// B2 at the write — a planned file swapped for a link (same bytes) while the question is open
{
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-check-fix-race-'))
  tmps.push(outside)
  const root = project({ ...FIXABLE(), 'app/app.css': '' })
  const lintOpts = { root, audit: true }
  const r1 = (await quiet(() => runLint({ ...lintOpts, fixes: true }))).ret
  const target = path.join(root, 'app/App.tsx'), out = path.join(outside, 'Elsewhere.tsx')
  const bytes = fs.readFileSync(target)
  const { ret, out: printed } = await quiet(() => runFixes({ root, plan: r1.fixPlan, ask: async () => { fs.writeFileSync(out, bytes); fs.rmSync(target); fs.symlinkSync(out, target); return 'y' }, lintOpts, lint: runLint }))
  expect(fs.readFileSync(out).equals(bytes) && ret.settled.written.length === 0 && ret.settled.refused.some((x) => x.file === 'app/App.tsx' && /through a link to .*outside the project/.test(x.why)) && /✗ not written: app\/App\.tsx — its path leads through a link/.test(printed), 'a file swapped for a link to an outside file after planning is refused at the write; the outside file is unchanged')
  expect(ret.unwritten, '...and the run counts it as not written (exit 1)')
}
// a path that cannot be resolved any more is "no longer there", not "a link"
{
  const root = project(FIXABLE())
  const g = linkProblem(root, 'app/Missing.tsx')
  expect(g?.reason === 'gone' && /no longer there/.test(g.detail) && NOT_FIXED[g.reason] === 'no longer there', `a missing file is named as no longer there (got ${JSON.stringify(g)})`)
  fs.symlinkSync('Nowhere.tsx', path.join(root, 'app/Dangling.tsx'))
  expect(linkProblem(root, 'app/Dangling.tsx')?.reason === 'gone', 'a link to nothing is no longer there too')
}
// a BOM is not a column: the MCP fix on line 1 of a file with a BOM
{
  const tsx = '﻿export const App = () => <div className="bg-[#2f79da]">x</div>\n'
  const root = project({ ...FIXABLE(), 'app/app.css': '', 'app/App.tsx': tsx })
  const tools = {}
  checkToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root }))
  const res = JSON.parse((await tools.dna_check({ audit: true, cwd: root, only: ['lint'] })).content[0].text)
  const f = res.findings.find((x) => x.rule === 'prefer-token-class')
  const want = tsx.slice(1).indexOf('bg-[#2f79da]') + 1
  expect(f?.fix?.line === 1 && f.fix.column === want, `dna_check: on line 1 of a file with a BOM, fix.column does not count the BOM (${want}; got ${f?.fix?.column})`)
}
// (c) + (d) — a lone CR: escaped in the preview, and the fix position numbered as the finding's line is
{
  const tsx = 'const n = 1\rexport const A = () => <div className="bg-[#2f79da]\r">x</div>\n'
  const root = project({ ...FIXABLE(), 'app/app.css': '', 'app/App.tsx': tsx })
  const pre = dna(root, ['check', '--audit', '--only=lint', '--fix'])
  expect(pre.stdout.includes('bg-border-info\\r">x</div>') && !/\r(?!\n)/.test(pre.stdout), 'the preview shows a lone CR as \\r, never the byte itself')
  const { ret } = await quiet(() => runLint({ root, audit: true, fixes: true }))
  const f = ret.warnings.find((w) => w.fix)
  const col = tsx.indexOf('bg-[#2f79da]') - tsx.indexOf('\r') // 1-based column after the lone CR that ends TypeScript's line 1
  expect(f && f.line === 2 && f.fix.line === 2 && f.fix.column === col, `the fix is on the finding's line (2) at its column counted from the lone CR (${col}; got ${f ? `${f.fix.line}:${f.fix.column}` : 'none'})`)
  const yes = dna(root, ['check', '--audit', '--only=lint', '--fix', '--yes'])
  expect(yes.status === 0 && fs.readFileSync(path.join(root, 'app/App.tsx')).equals(Buffer.from(tsx.replace('bg-[#2f79da]', 'bg-border-info'))), 'the bytes written keep the lone CRs exactly')
}

// ── 3. preview, --yes, the fixed point, the re-check ──────────────────────────
function FIXABLE() {
  return base({
    [TW]: TW_CONFIG({ 'border-info': '#2f79da' }, { 'bg-border-info': 'background-color: #2f79da' }),
    'app/tokens.css': ':root {\n  --border-info: #2f79da;\n}\n',
    '.dna/identity.yaml': IDENTITY([['border-info', '#2f79da']]),
    'app/App.tsx': 'export const App = () => <div className="p-2 bg-[#2f79da]">x</div>\n',
    'app/app.css': '.a { color: #2f79da; }\n',
  })
}
{
  const root = project(FIXABLE())
  const before = { tsx: read(root, 'app/App.tsx'), css: read(root, 'app/app.css') }
  const plain = dna(root, ['check', '--audit', '--only=lint'])
  expect(plain.status === 0, `the project's plain check exits 0 (warnings only; got ${plain.status})`)
  const pre = dna(root, ['check', '--audit', '--only=lint', '--fix'])
  expect(pre.status === 1, `--fix without --yes exits 1 when something would change (got ${pre.status})`)
  expect(read(root, 'app/App.tsx') === before.tsx && read(root, 'app/app.css') === before.css, '--fix without --yes writes nothing')
  expect(/--- a\/app\/App\.tsx\n\+\+\+ b\/app\/App\.tsx\n@@ -1,1 \+1,1 @@\n-export const App = \(\) => <div className="p-2 bg-\[#2f79da\]">x<\/div>\n\+export const App = \(\) => <div className="p-2 bg-border-info">x<\/div>\n/.test(pre.stdout), 'the preview is a unified diff of each file')
  expect(pre.stdout.includes('nothing written') && pre.stdout.includes('dna check --audit --only=lint --fix --yes'), 'the preview says nothing was written, and names the command that writes')
  const yes = dna(root, ['check', '--audit', '--only=lint', '--fix', '--yes'])
  expect(yes.status === 0, `--fix --yes exits with the re-check's code (0; got ${yes.status})`)
  expect(read(root, 'app/App.tsx') === before.tsx.replace('bg-[#2f79da]', 'bg-border-info') && read(root, 'app/app.css') === '.a { color: var(--border-info); }\n', '--fix --yes writes exactly the previewed changes')
  expect(/✓ wrote 2 changes to 2 files/.test(yes.stdout) && /checked again: 0 error\(s\), \d+ warning\(s\) in this run's scope; none in the files written/.test(yes.stdout), 'it says what it wrote, and re-checks the fixed files')
  const again = dna(root, ['check', '--audit', '--only=lint', '--fix'])
  expect(again.status === 0 && !again.stdout.includes('dna check --fix —') && read(root, 'app/App.tsx').includes('bg-border-info'), 'a second --fix is a fixed point: no changes, exit 0')
  // nothing to fix: byte-identical output to the plain check (once the first runs' ledger lines are in)
  dna(root, ['check', '--audit', '--only=lint'])
  const p = dna(root, ['check', '--audit', '--only=lint']), f = dna(root, ['check', '--audit', '--only=lint', '--fix'])
  expect(p.stdout === f.stdout && p.stderr === f.stderr && p.status === f.status, 'a project with nothing to fix: --fix prints exactly what dna check prints, same exit')
  // and the same with every step (no --only)
  const p2 = dna(root, ['check']), f2 = dna(root, ['check', '--fix'])
  expect(p2.stdout === f2.stdout && p2.status === f2.status, 'diff mode, every step: --fix with nothing to fix prints exactly what dna check prints')
}
{
  // the re-check lists what remains in the files written
  const root = project({ ...FIXABLE(), 'app/App.tsx': 'export const App = () => <div className="bg-[#2f79da] p-[13px]">x</div>\n' })
  const yes = dna(root, ['check', '--audit', '--only=lint', '--fix', '--yes'])
  expect(yes.status === 1 && /in the files written, 1 finding remains:\n {4}ERROR {2}arbitrary-values +app\/App\.tsx:1 {2}p-\[13px\]/.test(yes.stdout), 'the re-check lists the finding that remains in a fixed file')
}
{
  // an error the fix removes: the first run would exit 1, the re-check exits 0 — and that is the exit code
  const cfg = JSON.parse(CONFIG)
  cfg.rules['prefer-token-class'] = { severity: 'error' }
  const root = project({ ...FIXABLE(), 'ds-lint.config.json': JSON.stringify(cfg) })
  expect(dna(root, ['check', '--audit', '--only=lint']).status === 1, 'with prefer-token-class at error, the plain check exits 1')
  const yes = dna(root, ['check', '--audit', '--only=lint', '--fix', '--yes'])
  expect(yes.status === 0 && read(root, 'app/App.tsx').includes('bg-border-info'), `--fix --yes exits with the re-check's code once the error is fixed (0; got ${yes.status})`)
}
{
  // a token only a CSS custom property declares (no theme colour) is a declared name too
  const root = project({ ...FIXABLE(), [TW]: TW_CONFIG({}, { 'bg-cssonly': 'background-color: #0a0a0a' }), 'app/tokens.css': ':root { --cssonly: #0a0a0a; }\n', '.dna/identity.yaml': IDENTITY([['cssonly', '#0a0a0a']]), 'app/App.tsx': 'export const App = () => <div className="bg-[#0a0a0a]">x</div>\n', 'app/app.css': '' })
  const plan = (await quiet(() => runLint({ root, audit: true, fixes: true }))).ret.fixPlan
  expect(plan.edits.length === 1 && plan.edits[0].to === 'bg-cssonly', 'a token declared only as a CSS custom property is rewritten when your Tailwind makes its class')
}

// #472 — a CSS value with a comment in it is part of a longer value: refused, its bytes kept
{
  const css = '.a { color: #2f79da; }\n.e { color: #2f79da /* brand */; }\n'
  const root = project({ ...FIXABLE(), 'app/App.tsx': 'export const App = () => <div>x</div>\n', 'app/app.css': css })
  const plan = (await quiet(() => runLint({ root, audit: true, fixes: true }))).ret.fixPlan
  const e = plan.notFixed.filter((n) => n.file === 'app/app.css' && n.line === 2)
  expect(e.length === 1 && e[0].reason === 'not-whole-value' && NOT_FIXED[e[0].reason] === 'part of a longer value', `color: #2f79da /* brand */ is not fixed: part of a longer value (got ${JSON.stringify(e)})`)
  expect(!plan.edits.some((x) => x.file === 'app/app.css' && x.line === 2) && plan.edits.some((x) => x.file === 'app/app.css' && x.line === 1), '...and only the plain color: #2f79da on line 1 is rewritten')
  const r = dna(root, ['check', '--audit', '--only=lint', '--fix', '--yes'])
  expect(fs.readFileSync(path.join(root, 'app/app.css'), 'utf8') === css.replace('color: #2f79da;', 'color: var(--border-info);') && /part of a longer value/.test(r.stdout), `--fix --yes: line 2 is byte-for-byte as it was, and the refusal is printed (status ${r.status})`)
}

// ── terminal consent (the injected `ask`, as bin/dna.mjs passes ttyAsker's) ────
{
  const root = project(FIXABLE())
  const before = read(root, 'app/App.tsx')
  const lintOpts = { root, audit: true }
  const r1 = (await quiet(() => runLint({ ...lintOpts, fixes: true }))).ret
  let asked = 0
  const no = (await quiet(() => runFixes({ root, plan: r1.fixPlan, ask: async () => { asked++; return 'n' }, lintOpts, lint: runLint }))).ret
  expect(asked === 1 && no.settled.outcome === 'declined' && no.unwritten && read(root, 'app/App.tsx') === before, 'at a terminal: asked once after the preview; no (the default) writes nothing')
  const eof = (await quiet(() => runFixes({ root, plan: r1.fixPlan, ask: async () => null, lintOpts, lint: runLint }))).ret
  expect(eof.settled.outcome === 'declined' && read(root, 'app/App.tsx') === before, 'end of input (Ctrl-D) is no')
  const y = (await quiet(() => runFixes({ root, plan: r1.fixPlan, ask: async () => 'y', lintOpts, lint: runLint }))).ret
  expect(y.settled.outcome === 'written' && !y.unwritten && y.recheck && read(root, 'app/App.tsx').includes('bg-border-info'), 'yes at the prompt writes, then re-checks')
}

// ── 4. bytes: CRLF and a BOM kept; a file changed between read and write refused ──
{
  const BOM = '﻿'
  const tsx = `${BOM}export const App = () => (\r\n  <div className="bg-[#2f79da]">x</div>\r\n)\r\n`
  const css = `${BOM}.a {\r\n  color: #2f79da;\r\n}\r\n.b { color: #2f79da }`
  const root = project({ ...FIXABLE(), 'app/App.tsx': tsx, 'app/app.css': css })
  const r = dna(root, ['check', '--audit', '--only=lint', '--fix', '--yes'])
  const gotTsx = fs.readFileSync(path.join(root, 'app/App.tsx')), gotCss = fs.readFileSync(path.join(root, 'app/app.css'))
  expect(r.status === 0 && gotTsx.equals(Buffer.from(tsx.replace('bg-[#2f79da]', 'bg-border-info'), 'utf8')), 'a .tsx file with a BOM and CRLF line endings: only the class changes, every other byte kept')
  expect(gotCss.equals(Buffer.from(css.replaceAll('#2f79da', 'var(--border-info)'), 'utf8')), 'a stylesheet with a BOM, CRLF and no final newline: only the values change, every other byte kept')
}
{
  const root = project(FIXABLE())
  const lintOpts = { root, audit: true }
  const r1 = (await quiet(() => runLint({ ...lintOpts, fixes: true }))).ret
  const edited = 'export const App = () => <div className="bg-[#2f79da] mt-2">edited while asked</div>\n'
  const { ret, out } = await quiet(() => runFixes({ root, plan: r1.fixPlan, ask: async () => { fs.writeFileSync(path.join(root, 'app/App.tsx'), edited); return 'y' }, lintOpts, lint: runLint }))
  expect(read(root, 'app/App.tsx') === edited && ret.settled.refused.some((x) => x.file === 'app/App.tsx' && /changed since dna read it/.test(x.why)) && /✗ not written: app\/App\.tsx — it changed since dna read it/.test(out), 'a file changed between read and write is not written, and is named')
  expect(read(root, 'app/app.css') === '.a { color: var(--border-info); }\n' && ret.unwritten, 'the other file is still written; the run counts the refused one as not written (exit 1)')
  // a file that is not valid UTF-8 is not rewritten
  const bad = project(FIXABLE())
  const raw = Buffer.concat([Buffer.from('export const App = () => <div className="bg-[#2f79da]">'), Buffer.from([0xff, 0xfe]), Buffer.from('</div>\n')])
  fs.writeFileSync(path.join(bad, 'app/App.tsx'), raw)
  const r2 = dna(bad, ['check', '--audit', '--only=lint', '--fix', '--yes'])
  expect(fs.readFileSync(path.join(bad, 'app/App.tsx')).equals(raw) && /not written: app\/App\.tsx — its bytes are not valid UTF-8/.test(r2.stdout) && r2.status === 1, 'a file whose bytes are not valid UTF-8 is not rewritten, and is named')
}

// ── 5. MCP, flags, help ───────────────────────────────────────────────────────
{
  const root = project(FIXABLE())
  const tools = {}
  checkToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root }))
  const res = JSON.parse((await tools.dna_check({ audit: true, cwd: root, only: ['lint'] })).content[0].text)
  const f = res.findings.find((x) => x.rule === 'prefer-token-class')
  const c = res.findings.find((x) => x.rule === 'prefer-token')
  expect(f?.fix && f.fix.file === 'app/App.tsx' && f.fix.line === 1 && f.fix.from === 'bg-[#2f79da]' && f.fix.to === 'bg-border-info' && f.fix.column === 'export const App = () => <div className="p-2 '.length + 1, `dna_check: a class finding carries fix { file, line, column, from, to } (got ${JSON.stringify(f?.fix)})`)
  expect(c?.fix?.to === 'var(--border-info)' && c.fix.from === '#2f79da', 'dna_check: a CSS literal finding carries its var() fix')
  expect(read(root, 'app/App.tsx').includes('bg-[#2f79da]'), 'dna_check writes nothing (no write tool)')
  const several = project({ ...FIXABLE(), 'app/tokens.css': ':root { --border-info: #2f79da; --b2: #2f79da; }\n', '.dna/identity.yaml': IDENTITY([['border-info', '#2f79da'], ['b2', '#2f79da']]) })
  const t2 = {}
  checkToolGroup.register({ tool: (name, _d, _s, handler) => { t2[name] = handler } }, async () => ({ root: several }))
  const res2 = JSON.parse((await t2.dna_check({ audit: true, cwd: several, only: ['lint'] })).content[0].text)
  expect(res2.findings.filter((x) => x.rule === 'prefer-token-class').every((x) => !('fix' in x)), 'dna_check: no fix field where there is no exact rewrite (several holders)')
}
{
  const root = project(FIXABLE())
  const only = dna(root, ['check', '--only=cn', '--fix'])
  expect(only.status === 1 && /--fix rewrites what the lint step finds, and --only=cn runs no lint step — nothing was run/.test(only.stderr) && only.stdout === '', '--fix with --only naming no lint step is refused, named, and nothing runs')
  const yesAlone = dna(root, ['check', '--audit', '--only=lint', '--yes'])
  expect(/--yes is read only with --fix/.test(yesAlone.stderr) && read(root, 'app/App.tsx').includes('bg-[#2f79da]'), '--yes without --fix is named as ignored, and writes nothing')
  const off = dna(root, ['check', '--audit', '--only=lint', '--fix=0'])
  expect(off.status === 0 && !off.stdout.includes('dna check --fix'), '--fix=0 is off')
  const help = dna(root, ['check', '--help']).stdout
  expect(/dna check --fix {2,}rewrite/.test(help) && /dna check --fix --yes/.test(help), '`dna check --help` describes --fix and --fix --yes')
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
console.log(failures ? `\n✗ check --fix — ${failures} failure(s).` : '\n✓ check --fix — exact token answers rewritten, everything else named, preview by default, bytes kept.')
process.exit(failures ? 1 : 0)
