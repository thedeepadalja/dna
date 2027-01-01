#!/usr/bin/env node
/**
 * Issue #473 — cva / tv declared outside JSX, `class=`, `classHelpers`, and the class
 * expressions dna cannot read. Every case reads through the one walk (core/class-names.mjs
 * `classStringReader` → `forEachClassString`).
 *
 *   1. each read position of a `cva(…)` / `tv(…)` call gives its finding at its own string's
 *      line: the base, variant values (a string, an array), tv slot objects and top-level slots,
 *      `compoundVariants[].class` / `.className`, `compoundSlots[].class`; and each position
 *      that is not read gives none: variant names, value keys, `defaultVariants`, compound
 *      conditions, a computed key;
 *   2. the import check: an aliased, a namespace and a `defineConfig` / `createTV` binding are
 *      read; a local `cva`, a `cva` imported from a module of the project's own and a type-only
 *      import are not — the first two are counted as unread;
 *   3. `class=` is read like `className`;
 *   4. `classHelpers`: a listed name is read like `cn`; a non-list and a non-name entry are
 *      named by `dna check` and `dna doctor`; an unlisted helper is counted as unread;
 *   5. the one `dna check` closing line and `dna doctor`'s file:line list agree;
 *   6. a project where every class expression is read prints no unread line, carries no
 *      `unreadClassExpressions`, and doctor has no such check.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runLint } from '../core/index.mjs'
import { RESOLVERS } from '../core/resolvers.mjs'
import { readClassHelpers, readVariantModules, forEachFileClassString } from '../core/class-names.mjs'
import { activeTypescript, loadDefaultTypescript } from '../core/ts-capability.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

await loadDefaultTypescript()

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const tmps = []
function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-cva-variants-'))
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
const config = (extra = {}) => JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'], ...extra })
const IDENTITY = 'palette:\n  brand: { value: "#2f79da", from: code, at: 2026-10-25 }\nscales:\n  spacing: { value: "4", from: code, at: 2026-10-25 }\n'
const BASE = (extra) => ({ 'ds-lint.config.json': config(extra), '.dna/identity.yaml': IDENTITY, 'app/tokens.css': ':root { --brand: #2f79da; }\n' })
const findingsOf = async (root, file) => {
  const ret = await quiet(() => runLint({ root, audit: true }))
  return { ret, f: [...ret.errors, ...ret.warnings].filter((x) => x.file === file) }
}
// every `p-[Npx]` is an arbitrary-values error wherever it is read: the line's findings say
// whether that line's string was read
const valuesOn = (f, line) => f.filter((x) => x.line === line).map((x) => x.value).sort()
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

console.log('\ncva / tv outside JSX, class=, classHelpers, unread class expressions (#473)')
expect(!!activeTypescript().ts, 'typescript is available (every case below needs it)')

// ── 1. read and not-read positions ─────────────────────────────────────────────
const CVA = [
  'import { cva, type VariantProps } from "class-variance-authority"', // 1
  'import { tv } from "tailwind-variants"', // 2
  'export const button = cva(', // 3
  '  "p-[11px]",', // 4 base: read
  '  {', // 5
  '    variants: {', // 6
  '      "p-[12px]": {', // 7 a variant NAME: not read
  '        "p-[13px]": "p-[14px]",', // 8 a value KEY: not read; its value: read
  '        lg: ["p-[15px]", "p-[16px]"],', // 9 an array value: read
  '        on: null,', // 10 null: nothing
  '      },', // 11
  '      [dyn]: { a: "p-[17px]" },', // 12 a computed variant name: not read, its classes are
  '    },', // 13
  '    compoundVariants: [', // 14
  '      { size: "p-[18px]", class: "p-[19px]" },', // 15 the condition: not read; class: read
  '      { size: "lg", className: "p-[20px]" },', // 16 className: read
  '    ],', // 17
  '    defaultVariants: { size: "p-[21px]" },', // 18 not read
  '  },', // 19
  ')', // 20
  'export const card = tv({', // 21
  '  base: "p-[22px]",', // 22 base: read
  '  slots: { icon: "p-[23px]", label: "p-[24px]" },', // 23 top-level slots: read
  '  variants: { tone: { a: { icon: "p-[25px]" }, b: "p-[26px]" } },', // 24 a slot object and a string: read
  '  compoundSlots: [{ slots: ["icon"], tone: "p-[27px]", class: "p-[28px]" }],', // 25 condition not read, class read
  '  compoundVariants: [{ tone: "a", class: { icon: "p-[29px]" } }],', // 26 a class of slots: read
  '  defaultVariants: { tone: "p-[30px]" },', // 27 not read
  '})', // 28
  'export type P = VariantProps<typeof button>', // 29
  '',
].join('\n')
{
  const root = project({ ...BASE(), 'app/variants.ts': CVA })
  const { ret, f } = await findingsOf(root, 'app/variants.ts')
  const read = { 4: ['p-[11px]'], 8: ['p-[14px]'], 9: ['p-[15px]', 'p-[16px]'], 12: ['p-[17px]'], 15: ['p-[19px]'], 16: ['p-[20px]'], 22: ['p-[22px]'], 23: ['p-[23px]', 'p-[24px]'], 24: ['p-[25px]', 'p-[26px]'], 25: ['p-[28px]'], 26: ['p-[29px]'] }
  expect(Object.entries(read).every(([l, v]) => same(valuesOn(f, +l), v)), `every read position gives its finding at its own line, under a computed variant name too (got ${JSON.stringify(f.map((x) => `${x.line} ${x.value}`))})`)
  expect(f.every((x) => String(+x.line) in read), 'nothing else: variant names, value keys, defaultVariants and compound conditions give no finding')
  expect(!ret.unreadClassExpressions, 'an imported cva / tv is read, so nothing is unread')
  // #368's rules read the same strings at the same lines
  const items = RESOLVERS.jsts.resolve('app/variants.ts', CVA, { colorTokens: new Set(), fontTokens: new Map() })
  const fromStrings = items.classStrings.flatMap((s) => s.tokens.map((t) => `${s.line} ${t}`)).sort()
  const fromItems = items.filter((it) => /^p-\[/.test(it.raw)).map((it) => `${it.line} ${it.raw}`).sort()
  expect(same(fromStrings, fromItems), 'the IR items and classStrings (#368) read the same cva / tv strings at the same lines')
}

// ── 2. the import check ────────────────────────────────────────────────────────
{
  const files = {
    'app/alias.ts': 'import { cva as variants } from "class-variance-authority"\nexport const a = variants("p-[41px]")\n',
    'app/ns.ts': 'import * as CVA from "class-variance-authority"\nexport const a = CVA.cva("p-[42px]")\n',
    'app/beta.ts': 'import { defineConfig } from "cva"\nexport const { cva: make, cx } = defineConfig({})\nexport const a = make({ base: "p-[43px]" })\n',
    'app/create.ts': 'import { createTV } from "tailwind-variants"\nconst tv = createTV({})\nexport const a = tv({ base: "p-[44px]" })\n',
    'app/lite.ts': 'import { tv } from "tailwind-variants/lite"\nexport const a = tv({ base: "p-[45px]" })\n',
    'app/local.ts': 'const cva = (...a) => a\nexport const a = cva("p-[46px]")\n',
    'app/reexport.ts': 'import { cva } from "./lib/cva"\nexport const a = cva("p-[47px]", { variants: { s: { a: "p-[48px]" } } })\n',
    'app/typeonly.ts': 'import type { cva } from "class-variance-authority"\nexport const a = cva("p-[49px]")\n',
    'app/emptytv.ts': 'declare const tv: any\nexport const a = tv("")\n',
    'app/empty.ts': 'function cva() {}\nexport const a = cva("  ")\n',
  }
  const root = project({ ...BASE(), ...files })
  const ret = await quiet(() => runLint({ root, audit: true }))
  const all = [...ret.errors, ...ret.warnings]
  const has = (file, v) => all.some((x) => x.file === file && x.value === v)
  expect(has('app/alias.ts', 'p-[41px]'), 'import { cva as variants }: read')
  expect(has('app/ns.ts', 'p-[42px]'), 'import * as CVA … CVA.cva(…): read')
  expect(has('app/beta.ts', 'p-[43px]'), 'cva 1.x: const { cva: make } = defineConfig(…) from "cva": read')
  expect(has('app/create.ts', 'p-[44px]'), 'const tv = createTV(…) from tailwind-variants: read')
  expect(has('app/lite.ts', 'p-[45px]'), 'tailwind-variants/lite: the same package, read')
  expect(!has('app/local.ts', 'p-[46px]'), 'a local function named cva: not read')
  expect(!has('app/reexport.ts', 'p-[47px]') && !has('app/reexport.ts', 'p-[48px]'), 'a cva imported from a module of the project: not read')
  const u = ret.unreadClassExpressions
  expect(!has('app/typeonly.ts', 'p-[49px]'), 'import type { cva }: not read')
  expect(u && u.total === 3 && u.counts['cva not imported from its package'] === 3, `the local cva, the project's own cva and the type-only one are counted as unread; a cva / tv call holding no class text is not (got ${JSON.stringify(u)})`)
  // #473 review — a cva from the project's own module (a defineConfig / createTV wrapper) is not
  // something to re-import from the package: doctor says dna cannot follow it yet
  const fix = JSON.parse(dna(root, ['doctor', '--json']).stdout).checks.find((x) => x.id === 'unread-class-expressions')?.fix ?? ''
  expect(/defined in a module of your own .*add "variantModules": \{ "\.\/lib\/cva": "cva" \} to your ds-lint config/.test(fix) && !/import it from/.test(fix) && !/classHelpers/.test(fix), `doctor: names the "variantModules" key, never "import it from the package", and no classHelpers advice when no helper is unread (got ${JSON.stringify(fix)})`)
}

// #473 review — the import check, element by element; a namespace's other exports; a cva inside a className
{
  const files = {
    'app/eltype.ts': 'import { type cva } from "class-variance-authority"\nexport const a = cva("p-[81px]")\n',
    'app/elboth.ts': 'import { type VariantProps, cva } from "class-variance-authority"\nexport const a = cva("p-[82px]")\n',
    'app/nscx.ts': 'import * as CVA from "class-variance-authority"\nexport const a = CVA.cx("p-[83px]")\nexport const b = CVA.cva("p-[84px]")\n',
    'app/inline.tsx': 'import { cva } from "class-variance-authority"\nexport const A = () => <div className={cva("p-[85px]", { variants: { s: { a: "p-[86px]" } } })()} />\nexport const B = () => <div className={cn(cva("p-[87px]")(), "p-[88px]")} />\n',
  }
  const root = project({ ...BASE(), ...files })
  const ret = await quiet(() => runLint({ root, audit: true }))
  const all = [...ret.errors, ...ret.warnings]
  const count = (file, v) => all.filter((x) => x.file === file && x.value === v).length
  expect(count('app/eltype.ts', 'p-[81px]') === 0, 'import { type cva }: an element-level type-only import is not the value — not read')
  expect(count('app/elboth.ts', 'p-[82px]') === 1, 'import { type VariantProps, cva }: the value beside a type is read')
  expect(count('app/nscx.ts', 'p-[83px]') === 0 && count('app/nscx.ts', 'p-[84px]') === 1, 'CVA.cx(…) on a namespace is not read as cva; CVA.cva(…) is')
  expect(['p-[85px]', 'p-[86px]', 'p-[87px]', 'p-[88px]'].every((v) => count('app/inline.tsx', v) === 1), 'an imported cva inside a className: each class read once')
  const u = ret.unreadClassExpressions
  expect(u && u.total === 1 && u.sites === undefined && u.counts['cva not imported from its package'] === 1, `only the type-only one is unread — an imported cva inside a className is not counted (got ${JSON.stringify(u)})`)
}

// ── 2b. #473 review — variants written by reference are counted, never silent ──
{
  const shapes = {
    'app/r1.ts': 'const base = "p-[91px]", variants = {}\nexport const a = cva(base, { variants })', // a base identifier and a shorthand
    'app/r2.ts': 'const sizes = { sm: "p-[92px]" }\nexport const a = cva("", { variants: { size: sizes } })',
    'app/r3.ts': 'const sizes = { sm: "p-[93px]" }\nexport const a = cva("", { variants: { size: { ...sizes, lg: "p-[94px]" } } })',
    'app/r4.ts': 'const sm = "p-[95px]"\nexport const a = cva("", { variants: { size: { sm } } })',
    'app/r5.ts': 'const cv = [{ s: "a", class: "p-[96px]" }]\nexport const a = cva("", { compoundVariants: cv })',
    'app/r6.ts': 'export const a = cva("", { variants: { size: { sm: foo("p-[97px]") } } })',
    'app/r7.ts': 'const config = {}\nexport const a = cva("p-2", config)',
    'app/r8.ts': 'export const a = cva(["p-2", theme.base], { variants: { s: { a: on ? "p-2" : extra } } })',
    'app/r9.ts': 'const s = {}\nexport const a = tv({ base: b.x, slots: s, compoundSlots: [{ slots: ["a"], class: c }] })',
    'app/r10.ts': 'const cfg = {}\nexport const a = tv(cfg)',
    'app/r11.ts': 'export const a = cva("", { variants: { size: { sm: ["p-2", bar("p-[98px]")] } } })',
    'app/r12.ts': 'export const a = cva("", { variants: { size: { sm: cn("p-2", baz("p-[99px]")) } } })', // a non-helper call inside a helper
  }
  const head = (f) => (f === 'app/r9.ts' || f === 'app/r10.ts' ? 'import { tv } from "tailwind-variants"\n' : 'import { cva } from "class-variance-authority"\n')
  const root = project({ ...BASE(), ...Object.fromEntries(Object.entries(shapes).map(([f, s]) => [f, head(f) + s + '\n'])) })
  const ret = await quiet(() => runLint({ root, audit: true }))
  const all = [...ret.errors, ...ret.warnings]
  const u = ret.unreadClassExpressions
  const dj = JSON.parse(dna(root, ['doctor', '--json']).stdout).checks.find((x) => x.id === 'unread-class-expressions')
  const files = new Map((dj?.unreadClassExpressions.sites ?? []).map((s) => [s.file, s]))
  const callLine = (f) => 2 + shapes[f].split('\n').findIndex((l) => l.startsWith('export'))
  expect(Object.keys(shapes).every((f) => files.get(f)?.kind === 'not-followed' && files.get(f)?.line === callLine(f)) && dj.unreadClassExpressions.sites.length === Object.keys(shapes).length, `each by-reference shape is counted once, at its call (got ${JSON.stringify(dj?.unreadClassExpressions.sites.map((s) => `${s.file}:${s.line} ${s.kind}`))})`)
  expect(u && u.counts['cva variants written by reference'] === 10 && u.counts['tv variants written by reference'] === 2, `labelled "<cva|tv> variants written by reference" (got ${JSON.stringify(u?.counts)})`)
  expect(all.some((x) => x.file === 'app/r3.ts' && x.value === 'p-[94px]'), 'what IS written in the call beside a spread is still read')
  expect(/written by reference .*dna does not follow them yet/.test(dj.fix), 'doctor says what dna does with them')
  // not counted: nothing to follow (undefined, null, strings, a helper call, a ternary of strings)
  const ok = project({ ...BASE(), 'app/ok.ts': 'import { cva } from "class-variance-authority"\nexport const a = cva(undefined, { variants: { s: { a: null, b: on ? "p-2" : "p-4", c: cn("p-2", on && "m-1"), d: ["p-2"], e: true } }, compoundVariants: [], defaultVariants: dv })\n' })
  const r2 = await quiet(() => runLint({ root: ok, audit: true }))
  expect(!r2.unreadClassExpressions, `undefined, null, a ternary of strings, a helper call, an array of strings and defaultVariants by reference are not counted (got ${JSON.stringify(r2.unreadClassExpressions)})`)
}

// ── 2c. #480 — three #473 behaviours, pinned ──
{
  // an outer merging helper beats an unknown inner one: cn(bare(…)) is read as merged by cn
  const { ts } = activeTypescript()
  const read = (src) => {
    const sf = ts.createSourceFile('a.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const out = []
    forEachFileClassString(ts, sf, { helpers: [{ name: 'bare', merges: null }] }, (x) => out.push({ tokens: x.tokens.join(' '), merge: x.merge ?? null, mergeUnknown: x.mergeUnknown ?? null }))
    return out
  }
  const jsx = (expr) => `export const A = () => <div className={${expr}} />\n`
  expect(same(read(jsx('cn(bare("px-4 px-2"))')), [{ tokens: 'px-4 px-2', merge: 'cn', mergeUnknown: null }]), `cn(bare("px-4 px-2")): the outer cn merges — not "merging not known" (got ${JSON.stringify(read(jsx('cn(bare("px-4 px-2"))')))})`)
  expect(same(read(jsx('bare(cn("px-4 px-2"))')), [{ tokens: 'px-4 px-2', merge: 'cn', mergeUnknown: null }]), 'bare(cn("px-4 px-2")): the inner cn merges')
  expect(same(read(jsx('bare("px-4 px-2")')), [{ tokens: 'px-4 px-2', merge: null, mergeUnknown: 'bare' }]), 'bare("px-4 px-2") alone: merging not known (bare)')
  // a computed config key is counted as written by reference
  const head = 'import { cva } from "class-variance-authority"\n'
  const computed = project({ ...BASE(), 'app/k.ts': `${head}const k = "variants"\nexport const a = cva("p-2", { [k]: { s: { a: "p-[71px]" } } })\n` })
  const r1 = await quiet(() => runLint({ root: computed, audit: true }))
  expect(r1.unreadClassExpressions?.total === 1 && r1.unreadClassExpressions.counts['cva variants written by reference'] === 1, `a computed cva config key ({ [k]: … }) is counted as written by reference (got ${JSON.stringify(r1.unreadClassExpressions)})`)
  // the left of && in a cva position is the condition: not counted; the right is read
  const and = project({ ...BASE(), 'app/and.ts': `${head}export const a = cva(on && "p-[72px]", { variants: { s: { a: isOpen && "p-[73px]" } } })\n` })
  const r2 = await quiet(() => runLint({ root: and, audit: true }))
  const vals = [...r2.errors, ...r2.warnings].filter((x) => x.file === 'app/and.ts').map((x) => x.value)
  expect(!r2.unreadClassExpressions && vals.includes('p-[72px]') && vals.includes('p-[73px]'), `on && "p-[72px]" / isOpen && "p-[73px]": the condition is not counted, the class is read (got ${JSON.stringify(r2.unreadClassExpressions)}, ${JSON.stringify(vals)})`)
}

// ── 3. class= ─────────────────────────────────────────────────────────────────
{
  const src = 'export const A = (p) => (<>\n  <p class="p-[51px]" />\n  <p class={p.on ? "p-[52px]" : "p-2"} />\n  <p klass="p-[53px]" />\n</>)\n'
  const root = project({ ...BASE(), 'app/A.jsx': src })
  const { f } = await findingsOf(root, 'app/A.jsx')
  expect(same(valuesOn(f, 2), ['p-[51px]']) && same(valuesOn(f, 3), ['p-[52px]']), 'class="…" and class={…} are read like className')
  expect(valuesOn(f, 4).length === 0, 'another attribute is not')
}

// ── 4 + 5. classHelpers, the unread line and the doctor list ──────────────────────
const HELPERS = [
  'export const A = ({ on }) => (<>', // 1
  '  <p className={myCn("p-[61px]", on && "p-[62px]")} />', // 2 listed: read
  '  <p className={classes("p-[63px]")} />', // 3 not listed: unread
  '  <p className={cn(classes("p-[64px]"), "p-[65px]")} />', // 4 one expression: unread once, p-[65px] read
  '  <p className={styles.card} />', // 5 no class string: not counted
  '  <p className={t("")} />', // 6 an empty string: not counted
  '  <p className={on === "p-[66px]" ? "p-2" : ""} />', // 7 compared: not read, not counted
  '</>)', // 8
  '',
].join('\n')
{
  const root = project({ ...BASE({ classHelpers: ['myCn'] }), 'app/A.tsx': HELPERS })
  const { ret, f } = await findingsOf(root, 'app/A.tsx')
  expect(same(valuesOn(f, 2), ['p-[61px]', 'p-[62px]']), 'a classHelpers name is read like cn')
  expect(valuesOn(f, 3).length === 0 && same(valuesOn(f, 4), ['p-[65px]']), 'an unlisted helper is not read')
  const u = ret.unreadClassExpressions
  expect(u && u.total === 2 && u.counts['unknown helper classes'] === 2 && u.summary === '2 class expressions dna could not read (unknown helper classes ×2)', `two expressions counted, each once; a property access, an empty string and a compared one are not (got ${JSON.stringify(u)})`)
  const c = dna(root, ['check', '--audit', '--only=lint'])
  const lines = c.stdout.split('\n').filter((l) => /could not read/.test(l))
  expect(lines.length === 1 && lines[0] === '  ℹ 2 class expressions dna could not read (unknown helper classes ×2) — see `dna doctor`', `dna check prints one closing line (got ${JSON.stringify(lines)})`)
  const d = dna(root, ['doctor'])
  const at = d.stdout.split('\n')
  const i = at.findIndex((l) => /unread-class-expressions:/.test(l))
  expect(i >= 0 && /⚠ unread-class-expressions: 2 class expressions dna could not read \(unknown helper classes ×2\)/.test(at[i]) && /app\/A\.tsx:3 {2}unknown helper classes/.test(at[i + 1]) && /app\/A\.tsx:4 {2}unknown helper classes/.test(at[i + 2]) && /classHelpers/.test(at[i + 3]), `dna doctor lists each file:line under the same count (got ${JSON.stringify(at.slice(i, i + 4))})`)
  const dj = JSON.parse(dna(root, ['doctor', '--json']).stdout)
  const cj = dj.checks.find((x) => x.id === 'unread-class-expressions')
  expect(cj && cj.unreadClassExpressions.sites.map((s) => `${s.file}:${s.line}`).join() === 'app/A.tsx:3,app/A.tsx:4', 'doctor --json carries the sites')
}
{
  expect(same(readClassHelpers({}), { helpers: [], problems: [] }), 'classHelpers absent: nothing extra, nothing said')
  const bad = readClassHelpers({ classHelpers: 'myCn' })
  expect(bad.helpers.length === 0 && /config "classHelpers" is "myCn", not a list of function names/.test(bad.problems[0]), 'a non-list is named')
  const mixed = readClassHelpers({ classHelpers: ['myCn', 5, '', 'a-b', 'myCn'] })
  expect(same(mixed.helpers, [{ name: 'myCn', merges: null }]) && mixed.problems.length === 3 && /entry 2 is 5, not a function name or \{ "name", "merges" \}/.test(mixed.problems[0]) && /entry 3 is ""/.test(mixed.problems[1]) && /entry 4 is "a-b"/.test(mixed.problems[2]), `a non-string, an empty and a non-identifier entry are each named; a duplicate is read once; a bare name's merging is not known (got ${JSON.stringify(mixed)})`)
  // #473 review — the object form, validated the same way
  const obj = readClassHelpers({ classHelpers: [{ name: 'm1', merges: true }, { name: 'm2', merges: false }, { name: 'm3' }, { name: 'm4', merges: 'yes' }, { merges: true }, { name: 'a-b' }, { name: 'm5', merge: true }, null] })
  expect(same(obj.helpers, [{ name: 'm1', merges: true }, { name: 'm2', merges: false }, { name: 'm3', merges: null }, { name: 'm4', merges: null }, { name: 'm5', merges: null }]), `object entries: merges true / false / absent, a bad merges read as not known (got ${JSON.stringify(obj.helpers)})`)
  const p = obj.problems.join('\n')
  expect(obj.problems.length === 5 && /entry 4 \(m4\) has "merges" "yes", not true or false/.test(p) && /entry 5 has "name" missing/.test(p) && /entry 6 has "name" "a-b"/.test(p) && /entry 7 has a key nothing reads: "merge" — the keys are name, merges/.test(p) && /entry 8 is null/.test(p), `a non-boolean merges, a missing or bad name, an unknown key and a null entry are each named (got ${JSON.stringify(obj.problems)})`)
  const root = project({ ...BASE({ classHelpers: ['myCn', 5, 'b-c'] }), 'app/A.tsx': HELPERS })
  const c = dna(root, ['check', '--audit', '--only=lint'])
  expect(c.stdout.includes('⚠ config "classHelpers" entry 2 is 5, not a function name or { "name", "merges" } — it is not read'), 'dna check names the bad entry with the rule warnings')
  const d = dna(root, ['doctor'])
  expect(/rules:.*config "classHelpers" entry 2 is 5, not a function name or \{ "name", "merges" \} — it is not read; config "classHelpers" entry 3 is "b-c", not a function name — it is not read\./.test(d.stdout) && /write "classHelpers" as a list of function names/.test(d.stdout), 'dna doctor names them on the rules line, separated, with the fix')
  const { f } = await findingsOf(root, 'app/A.tsx')
  expect(same(valuesOn(f, 2), ['p-[61px]', 'p-[62px]']), 'the valid entry beside it is still read')
}

// ── 6. everything read: no line, no field, no doctor check ──────────────────────
{
  const src = [
    'import { cva } from "class-variance-authority"',
    'const b = cva("p-[71px]", { variants: { s: { a: "p-2" } } })',
    'export const A = ({ on }) => (<>',
    '  <p className={cn("p-[72px]", on && "m-1", b({ s: "a" }))} />',
    '  <p className={clsx({ "p-[73px]": on })} />',
    '  <p className={styles.x} />',
    '</>)',
    '',
  ].join('\n')
  const root = project({ ...BASE(), 'app/A.tsx': src })
  const ret = await quiet(() => runLint({ root, audit: true }))
  expect(!('unreadClassExpressions' in ret), 'the result carries no unreadClassExpressions')
  const c = dna(root, ['check', '--audit', '--only=lint'])
  expect(!/could not read/.test(c.stdout + c.stderr), 'dna check prints no unread line')
  expect(!/unread-class-expressions/.test(dna(root, ['doctor']).stdout), 'dna doctor has no unread-class-expressions check')
}

// ── 7. #482 — `variantModules`: a cva / tv from the project's own module ────────────
{
  const none = readVariantModules({})
  expect(none.modules.size === 0 && none.problems.length === 0, 'variantModules absent: nothing listed, nothing said')
  for (const [v, shown] of [['tv', '"tv"'], [['@/lib/tv'], '["@/lib/tv"]'], [null, 'null'], [5, '5']]) {
    const r = readVariantModules({ variantModules: v })
    expect(r.modules.size === 0 && r.problems.length === 1 && r.problems[0] === `config "variantModules" is ${shown}, not an object like { "@/lib/tv": "tv" } — no module is read`, `a ${shown} value is named, none read`)
  }
  const m = readVariantModules({ variantModules: { '@/lib/tv': 'tv', '~/cva': 'cva', '@/lib/x': 'clsx', '@/lib/y': 5, '': 'cva', '@/lib/z': null } })
  expect(same([...m.modules], [['@/lib/tv', 'tv'], ['~/cva', 'cva']]), `valid entries are listed (got ${JSON.stringify([...m.modules])})`)
  expect(m.problems.length === 4 && /entry "@\/lib\/x" is "clsx", not "cva" or "tv" — it is not read/.test(m.problems[0]) && /entry "@\/lib\/y" is 5, not "cva" or "tv"/.test(m.problems[1]) && /entry "" is not a module specifier/.test(m.problems[2]) && /entry "@\/lib\/z" is null, not "cva" or "tv"/.test(m.problems[3]), `a bad kind, a non-string and an empty specifier are each named (got ${JSON.stringify(m.problems)})`)

  // F2 — an entry that can do nothing is named
  const pk = readVariantModules({ variantModules: { 'class-variance-authority': 'tv', 'tailwind-variants/lite': 'cva', cva: 'cva', ' @/lib/cva': 'cva', '@/lib/tv ': 'tv', '@/lib/ok': 'tv' } })
  expect(same([...pk.modules], [['@/lib/ok', 'tv']]) && pk.problems.length === 5 && pk.problems[0] === 'config "variantModules" entry "class-variance-authority" is a package dna already reads as cva — it is not used' && /entry "tailwind-variants\/lite" is a package dna already reads as tv/.test(pk.problems[1]) && /entry "cva" is a package dna already reads as cva/.test(pk.problems[2]) && /entry " @\/lib\/cva" has whitespace around the specifier, so it can never match an import/.test(pk.problems[3]) && /entry "@\/lib\/tv " has whitespace/.test(pk.problems[4]), `a package dna already reads and a specifier with whitespace are named (got ${JSON.stringify(pk.problems)})`)
  // F1 — a default import of a listed module is a function of the module, not the cva
  {
    const CN = 'import cn from "@/lib/utils"\nexport const A = ({ on }) => <p className={cn("p-[91px]", on && "p-[92px]", { "p-[93px]": on })} />\n'
    const both = 'import cn, { cva } from "@/lib/utils"\nexport const A = ({ on }) => <p className={cn("p-[94px]", on && "p-[95px]")} />\nexport const b = cva("p-[96px]")\n'
    const r = project({ ...BASE({ variantModules: { '@/lib/utils': 'cva' } }), 'app/A.tsx': CN, 'app/B.tsx': both })
    const rr = await quiet(() => runLint({ root: r, audit: true }))
    const hits = (file, v) => [...rr.errors, ...rr.warnings].filter((x) => x.file === file && x.value === v).length
    expect(['p-[91px]', 'p-[92px]', 'p-[93px]'].every((v) => hits('app/A.tsx', v) === 1) && !rr.unreadClassExpressions, `import cn from a listed module: each class once, nothing unread (got ${JSON.stringify(rr.unreadClassExpressions)})`)
    expect(hits('app/B.tsx', 'p-[96px]') === 1 && hits('app/B.tsx', 'p-[94px]') === 1 && hits('app/B.tsx', 'p-[95px]') === 1, 'import cn, { cva } from a listed module: the named cva is read, the default cn is not read as one')
  }
  const CVA_USE = (imp, call = 'cva') => `${imp}\nexport const a = ${call}("p-[91px]", { variants: { s: { a: "p-[92px]" } } })\n`
  const TV_USE = (imp, call = 'tv') => `${imp}\nexport const a = ${call}({ base: "p-[93px]", slots: { icon: "p-[94px]" }, variants: { s: { a: { icon: "p-[95px]" } } } })\n`
  const files = {
    'app/cva.ts': CVA_USE('import { cva } from "@/lib/cva"'),
    'app/cva-alias.ts': CVA_USE('import { cva as v } from "@/lib/cva"', 'v'),
    'app/cva-ns.ts': CVA_USE('import * as C from "@/lib/cva"', 'C.cva'),
    'app/cva-default.ts': CVA_USE('import cva from "@/lib/cva"'),
    'app/tv.ts': TV_USE('import { tv } from "~/utils/tv"'),
    'app/tv-alias.ts': TV_USE('import { tv as t } from "~/utils/tv"', 't'),
    'app/tv-ns.ts': TV_USE('import * as T from "~/utils/tv"', 'T.tv'),
    'app/tv-const.ts': 'import { tv } from "~/utils/tv"\nconst make = tv\nexport const a = make({ base: "p-[93px]" })\n',
    'app/unlisted.ts': CVA_USE('import { cva } from "@/lib/other-cva"'),
    'app/typeonly.ts': CVA_USE('import type { cva } from "@/lib/cva"'),
    'app/other-name.ts': 'import { cn } from "@/lib/cva"\nexport const a = cn("p-[96px]")\n',
  }
  const withKey = project({ ...BASE({ variantModules: { '@/lib/cva': 'cva', '~/utils/tv': 'tv' } }), ...files })
  const ret = await quiet(() => runLint({ root: withKey, audit: true }))
  const all = [...ret.errors, ...ret.warnings]
  const has = (file, v) => all.some((x) => x.file === file && x.value === v)
  expect(has('app/cva.ts', 'p-[91px]') && has('app/cva.ts', 'p-[92px]'), 'a cva from a listed module: base and variant value read')
  expect(has('app/cva-alias.ts', 'p-[91px]'), 'an alias of a listed module\'s cva: read')
  expect(has('app/cva-ns.ts', 'p-[92px]'), 'a namespace import of a listed module: C.cva(…) read')
  expect(!has('app/cva-default.ts', 'p-[91px]'), 'a default import of a listed module is not read, even named cva')
  expect(['p-[93px]', 'p-[94px]', 'p-[95px]'].every((v) => has('app/tv.ts', v)), 'a tv from a listed module: base, slots and slot values read')
  expect(has('app/tv-alias.ts', 'p-[94px]') && has('app/tv-ns.ts', 'p-[95px]') && has('app/tv-const.ts', 'p-[93px]'), 'tv alias, namespace and `const make = tv`: read')
  expect(!has('app/unlisted.ts', 'p-[91px]') && !has('app/typeonly.ts', 'p-[91px]') && !has('app/other-name.ts', 'p-[96px]'), 'an unlisted module, a type-only import and another name from a listed module: not read')
  const u = ret.unreadClassExpressions
  expect(u && u.total === 3 && u.counts['cva not imported from its package'] === 3, `the unlisted module's cva, the type-only one and the default import named cva stay counted (got ${JSON.stringify(u && u.counts)})`)

  // without the key every one of them is counted, as before
  const without = project({ ...BASE(), ...files })
  const r0 = await quiet(() => runLint({ root: without, audit: true }))
  expect(r0.unreadClassExpressions && r0.unreadClassExpressions.total === 5, `without the key the project-module calls named cva / tv are counted unread (aliased ones are not: as before) (got ${r0.unreadClassExpressions && r0.unreadClassExpressions.total})`)

  // dna check and doctor name a bad key
  const bad = project({ ...BASE({ variantModules: { '@/lib/cva': 'clsx' } }), 'app/A.tsx': 'export const A = () => <p className="p-[91px]" />\n' })
  const c = dna(bad, ['check', '--audit', '--only=lint'])
  expect(c.stdout.includes('⚠ config "variantModules" entry "@/lib/cva" is "clsx", not "cva" or "tv" — it is not read'), 'dna check names the bad entry with the rule warnings')
  const d = dna(bad, ['doctor'])
  expect(/rules:.*config "variantModules" entry "@\/lib\/cva" is "clsx", not "cva" or "tv" — it is not read\./.test(d.stdout) && /write "variantModules" as an object of module specifier to "cva" or "tv"/.test(d.stdout), 'dna doctor names it on the rules line, with the fix')

  // doctor's fix text for an unread project-module cva / tv names the key
  const fix = JSON.parse(dna(without, ['doctor', '--json']).stdout).checks.find((x) => x.id === 'unread-class-expressions')?.fix ?? ''
  expect(fix.includes('add "variantModules": { "@/lib/cva": "cva" } to your ds-lint config') && /no path alias/.test(fix), `doctor's fix text names the module the most unread calls are imported from (got ${JSON.stringify(fix)})`)
  const dj = JSON.parse(dna(without, ['doctor', '--json']).stdout).checks.find((x) => x.id === 'unread-class-expressions')
  expect(dj.unreadClassExpressions.sites.some((x) => x.file === 'app/cva.ts' && x.from === '@/lib/cva') && !dj.unreadClassExpressions.sites.some((x) => x.listed), 'doctor --json: an unread site carries the module it is imported from')
  const fixLocal = JSON.parse(dna(project({ ...BASE(), 'app/local.ts': 'const cva = (...a) => a\nexport const a = cva("p-[46px]")\n' }), ['doctor', '--json']).stdout).checks.find((x) => x.id === 'unread-class-expressions').fix
  expect(fixLocal.includes('add "variantModules": { "@/lib/cva": "cva" } to your ds-lint config'), 'a local cva function: the generic example uses cva')
  const fixLocalTv = JSON.parse(dna(project({ ...BASE(), 'app/local.ts': 'const tv = (...a) => a\nexport const a = tv({ base: "p-[46px]" })\n' }), ['doctor', '--json']).stdout).checks.find((x) => x.id === 'unread-class-expressions').fix
  expect(fixLocalTv.includes('add "variantModules": { "@/lib/tv": "tv" } to your ds-lint config'), 'a local tv function: the generic example uses tv')
  // R2-1 — a module listed as one kind, called as the other: say so, never "import it by name"
  const wrongKind = (file, src) => JSON.parse(dna(project({ ...BASE({ variantModules: { '@/lib/cva': 'cva' } }), [file]: src }), ['doctor', '--json']).stdout).checks.find((x) => x.id === 'unread-class-expressions').fix
  for (const [label, src] of [['named', 'import { tv } from "@/lib/cva"\nexport const a = tv({ base: "p-[93px]" })\n'], ['namespace', 'import * as tv from "@/lib/cva"\nexport const a = tv({ base: "p-[93px]" })\n']]) {
    const t = wrongKind('app/H.ts', src)
    expect(t.includes('"@/lib/cva" is listed as "cva", but this file calls tv from it — list it as "tv"') && !t.includes('import tv by name') && !t.includes('default import'), `a ${label} tv from a module listed as cva: names the kind mismatch (got ${JSON.stringify(t)})`)
  }
  const dflt = wrongKind('app/H.ts', 'import tv from "@/lib/cva"\nexport const a = tv({ base: "p-[93px]" })\n')
  expect(dflt.includes('a default import is not read — import tv by name'), 'a default import: "import it by name"')
  const djs = JSON.parse(dna(project({ ...BASE({ variantModules: { '@/lib/cva': 'cva' } }), 'app/H.ts': 'import { tv } from "@/lib/cva"\nexport const a = tv({ base: "p-[93px]" })\n' }), ['doctor', '--json']).stdout).checks.find((x) => x.id === 'unread-class-expressions')
  expect(djs.unreadClassExpressions.sites[0].via === 'named' && djs.unreadClassExpressions.sites[0].listed === 'cva', 'doctor --json: the site carries via and the listed kind')
  const fixListed = JSON.parse(dna(withKey, ['doctor', '--json']).stdout).checks.find((x) => x.id === 'unread-class-expressions').fix
  expect(/"@\/lib\/cva" is already in "variantModules", but a default import is not read — import cva by name/.test(fixListed) && !fixListed.includes('add "variantModules"'), `a default import from a listed module: "import it by name" (got ${JSON.stringify(fixListed)})`)

  // a listed module nothing imports: the output is byte-identical to the project without the key
  const plain = { 'app/A.tsx': 'import { cva } from "class-variance-authority"\nconst b = cva("p-[97px]")\nexport const A = () => <p className={cn("p-[98px]", b())} />\n', 'app/L.ts': 'import { cva } from "./local"\nexport const a = cva("p-[99px]")\n' }
  const out = (root) => { const r = dna(root, ['check', '--audit', '--only=lint']); const dd = dna(root, ['doctor', '--json']); return JSON.stringify([r.status, r.stdout, r.stderr, dd.stdout]).replaceAll(root, '<root>') }
  const off = project({ ...BASE(), ...plain }), on = project({ ...BASE({ variantModules: { '@/lib/never': 'cva' } }), ...plain })
  const a0 = out(off), a1 = out(on)
  expect(a0 === a1 && a0.includes('p-[98px]') && a0.includes('not imported from its package'), 'a listed module nothing imports: dna check and doctor --json byte-identical to the project without the key')
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
if (failures) { console.log(`✗ cva / tv — ${failures} failure(s).`); process.exit(1) }
console.log('✓ cva / tv — every variant class read where it is declared, every unread expression named.')
