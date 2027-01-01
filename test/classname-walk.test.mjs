#!/usr/bin/env node
/**
 * Issue #470 — one class-string walk for every rule. Before 0.2.28 the JS/TS resolver followed
 * only the first child below each node, so the IR rules (`color-family-allowlist`,
 * `arbitrary-values`, `prefer-token-class`, …) never saw `cn()` arguments, conditional branches,
 * `clsx({…})` keys or the strings inside `${…}`. Now they read exactly what `classStringsOf`
 * (`unknown-utility` / `contradicting-utilities`, #368) reads — the same walk
 * (core/class-names.mjs `forEachClassString`).
 *
 *   1. each newly read position gives its finding, at its own string's line; the same class in
 *      two branches gives two findings;
 *   2. what stays unread: a compared string, a `case`, an element-access key, a tagged template,
 *      an argument of a call that is not a class helper, an object value, a token touching `${…}`
 *      or `+` (only on the side that touches: `'p-[13px] x ' + y` keeps `p-[13px]`);
 *   3. a `cn(` written over several lines: each argument's findings on its own line, and a
 *      diff run checks the changed argument's line;
 *   4. the IR items and `classStrings` (#368) read the same strings at the same lines;
 *   5. a project of plain `className="…"` strings prints what it printed before (pinned).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runLint } from '../core/index.mjs'
import { RESOLVERS } from '../core/resolvers.mjs'
import { activeTypescript, loadDefaultTypescript } from '../core/ts-capability.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

await loadDefaultTypescript()

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
const stripAllow = (t) => t.replace(/ \(or dna allow [^\n]*? --why "<reason>"\)/g, '').replace(/; or dna allow [^\n]*? --why "<reason>"\)/g, ')') // #666: the closing option is asserted in test/spec-value-path.test.mjs
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const tmps = []
function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-classname-walk-'))
  tmps.push(root)
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  return root
}
async function quiet(fn) {
  const log = console.log, err = console.error
  console.log = () => {}; console.error = () => {}
  try { return await fn() } finally { console.log = log; console.error = err }
}
const CONFIG = JSON.stringify({ engine: 'old', includePaths: ['app'], tokenSources: ['app/tokens.css'] })
const IDENTITY = 'palette:\n  brand: { value: "#2f79da", from: code, at: 2026-10-25 }\nscales:\n  spacing: { value: "4", from: code, at: 2026-10-25 }\n'
const BASE = { 'ds-lint.config.json': CONFIG, '.dna/identity.yaml': IDENTITY, 'app/tokens.css': ':root { --brand: #2f79da; }\n' }
// `bg-[#abcdef]` is a colour-family-allowlist error and `p-[13px]` an arbitrary-values error
// wherever they are read, so each line's findings say whether that line's string was read
const findingsOf = async (root, opts = {}) => {
  const ret = await quiet(() => runLint({ root, audit: true, ...opts }))
  return [...ret.errors, ...ret.warnings].filter((f) => f.file === 'app/A.tsx')
}
const on = (fs_, line) => fs_.filter((f) => f.line === line).map((f) => `${f.rule} ${f.value}`).sort()
const BOTH = ['arbitrary-values p-[13px]', 'color-family-allowlist bg-[#abcdef]']
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

console.log('\nclassName walk (#470): every rule reads every class string')

expect(!!activeTypescript().ts, 'typescript is available (every case below needs it)')

// ── 1 + 2. what is read, what is not ──────────────────────────────────────────
const A = [
  'export function A({ x, v, tone, styles, f, css }) {', // 1
  '  return (<>', // 2
  '    <p className="bg-[#abcdef] p-[13px]" />', // 3 plain attribute (read before #470 too)
  "    <p className={cn('bg-[#abcdef] p-[13px]', x)} />", // 4 cn first argument
  "    <p className={cn(x, 'bg-[#abcdef] p-[13px]')} />", // 5 cn second argument
  "    <p className={x ? 'bg-[#abcdef] p-[13px]' : 'bg-[#abcdef] p-[13px]'} />", // 6 both branches: two findings each
  "    <p className={x && 'bg-[#abcdef] p-[13px]'} />", // 7 right of &&
  "    <p className={x ?? 'bg-[#abcdef] p-[13px]'} />", // 8 right of ??
  "    <p className={clsx({ 'bg-[#abcdef] p-[13px]': x })} />", // 9 object key
  "    <p className={cn(['bg-[#abcdef] p-[13px]'])} />", // 10 array element
  "    <p className={`${x ? 'bg-[#abcdef] p-[13px]' : ''}`} />", // 11 a string inside ${…}
  '    <p className={`${x} bg-[#abcdef] p-[13px]`} />', // 12 template tail
  "    <p className={v === 'bg-[#abcdef] p-[13px]' ? 'p-2' : 'p-4'} />", // 13 compared: not read
  "    <p className={styles['bg-[#abcdef] p-[13px]']} />", // 14 element-access key: not read
  '    <p className={css`bg-[#abcdef] p-[13px]`} />', // 15 tagged template: not read
  "    <p className={f('bg-[#abcdef] p-[13px]')} />", // 16 not a class helper: not read
  "    <p className={cn({ a: 'bg-[#abcdef] p-[13px]' })} />", // 17 object value: not read
  '    <p className={`bg-[#abcdef]${x} p-[13px]${x}`} />', // 18 tokens touching ${…}: not whole classes
  "    <p className={'p-[13px] bg-[#abcdef]' + tone} />", // 19 + : bg-[#abcdef] touches tone, p-[13px] does not
  "    <p className={(() => { switch (v) { case 'bg-[#abcdef] p-[13px]': return 'p-2' } })()} />", // 20 case: not read
  "    <p className={`${x ? 'bg-[#abcdef]' : ''}/50`} />", // 21 ${…} glued to '/50': the class is bg-[#abcdef]/50, not read
  "    <p className={`hover:${x ? 'bg-[#abcdef]' : ''}`} />", // 22 ${…} glued to 'hover:': not read
  "    <p className={`${x ? 'p-[13px]' : ''} p-2`} />", // 23 ${…} then whitespace: read
  "    <p className={`p-[13px]${x ? ' bg-[#abcdef]' : ''}`} />", // 24 the inner string starts with a space: bg-[#abcdef] read; p-[13px] touches ${…}
  "    <p className={`${v}${x ? 'p-[13px] bg-[#abcdef]' : ''}`} />", // 25 two adjacent ${…}: the inner string's first token is glued
  "    <p className={`${x ? 'p-[13px] bg-[#abcdef]' : ''}` + tone} />", // 26 #472: empty last literal → the template's own + side (its end touches tone)
  "    <p className={tone + `${x ? 'bg-[#abcdef] p-[13px]' : ''}`} />", // 27 #472: empty span-0 head → the template's own + side (its start touches tone)
  '  </>)', // 28
  '}', // 29
  '',
].join('\n')
{
  const root = project({ ...BASE, 'app/A.tsx': A })
  const f = await findingsOf(root)
  expect(same(on(f, 3), BOTH), 'a plain className string (read before #470 too)')
  expect(same(on(f, 4), BOTH), "cn('…', x): the first argument")
  expect(same(on(f, 5), BOTH), "cn(x, '…'): the second argument")
  expect(same(on(f, 6), [BOTH[0], BOTH[0], BOTH[1], BOTH[1]]), `x ? '…' : '…': both branches, the same class twice gives two findings (got ${JSON.stringify(on(f, 6))})`)
  expect(same(on(f, 7), BOTH), "x && '…': the right side")
  expect(same(on(f, 8), BOTH), "x ?? '…': the right side")
  expect(same(on(f, 9), BOTH), "clsx({ '…': x }): the object key")
  expect(same(on(f, 10), BOTH), "cn(['…']): an array element")
  expect(same(on(f, 11), BOTH), "`${x ? '…' : ''}`: a string inside a template's ${…}")
  expect(same(on(f, 12), BOTH), '`${x} …`: a template\'s static part after ${…}')
  expect(on(f, 13).length === 0, "v === '…': a compared string is not read")
  expect(on(f, 14).length === 0, "styles['…']: an element-access key is not read")
  expect(on(f, 15).length === 0, 'css`…`: a tagged template is not read')
  expect(on(f, 16).length === 0, "f('…'): an argument of a call that is not a class helper is not read")
  expect(on(f, 17).length === 0, "cn({ a: '…' }): an object value is not read")
  expect(on(f, 18).length === 0, '`bg-[…]${x}`: a token touching ${…} is not a whole class, and is not read')
  expect(same(on(f, 19), ['arbitrary-values p-[13px]']), `'p-[13px] bg-[…]' + tone: only the token touching the + is left out (got ${JSON.stringify(on(f, 19))})`)
  expect(on(f, 20).length === 0, "case '…': a case label is not read")
  expect(on(f, 21).length === 0, "`${x ? 'bg-[…]' : ''}/50`: a string glued to the static text after its ${…} is not a whole class (it is bg-[…]/50)")
  expect(on(f, 22).length === 0, "`hover:${x ? 'bg-[…]' : ''}`: a string glued to the static text before its ${…} is not a whole class")
  expect(same(on(f, 23), ['arbitrary-values p-[13px]']), "`${x ? 'p-[13px]' : ''} p-2`: whitespace after the ${…}: read")
  // #481 review — a `?:` of two plain strings, each empty or space-led, glues nothing: p-[13px] is whole
  expect(same(on(f, 24), ['arbitrary-values p-[13px]', 'color-family-allowlist bg-[#abcdef]']), `\`p-[13px]\${x ? ' bg-[…]' : ''}\`: the inner string's leading space separates it, and (#481) so the static p-[13px] is read too (got ${JSON.stringify(on(f, 24))})`)
  expect(same(on(f, 25), ['color-family-allowlist bg-[#abcdef]']), `\`\${v}\${x ? 'p-[13px] bg-[…]' : ''}\`: two adjacent \${…} glue the inner string's first token (got ${JSON.stringify(on(f, 25))})`)
  // #472 — at an edge with no static text, the inner string takes the template's own + side;
  // line 11 (the same template with no +) is the control that keeps both classes
  expect(same(on(f, 26), ['arbitrary-values p-[13px]']), `\`\${x ? 'p-[13px] bg-[…]' : ''}\` + tone: the empty last literal takes the template's + — bg-[…] touches tone, p-[13px] is read (got ${JSON.stringify(on(f, 26))})`)
  expect(same(on(f, 27), ['arbitrary-values p-[13px]']), `tone + \`\${x ? 'bg-[…] p-[13px]' : ''}\`: the empty span-0 head takes the template's + — bg-[…] touches tone, p-[13px] is read (got ${JSON.stringify(on(f, 27))})`)
}
// #368's typo rule reads through the same walk: `text-${x ? 'sm' : 'lg'}` gives no class string
// `sm` / `lg` (they are glued to `text-`)
{
  const sf = (await import('../core/ts-capability.mjs')).activeTypescript().ts
  const { classStringsOf } = await import('../core/class-names.mjs')
  const src = "const a = <p className={`text-${x ? 'sm' : 'lg'} ${y ? 'p-2' : ''}`} />\n"
  const file = sf.createSourceFile('a.tsx', src, sf.ScriptTarget.Latest, true, sf.ScriptKind.TSX)
  let init
  const find = (n) => { if (sf.isJsxAttribute(n)) init = n.initializer; n.forEachChild(find) }
  find(file)
  const toks = classStringsOf(sf, file, init).flatMap((s) => s.tokens)
  expect(same(toks, ['p-2']), `classStringsOf: \`text-\${x ? 'sm' : 'lg'}\` gives no sm / lg, the separated \${…} gives p-2 (got ${JSON.stringify(toks)})`)
}

// ── 3. a multi-line cn(): each argument at its own line; a diff run reads the changed line ──
const MULTI = [
  'export const A = ({ x }) => (', // 1
  '  <p', // 2
  '    className={cn(', // 3
  "      'p-2',", // 4
  "      x && 'bg-[#abcdef]',", // 5
  '      {', // 6
  "        'p-[13px]': x,", // 7
  '      },', // 8
  '    )}', // 9
  '  />', // 10
  ')', // 11
  '',
].join('\n')
{
  const root = project({ ...BASE, 'app/A.tsx': MULTI })
  const f = await findingsOf(root)
  expect(same(on(f, 5), ['color-family-allowlist bg-[#abcdef]']) && same(on(f, 7), ['arbitrary-values p-[13px]']) && on(f, 2).length === 0 && on(f, 3).length === 0, `each argument's finding is on its own line (5 and 7), not the attribute's (got ${JSON.stringify(f.map((x) => `${x.line} ${x.value}`))})`)
  // a diff run: only line 7 changed — its finding, and not line 5's
  const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
  git('init', '-q'); git('config', 'maintenance.auto', 'false'); git('config', 'gc.auto', '0'); git('add', '-A'); git('commit', '-qm', 'base')
  fs.writeFileSync(path.join(root, 'app/A.tsx'), MULTI.replace("'p-[13px]': x,", "'p-[14px]': x,"))
  const d = await findingsOf(root, { audit: false })
  expect(same(d.map((x) => `${x.line} ${x.value}`), ['7 p-[14px]']), `a diff run checks the changed argument's own line only (got ${JSON.stringify(d.map((x) => `${x.line} ${x.value}`))})`)
}

// ── 3b. ignores are matched at the string's own line (#470 migration note in the README) ──
const IGN = [
  'export const A = () => (<>', // 1
  '  <p', // 2
  '    // ds-lint-ignore-next-line arbitrary-values — by the className= line', // 3
  '    className={', // 4
  '      "p-[13px]"', // 5 NOT covered: the ignore is by line 4, the string is on line 5
  '    }', // 6
  '  />', // 7
  '  <p', // 8
  '    className={', // 9
  '      // ds-lint-ignore-next-line arbitrary-values — above the string\'s line', // 10
  '      "p-[14px]"', // 11 covered
  '    }', // 12
  '  />', // 13
  '  <p', // 14
  '    // ds-lint-ignore-start arbitrary-values — a block around the attribute', // 15
  '    className={cn(', // 16
  '      "p-[15px]",', // 17 covered
  '      x && "m-[7px]",', // 18 covered
  '    )}', // 19
  '    // ds-lint-ignore-end', // 20
  '  />', // 21
  '</>)', // 22
  '',
].join('\n')
{
  const root = project({ ...BASE, 'app/A.tsx': IGN })
  const ret = await quiet(() => runLint({ root, audit: true }))
  const f = [...ret.errors, ...ret.warnings].filter((x) => x.file === 'app/A.tsx').map((x) => `${x.line} ${x.value}`)
  expect(same(f, ['5 p-[13px]']), `an ignore by the className= line does not cover a string on a later line (5 p-[13px] reported); one above the string's line (11) and a start/end block (17, 18) do (got ${JSON.stringify(f)})`)
}

// ── 4. the IR items and classStrings (#368) read the same strings at the same lines ──
{
  const model = { colorTokens: new Set(), fontTokens: new Map() }
  let items
  try { items = RESOLVERS.jsts.resolve('app/A.tsx', A, model) } catch { items = null }
  if (items) {
    const fromStrings = items.classStrings.flatMap((s) => s.tokens.filter((t) => t === 'p-[13px]').map(() => s.line)).sort((a, b) => a - b)
    const fromItems = items.filter((it) => it.raw === 'p-[13px]').map((it) => it.line).sort((a, b) => a - b)
    expect(fromItems.length > 0 && same(fromStrings, fromItems), `every p-[13px] the IR reads is a class-string token at the same line, and back (items ${JSON.stringify(fromItems)}, strings ${JSON.stringify(fromStrings)})`)
  } else expect(false, 'the resolver reads the fixture')
}

// ── 5. a project of plain className strings prints what it printed before #470 ──
{
  const PLAIN = [
    'export const A = () => (',
    '  <div className="bg-[#abcdef] p-[13px] bg-red-500">',
    '    <span',
    '      className="text-[15px] rounded-[3px] bg-brand"',
    '    />',
    '    <i className={"m-[7px]"} />',
    '    <b className={`gap-[5px]`} />',
    '  </div>',
    ')',
    '',
  ].join('\n')
  const root = project({ ...BASE, 'app/A.tsx': PLAIN })
  const r = spawnSync(process.execPath, [BIN, 'check', '--audit', '--only=lint'], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } })
  const got = stripAllow(r.stdout.split('\n').filter((l) => /^ {2}(ERROR|warn) /.test(l)).join('\n'))
  // pinned from origin/dev (0.2.27) before #470
  const want = [
    '  ERROR  color-family-allowlist app/A.tsx:2  bg-[#abcdef]',
    '  ERROR  arbitrary-values     app/A.tsx:2  p-[13px]',
    '  ERROR  color-family-allowlist app/A.tsx:2  bg-red-500 (or dna allow family red --why "<reason>" — allows every red-* shade)',
    '  ERROR  arbitrary-values     app/A.tsx:4  text-[15px]',
    '  ERROR  arbitrary-values     app/A.tsx:4  rounded-[3px]',
    '  ERROR  arbitrary-values     app/A.tsx:6  m-[7px]',
    '  ERROR  arbitrary-values     app/A.tsx:7  gap-[5px]',
  ].join('\n')
  expect(got === want && r.status === 1, `plain className strings: the same findings at the same lines as before #470 (got:\n${got})`)
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
if (failures) { console.log(`✗ className walk — ${failures} failure(s).`); process.exit(1) }
console.log('✓ className walk — every class string read once, by every rule, at its own line.')
