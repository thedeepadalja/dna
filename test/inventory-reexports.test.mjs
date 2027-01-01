#!/usr/bin/env node
/**
 * Issue #331 — `dna inventory` missed every exported component that is not written as a
 * function in that file (re-exports, `export { X } from` barrels, `export default X`,
 * class components), and `dna similar`'s library disagreed with the inventory about which
 * files count (flat walk, `.jsx/.tsx` only, function shapes only). Both now read the one
 * library (`readLibrary`, core/library.mjs).
 *
 *   1. The issue's fixture: inventory lists Button, Card, Fancy, Input, Legacy, Pill once
 *      each, with `kind` and (re-exports) `source`; `--json` is one document; existing
 *      fields keep their order.
 *   2. `export * from '<package>'` is `unexpanded-star-export`; a relative `export *`
 *      cycle terminates and is named.
 *   3. Coverage: an AST walk independent of core/library.mjs lists every exported
 *      capitalised value binding of every library file; each is listed or in the skip
 *      report, and nothing is listed that is not one (design-law test 3).
 *   4. Inventory and similar read the same files (design-law test 4).
 *   5. similar flags the hand-rebuild of a nested component and names the re-exports it
 *      cannot match; MCP `dna_similar` / `dna_inventory` carry the new fields.
 *   6. A missing `inventory.dirs` entry is named by inventory, similar and doctor; a file
 *      past the depth guard is named `too-deep`.
 *   7. `dna start` says when it found no component folder, in the starter-config and the
 *      backfill path, and says nothing when it found one.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { runInventory } from '../core/inventory.mjs'
import { runSimilar } from '../core/similar.mjs'
import { runDoctor } from '../core/doctor.mjs'
import { runStart } from '../core/start.mjs'
import { collectLibraryFiles, LIBRARY_MAX_DEPTH } from '../core/library.mjs'
import { withOutputSink } from '../core/output.mjs'
import { inventoryToolGroup } from '../mcp/tools/inventory-tools.mjs'
import { similarToolGroup } from '../mcp/tools/similar-tools.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ninventory-reexports — every exported component is listed or named; inventory and similar read one library')

// dnaLog lines (core/output.mjs) and console.log lines (dna start), both captured
async function capture(fn) {
  const lines = []
  const orig = console.log
  console.log = (...a) => { lines.push(a.join(' ')) }
  let ret
  try { ret = await withOutputSink((args) => { lines.push(args.map(String).join(' ')) }, fn) } finally { console.log = orig }
  return { out: lines.join('\n'), ret }
}
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const mk = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `dna-inv-reexports-${tag}-`))
const J = (...p) => path.join(...p)

// A Button rich enough to clear similar's default minEvidence (8 features).
const BTN_JSX = '<button className="px-4 py-2 rounded-md bg-blue-500 text-white font-medium"><span className="mr-2 inline-flex" /><span className="text-sm font-bold" /></button>'

function issueFixture() {
  const root = mk('issue')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['web'], inventory: { dirs: ['web/ui', 'web/missing'] } }))
  w(root, 'web/ui/index.ts', "export { Button } from './Button/Button'\nexport { Badge as Pill } from '@mantine/core'\nexport * from './forms'\n")
  w(root, 'web/ui/Button/Button.tsx', `export function Button() { return ${BTN_JSX} }\n`)
  w(root, 'web/ui/Card.tsx', "import { Card as MantineCard } from '@mantine/core'\nexport const Card = MantineCard\n")
  w(root, 'web/ui/Fancy.tsx', 'export const Fancy = forwardRef(function Fancy(p, r) { return <div ref={r}><span /></div> })\n')
  w(root, 'web/ui/Legacy.tsx', 'export class Legacy extends React.Component { render() { return <div /> } }\n')
  w(root, 'web/ui/forms/Input.tsx', 'export const Input = () => <input />\n')
  w(root, 'web/app/Rebuilt.tsx', `export function Rebuilt() { return ${BTN_JSX} }\n`)
  return root
}

// ── 1. the issue's fixture ──────────────────────────────────────────────────────────
{
  const root = issueFixture()
  const { out } = await capture(() => runInventory({ root, json: true }))
  let doc = null
  try { doc = JSON.parse(out) } catch {}
  expect(doc && typeof doc === 'object', '[1] `dna inventory --json` prints one JSON document')
  const comps = doc?.components ?? []
  const names = comps.map((c) => c.name)
  expect(JSON.stringify(names) === JSON.stringify(['Button', 'Card', 'Fancy', 'Input', 'Legacy', 'Pill']), `[1] lists Button, Card, Fancy, Input, Legacy, Pill once each, sorted (got ${JSON.stringify(names)})`)
  const by = Object.fromEntries(comps.map((c) => [c.name, c]))
  expect(by.Button?.kind === 'component' && by.Button.path === J('web', 'ui', 'Button', 'Button.tsx'), '[1] Button is a component, at its own file (the barrel does not list a second one)')
  expect(JSON.stringify(by.Button?.alsoExportedFrom) === JSON.stringify([J('web', 'ui', 'index.ts')]), '[1] Button names the barrel that re-exports it')
  expect(by.Pill?.kind === 're-export' && by.Pill.source === '@mantine/core' && by.Pill.sourceName === 'Badge', '[1] Pill is a re-export of Badge from @mantine/core')
  expect(by.Card?.kind === 're-export' && by.Card.source === '@mantine/core' && by.Card.sourceName === 'Card', '[1] Card is a re-export of (the import MantineCard =) Card from @mantine/core')
  expect(by.Fancy?.kind === 'component' && by.Legacy?.kind === 'component' && by.Input?.kind === 'component', '[1] Fancy (forwardRef), Legacy (class), Input (nested) are components')
  expect(JSON.stringify(Object.keys(by.Input ?? {})) === JSON.stringify(['name', 'props', 'useWhen', 'descriptionSource', 'path', 'kind']), `[1] a component's existing fields keep their order, kind added last (got ${JSON.stringify(Object.keys(by.Input ?? {}))})`)
  expect(JSON.stringify(doc?.missingDirs) === JSON.stringify([{ dir: 'web/missing', problem: 'does not exist' }]), '[1] --json names the missing dirs entry')
  const star = doc?.skipped?.files?.find((f) => f.reason === 'unexpanded-star-export')
  expect(star && star.file === J('web', 'ui', 'index.ts') && /\.\/forms/.test(star.detail), '[1] `export * from "./forms"` (a folder with no index file) is named, not dropped')
  const text = await capture(() => runInventory({ root }))
  expect(/Pill +\(re-export of Badge from @mantine\/core\)/.test(text.out), '[1] the text inventory says what Pill re-exports')
  expect(/inventory\.dirs entry "web\/missing" does not exist/.test(text.out), '[1] the text inventory names the missing dirs entry')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── 2–3. star exports, cycles, coverage ─────────────────────────────────────────────
const COVERAGE_FILES = {
  'web/lib/A.tsx': 'export function Alpha({ a }) { return <div /> }\nexport default function Beta() { return <span /> }\nexport function helper() {}\n',
  'web/lib/B.tsx': 'const Gamma = () => <p />\nconst Delta = ({ d }) => <i />\nexport { Gamma, Delta as DeltaRenamed }\nexport default Gamma\nexport interface GammaProps { x: number }\n',
  'web/lib/C.tsx': 'export class Eps extends Base { render() { return <div /> } }\nexport class Store {}\nexport enum Size { S }\nexport const Theme = { a: 1 }\nexport const Styled = styled.div`color: red`\nexport const MAX = 3\nexport const Lazy = (() => <b />) as any\nexport type Foo = string\n',
  'web/lib/D.ts': "import Base from './A'\nexport const Wrapped = Base\nexport { Alpha as First } from './A'\nexport { Missing } from './A'\nexport * as Everything from './A'\nexport * from 'some-pkg'\nexport { GammaProps } from './B'\n",
  'web/lib/E.tsx': 'export default () => <div />\n',
  'web/lib/index.ts': "export * from './A'\nexport * from './B'\nexport { Eps } from './C'\nexport type { Foo } from './C'\n",
  'web/lib/cyc/a.ts': "export * from './b'\nexport const CycA = () => null\n",
  'web/lib/cyc/b.ts': "export * from './a'\nexport const CycB = () => null\n",
  'web/lib/ns.ts': "import * as Lib from 'some-lib'\nexport const Text = Lib.Text\nexport const Title = Lib.Typo.Title\n",
  'web/lib/deep/1/2/3/Deep.tsx': 'export function TooDeep() { return <div /> }\n',
  // #331 review
  'web/lib/F.tsx': "import * as Lib from 'some-lib'\nexport default Lib.Button\n",
  'web/lib/G.tsx': 'export default styled.div`color: red`\n',
  'web/lib/H.tsx': 'const obj = {}\nexport const { Omega, lower, Inner: { Psi } } = obj\nexport { Phantom }\n',
  'web/lib/gen.ts': 'export const Ident = <T>(x: T): T => x\nexport const Cast = <any>Ident\n',
  'web/lib/re/one.ts': "export { Alpha as Tile } from '../A'\n",
  'web/lib/re/two.ts': "export { Tile } from './one'\n",
  'web/lib/out.ts': "export { Far as Outer } from '../outside/Far'\nexport { Nope } from './nope'\n",
}
const scriptKind = (f) => (f.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.TSX)
// Independent of core/library.mjs: the exported capitalised VALUE bindings of a file, as
// the names the inventory would use (a default export of a named local is that name).
// Types are not value bindings: a name declared as an interface/type in any fixture file
// is not one when it is re-exported (the fixture never reuses a type name for a value).
const FIXTURE_TYPES = new Set()
for (const [f, c] of Object.entries(COVERAGE_FILES)) {
  for (const s of ts.createSourceFile(f, c, ts.ScriptTarget.Latest, true, scriptKind(f)).statements) if (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) FIXTURE_TYPES.add(s.name.text)
}
function exportedBindings(rel, src) {
  const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true, scriptKind(rel))
  const cap = (n) => /^[A-Z]/.test(n)
  const patternNames = (p, acc = []) => { for (const el of p.elements) { if (ts.isOmittedExpression(el)) continue; if (ts.isIdentifier(el.name)) acc.push(el.name.text); else patternNames(el.name, acc) } return acc }
  const has = (s, k) => !!s.modifiers?.some((m) => m.kind === k)
  const types = FIXTURE_TYPES
  const out = []
  for (const s of sf.statements) {
    const exp = has(s, ts.SyntaxKind.ExportKeyword)
    if (exp && (ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s))) { if (s.name) { if (cap(s.name.text)) out.push(s.name.text) } else out.push('default') }
    else if (exp && ts.isVariableStatement(s)) { for (const d of s.declarationList.declarations) for (const n of ts.isIdentifier(d.name) ? [d.name.text] : patternNames(d.name)) if (cap(n)) out.push(n) }
    else if (exp && (ts.isEnumDeclaration(s) || ts.isModuleDeclaration(s))) { if (cap(s.name.text)) out.push(s.name.text) }
    else if (ts.isExportAssignment(s)) { if (ts.isIdentifier(s.expression)) { if (cap(s.expression.text)) out.push(s.expression.text) } else out.push('default') }
    else if (ts.isExportDeclaration(s) && !s.isTypeOnly && s.exportClause) {
      if (ts.isNamespaceExport(s.exportClause)) { if (cap(s.exportClause.name.text)) out.push(s.exportClause.name.text); continue }
      for (const el of s.exportClause.elements) {
        if (el.isTypeOnly) continue
        const local = (el.propertyName ?? el.name).text
        const name = el.name.text === 'default' ? local : el.name.text
        if (cap(name) && !types.has(local)) out.push(name)
      }
    }
  }
  return out
}
{
  const root = mk('coverage')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['web'], inventory: { dirs: ['web/lib'] } }))
  for (const [f, c] of Object.entries(COVERAGE_FILES)) w(root, f, c)
  w(root, 'web/outside/Far.tsx', 'export function Far() { return <div /> }\n') // outside inventory.dirs
  const { out } = await capture(() => runInventory({ root, json: true }))
  const doc = JSON.parse(out)
  const skipped = doc.skipped?.files ?? []
  // 2 — stars
  expect(skipped.some((s) => s.reason === 'unexpanded-star-export' && s.file === J('web', 'lib', 'D.ts') && s.detail.includes('"some-pkg"')), '[2] `export * from "some-pkg"` is named unexpanded-star-export, with the module name')
  const cycles = skipped.filter((s) => s.reason === 'star-export-cycle')
  expect(cycles.length === 1 && /cyc.a\.ts.*cyc.b\.ts|cyc.b\.ts.*cyc.a\.ts/.test(cycles[0].detail), `[2] the relative export * cycle terminates and is named once (got ${JSON.stringify(cycles)})`)
  expect(doc.components.some((c) => c.name === 'CycA') && doc.components.some((c) => c.name === 'CycB'), '[2] both files of the cycle still list their own components')
  // 3 — coverage, reconciled against an independent walk
  const libFiles = Object.keys(COVERAGE_FILES).filter((f) => f.split('/').length - 3 <= LIBRARY_MAX_DEPTH) // dirs below web/lib
  let bindings = 0
  const unaccounted = []
  for (const f of libFiles) {
    const rel = J(...f.split('/'))
    for (const name of exportedBindings(rel, COVERAGE_FILES[f])) {
      bindings++
      const listed = doc.components.some((c) => c.name === name && (c.path === rel || c.alsoExportedFrom?.includes(rel)))
      const named = skipped.some((s) => s.file === rel && s.name === name)
      if (!listed && !named) unaccounted.push(`${rel}:${name}`)
    }
  }
  expect(bindings >= 20 && !unaccounted.length, `[3] all ${bindings} exported capitalised bindings are listed or named (unaccounted: ${JSON.stringify(unaccounted)})`)
  // nothing listed that is not an exported binding of its file
  const invented = doc.components.filter((c) => !exportedBindings(c.path, fs.readFileSync(J(root, c.path), 'utf8')).includes(c.name))
  expect(!invented.length, `[3] every listed entry is an exported binding of its file (invented: ${JSON.stringify(invented.map((c) => c.name))})`)
  const by = Object.fromEntries(doc.components.map((c) => [c.name, c]))
  expect(by.Gamma && doc.components.filter((c) => c.name === 'Gamma').length === 1, '[3] `export { Gamma }` + `export default Gamma` list Gamma once')
  expect(by.Wrapped?.kind === 're-export' && by.Wrapped.resolvesTo === J('web', 'lib', 'A.tsx') && by.First?.resolvesTo === J('web', 'lib', 'A.tsx'), '[3] a renamed relative re-export is a re-export that resolves to the component file')
  expect(by.Everything?.kind === 're-export' && by.Everything.source === './A' && by.Everything.sourceName === '*', '[3] `export * as Everything from "./A"` is listed as a namespace re-export, not followed by name')
  expect(by.Title?.source === 'some-lib' && by.Title.sourceName === 'Typo.Title', '[3] a member of a namespace import records the member path')
  expect(by.Lazy?.kind === 'component' && by.Eps?.kind === 'component', '[3] `(() => …) as any` and a class with render are components')
  expect(!by.GammaProps && !skipped.some((s) => s.name === 'GammaProps'), '[3] a type re-exported without `type` is neither listed nor named (not a value binding)')
  expect(skipped.some((s) => s.name === 'Missing' && /does not export it/.test(s.detail)), '[3] a relative re-export of a name the file does not export is named')
  for (const n of ['Store', 'Size', 'Theme', 'Styled', 'MAX']) expect(skipped.some((s) => s.reason === 'unrecognised-export' && s.name === n), `[3] ${n} is named unrecognised-export`)
  expect(skipped.some((s) => s.reason === 'too-deep' && s.file === J('web', 'lib', 'deep', '1', '2', '3', 'Deep.tsx')), '[6] a file past the depth guard is named too-deep')
  // #331 review
  expect(by.DeltaRenamed?.kind === 'component' && by.DeltaRenamed.path === J('web', 'lib', 'B.tsx') && JSON.stringify(by.DeltaRenamed.props) === '["d"]', '[r9a] `export { Delta as DeltaRenamed }` of a local is a component at B.tsx, with its props')
  expect(skipped.some((s) => s.file === J('web', 'lib', 'F.tsx') && s.name === 'default' && /PropertyAccessExpression/.test(s.detail)) && skipped.some((s) => s.file === J('web', 'lib', 'G.tsx') && s.name === 'default' && /TaggedTemplateExpression/.test(s.detail)), '[r6] `export default Lib.Button` and `export default styled.div`…`` are named with their node kind')
  expect(['Omega', 'Psi'].every((n) => skipped.some((s) => s.name === n && /destructured/.test(s.detail))) && !skipped.some((s) => s.name === 'lower'), '[r6] each capitalised name of `export const { … } = obj` is named')
  expect(!by.Phantom && skipped.some((s) => s.name === 'Phantom' && /not declared or imported/.test(s.detail)), '[r7] `export { Phantom }` with nothing behind it is named, not an invented re-export')
  expect(!skipped.some((s) => s.file === J('web', 'lib', 'gen.ts')) && by.Ident?.kind === 'component' && by.Cast?.kind === 'component', '[r2] a .ts file with `<T>(x: T) => x` and `<any>x` is read as TypeScript, not a parse error')
  const tiles = doc.components.filter((c) => c.name === 'Tile')
  expect(tiles.length === 1 && tiles[0].path === J('web', 'lib', 're', 'one.ts') && tiles[0].alsoExportedFrom?.includes(J('web', 'lib', 're', 'two.ts')), `[r3] a re-export of a re-export is listed once, the second file named on it (got ${JSON.stringify(tiles)})`)
  expect(by.Outer?.target === 'outside' && by.Outer.targetPath === J('web', 'outside', 'Far.tsx') && by.Nope?.target === 'missing', '[r5] a relative re-export whose file is outside inventory.dirs, or missing, says so (`target`)')
  const text = await capture(() => runInventory({ root }))
  expect(/Outer +\(re-export of Far from \.\.\/outside\/Far — web.outside.Far\.tsx, outside inventory\.dirs; not read\)/.test(text.out) && /Nope +\(re-export of Nope from \.\/nope — no such file\)/.test(text.out), '[r5] the text inventory says so too')
  const sim = await capture(() => runSimilar({ root, audit: true }))
  expect(!(sim.ret.skipped?.files ?? []).some((s) => s.file === J('web', 'lib', 'gen.ts')), '[r2] similar does not report the .ts file as a parse error either')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // #331 review 4 — too deep for one entry, read by another
  const root = mk('overlap')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['web'], inventory: { dirs: ['web/a', 'web/a/b/c/d'] } }))
  w(root, 'web/a/b/c/d/e/Far.tsx', 'export function Far() { return <div /> }\n')
  const { out } = await capture(() => runInventory({ root, json: true }))
  const doc = JSON.parse(out)
  expect(doc.components.some((c) => c.name === 'Far') && !(doc.skipped?.files ?? []).some((s) => s.reason === 'too-deep'), '[r4] a file too deep for one dirs entry and within another is read, and not named too-deep')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // #331 review 8 — symbolic links inside a dirs entry
  const root = mk('symlink')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['web'], inventory: { dirs: ['web/lib'] } }))
  w(root, 'web/real/Sym.tsx', 'export function Sym() { return <div /> }\n')
  w(root, 'web/lib/Own.tsx', 'export function Own() { return <div /> }\n')
  let made = true
  try {
    fs.symlinkSync(J(root, 'web', 'real'), J(root, 'web', 'lib', 'linked'), 'dir')
    fs.symlinkSync(J(root, 'web', 'lib'), J(root, 'web', 'lib', 'loop'), 'dir')
    fs.symlinkSync(J(root, 'web', 'gone'), J(root, 'web', 'lib', 'broken'), 'dir')
  } catch (e) { made = false; console.log(`  · symbolic links not creatable here (${e.code}) — case not run`) }
  if (made) {
    const { out } = await capture(() => runInventory({ root, json: true }))
    const doc = JSON.parse(out)
    const sk = doc.skipped?.files ?? []
    expect(doc.components.some((c) => c.name === 'Sym' && c.path === J('web', 'lib', 'linked', 'Sym.tsx')), '[r8] a component in a symbolically linked folder is read')
    expect(doc.components.filter((c) => c.name === 'Own').length === 1 && sk.some((s) => s.reason === 'symlink-cycle' && s.file === J('web', 'lib', 'loop')), '[r8] a link back into the folder being read is named symlink-cycle, not followed')
    expect(sk.some((s) => s.reason === 'broken-symlink' && s.file === J('web', 'lib', 'broken')), '[r8] a link to nothing is named broken-symlink')
  }
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // #331 review 1 — a dirs entry spelled `./web/components/`: library files are never candidates
  const root = mk('spelling')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['web'], inventory: { dirs: ['./web/components/'] } }))
  w(root, 'web/components/Button/Button.tsx', `export function Button() { return ${BTN_JSX} }\n`)
  w(root, 'web/app/Page.tsx', `export function Page() { return ${BTN_JSX} }\n`)
  const sim = await capture(() => runSimilar({ root, audit: true }))
  const fs2 = (sim.ret.findings ?? []).map((f) => f.file)
  expect(!fs2.some((f) => f.startsWith(J('web', 'components'))) && fs2.includes(J('web', 'app', 'Page.tsx')), `[r1] with dirs ["./web/components/"], the library is not matched against itself (findings in ${JSON.stringify(fs2)})`)
  fs.rmSync(root, { recursive: true, force: true })
}

// ── 4–5. inventory and similar read one library; similar matches and names ──────────
{
  const root = issueFixture()
  // components of every shape the library reads, each rebuilt by hand under web/app
  const shapes = {
    'web/ui/js/Plain.js': (n) => `export function ${n}() { return JSX }\n`,
    'web/ui/Fwd.tsx': (n) => `export const ${n} = forwardRef(function ${n}(p, r) { return JSX })\n`,
    'web/ui/Memo.tsx': (n) => `export const ${n} = memo(forwardRef((p, r) => JSX))\n`,
    'web/ui/Klass.tsx': (n) => `export class ${n} extends Base { render() { return JSX } }\n`,
    'web/ui/Late.tsx': (n) => `const ${n} = () => JSX\nexport default ${n}\n`,
  }
  let i = 0
  const want = []
  for (const [f, make] of Object.entries(shapes)) {
    i++
    const n = path.basename(f).replace(/\..*$/, '') + 'Thing'
    const jsx = `<section className="grid-${i} gap-${i}-x p-${i}-y"><h2 className="title-${i}-a text-${i}-b" /><p className="body-${i}-a body-${i}-b" /><a className="link-${i}-a" /></section>`
    w(root, f, make(n).replace('JSX', jsx))
    w(root, `web/app/Re${i}.tsx`, `export function Re${i}() { return ${jsx} }\n`)
    want.push([n, `web/app/Re${i}.tsx`])
  }
  const inv = await capture(() => runInventory({ root, json: true }))
  const doc = JSON.parse(inv.out)
  const { files } = collectLibraryFiles(root, ['web/ui', 'web/missing'])
  const accounted = new Set([...doc.components.flatMap((c) => [c.path, ...(c.alsoExportedFrom ?? [])]), ...(doc.skipped?.files ?? []).map((s) => s.file)])
  expect(files.every((f) => accounted.has(f.rel)), '[4] every library file is accounted for by the inventory (listed, or in its skip report)')
  const sim = await capture(() => runSimilar({ root, audit: true }))
  const found = (sim.ret.findings ?? []).filter((f) => f.kind === 'rebuild').map((f) => [f.name, f.file])
  for (const [n, file] of want) expect(found.some(([fn, ff]) => fn === n && ff === file), `[4] similar's library holds ${n} (the inventory lists it) — its rebuild in ${file} is flagged`)
  expect(found.some(([n, f]) => n === 'Button' && f === J('web', 'app', 'Rebuilt.tsx')), '[5] similar flags Rebuilt as a rebuild of the nested Button')
  expect(JSON.stringify(sim.ret.reexportsWithoutShape) === JSON.stringify({ count: 2, names: ['Card', 'Pill'] }), `[5] similar reports the re-exports it cannot match (got ${JSON.stringify(sim.ret.reexportsWithoutShape)})`)
  expect(/2 inventory component\(s\) are re-exports with no local shape — a hand-rebuild of these cannot be detected: Card, Pill/.test(sim.out), '[5] similar prints that line')
  expect(/inventory\.dirs entry "web\/missing" does not exist/.test(sim.out) && sim.ret.missingDirs?.[0]?.dir === 'web/missing', '[6] similar names the missing dirs entry')
  // static pin: neither command walks a directory of its own (design-law test 4)
  for (const f of ['inventory.mjs', 'similar.mjs']) {
    const src = fs.readFileSync(new URL(`../core/${f}`, import.meta.url), 'utf8')
    expect(!/readdirSync/.test(src) && /readLibrary/.test(src), `[4] core/${f} reads the library through readLibrary and walks no directory itself`)
  }
  // MCP payloads
  const tools = {}
  const server = { tool: (name, _d, _s, handler) => { tools[name] = handler } }
  inventoryToolGroup.register(server, async () => ({ root }))
  similarToolGroup.register(server, async () => ({ root }))
  const mi = JSON.parse((await tools.dna_inventory({ cwd: root })).content[0].text)
  expect(mi.components.find((c) => c.name === 'Pill')?.kind === 're-export' && mi.missingDirs?.[0]?.dir === 'web/missing' && mi.skipped?.count >= 1, '[5] dna_inventory carries kind, skipped and missingDirs')
  const ms = JSON.parse((await tools.dna_similar({ cwd: root })).content[0].text)
  expect(ms.reexportsWithoutShape?.count === 2 && ms.missingDirs?.[0]?.dir === 'web/missing', '[5] dna_similar carries reexportsWithoutShape and missingDirs')
  // doctor
  const doctor = await runDoctor({ root })
  const row = doctor.checks.find((c) => c.id === 'inventory-dirs')
  expect(row?.status === 'warn' && /"web\/missing" does not exist/.test(row.detail), '[6] dna doctor names the missing dirs entry')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // a sound config: no doctor row, no similar/inventory lines
  const root = mk('sound')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['web'], inventory: { dirs: ['web/ui'] } }))
  w(root, 'web/ui/Button.tsx', `export function Button() { return ${BTN_JSX} }\n`)
  w(root, 'web/app/Page.tsx', 'export function Page() { return <main /> }\n')
  const doctor = await runDoctor({ root })
  expect(!doctor.checks.some((c) => c.id === 'inventory-dirs'), '[6] no inventory-dirs doctor row when every entry exists')
  const sim = await capture(() => runSimilar({ root, audit: true }))
  expect(!/inventory\.dirs entry|re-exports with no local shape/.test(sim.out) && !('missingDirs' in sim.ret) && !('reexportsWithoutShape' in sim.ret), '[6] similar adds no line and no field when there is nothing to say')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── 7. dna start: "no component folder found" ───────────────────────────────────────
const CSS = ':root { --brand: #123456; }\n.a { color: var(--brand); }\n'
{
  // starter-config path, no folder named components
  const root = mk('start-starter')
  w(root, 'web/kit/Button.tsx', `export function Button() { return ${BTN_JSX} }\n`)
  w(root, 'web/app/a.css', CSS)
  const { out } = await capture(() => runStart({ yes: true, root }))
  expect(/starter config written/.test(out), '[7] (starter) the starter config is written')
  expect(out.split('\n').filter((l) => /inventory\.dirs not set — no folder named components\/ found under web\. Set "inventory": \{ "dirs": \[\.\.\.\] \} in ds-lint\.config\.json/.test(l)).length === 1, '[7] (starter) one line says no component folder was found')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // backfill path: existing config, no inventory key, no folder named components
  const root = mk('start-backfill')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['web'] }))
  w(root, 'web/kit/Button.tsx', `export function Button() { return ${BTN_JSX} }\n`)
  w(root, 'web/app/a.css', CSS)
  const { out } = await capture(() => runStart({ yes: true, root, force: true }))
  expect(out.split('\n').filter((l) => /inventory\.dirs not set — no folder named components\/ found under web/.test(l)).length === 1, '[7] (backfill) one line says no component folder was found')
  expect(!('inventory' in JSON.parse(fs.readFileSync(J(root, 'ds-lint.config.json'), 'utf8'))), '[7] (backfill) the config is not changed')
  fs.rmSync(root, { recursive: true, force: true })
}
for (const withConfig of [false, true]) {
  // a components/ folder found: silent about it
  const root = mk('start-found')
  if (withConfig) w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['web'] }))
  w(root, 'web/components/Button.tsx', `export function Button() { return ${BTN_JSX} }\n`)
  w(root, 'web/app/a.css', CSS)
  const { out } = await capture(() => runStart({ yes: true, root, force: withConfig }))
  expect(!/inventory\.dirs not set/.test(out) && /inventory\.dirs/.test(out), `[7] (${withConfig ? 'backfill' : 'starter'}) a components/ folder found: no "not set" line`)
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // a config that already has inventory.dirs: nothing said
  const root = mk('start-set')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['web'], inventory: { dirs: ['web/kit'] } }))
  w(root, 'web/kit/Button.tsx', `export function Button() { return ${BTN_JSX} }\n`)
  w(root, 'web/app/a.css', CSS)
  const { out } = await capture(() => runStart({ yes: true, root, force: true }))
  expect(!/inventory\.dirs not set/.test(out), '[7] inventory.dirs already set: no "not set" line')
  fs.rmSync(root, { recursive: true, force: true })
}

for (const found of [false, true]) {
  // #331 review 9b — dna_start_preview carries inventoryDirsNotFound only when nothing was found
  const root = mk('start-preview')
  w(root, `web/${found ? 'components' : 'kit'}/Button.tsx`, `export function Button() { return ${BTN_JSX} }\n`)
  w(root, 'web/app/a.css', CSS)
  const tools = {}
  startToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root }))
  const name = Object.keys(tools).find((n) => /preview/.test(n))
  const payload = JSON.parse((await tools[name]({ cwd: root })).content[0].text)
  if (found) expect(payload.status === 'draft' && !('inventoryDirsNotFound' in payload), '[r9b] dna_start_preview omits inventoryDirsNotFound when a components/ folder is found')
  else expect(payload.status === 'draft' && JSON.stringify(payload.inventoryDirsNotFound) === JSON.stringify({ searched: ['web'], configFile: 'ds-lint.config.json' }), `[r9b] dna_start_preview carries inventoryDirsNotFound when no components/ folder exists (got ${JSON.stringify(payload.inventoryDirsNotFound)})`)
  expect(!fs.existsSync(J(root, 'ds-lint.config.json')), `[r9b] (${found ? 'found' : 'not found'}) the preview writes nothing`)
  fs.rmSync(root, { recursive: true, force: true })
}

console.log(failures ? `\n✗ inventory-reexports — ${failures} failure(s).` : '\n✓ inventory-reexports — every exported component listed or named; one library for inventory and similar.')
process.exit(failures ? 1 : 0)
