#!/usr/bin/env node
/**
 * Issue #752 — since #722 (0.2.44) an exact copy of a thin wrapper component (a little markup around
 * other library components) was not reported: with those components counted once it has fewer than
 * NEAR_MIN_FEATURES features, so the pair scored 0 and nothing said it was dropped.
 *
 *   [audit]    ExtraUploadsCopy is an exact copy of ExtraUploads: one finding, and the line says so;
 *              IdUploads (the same wrapper, other labels) is named on one ℹ line, not reported;
 *   [summary]  with an unscored pair the summary gives the count, never "none is nearly identical";
 *              with none, it prints what it did;
 *   [code]     the same JSX is not enough: the two files must be the same with only the names they
 *              declare changed, or the pair is unscored; at any size only such a pair gets the
 *              exact-copy line;
 *   [three]    more than three unscored pairs: the first three and `…`, every pair on the result;
 *   [tie]      a component as near to two others is reported as a copy of the one it copies exactly;
 *   [diff]     the same in a diff and in the hook; `similar.block: true` fails on the exact copy only;
 *   [merge]    the same between the two sides of a merge;
 *   [mcp]      `unscoredPairs` is on the dna_similar payload, at most 50 pairs with the full count.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runSimilar } from '../core/index.mjs'
import { withOutputSink } from '../core/output.mjs'
import { similarToolGroup } from '../mcp/tools/similar-tools.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
const tmps = []
const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-752-gitcfg-')); tmps.push(cfgDir)
fs.writeFileSync(path.join(cfgDir, 'gitconfig'), '')
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: path.join(cfgDir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }
const git = (root, ...a) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: root, encoding: 'utf8', env: ENV })
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const similar = async (root, opts = {}) => { const lines = []; const result = await withOutputSink((a) => { lines.push(a.map(String).join(' ')) }, () => runSimilar({ root, ...opts })); return { result, out: lines.join('\n') } }
// the hook's own command, on the staged change
const hook = (root) => { const r = spawnSync(process.execPath, [BIN, 'check', '--only=lint,cn'], { cwd: root, encoding: 'utf8', env: { ...ENV, DNA_HOOK: '1', DNA_HOOK_SIMILAR: '1' } }); return { code: r.status, out: r.stdout + r.stderr } }

function project(files, similarCfg) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-752-'))); tmps.push(root)
  w(root, '.dna/identity.yaml', 'palette:\n  brand: { value: "#0055aa", from: code }\nscales:\n  spacing: 4\n')
  w(root, 'app/index.css', ':root { --brand: #0055aa; }\n')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['app'], tokenSources: ['app/index.css'], inventory: { dirs: ['app/components'] }, vendored: false, ...(similarCfg ? { similar: similarCfg } : {}) }))
  w(root, '.gitignore', '.dna/*.jsonl\n.dna/state.json\n')
  for (const [n, c] of Object.entries(files)) w(root, `app/components/${n}.tsx`, c)
  return root
}
const commit = (root, msg = 'init') => { git(root, 'add', '-A'); return git(root, 'commit', '-qm', msg, '--no-verify') }
const repo = (files, similarCfg) => { const root = project(files, similarCfg); git(root, 'init', '-q', '-b', 'main'); commit(root); return root }

const FILE_DROP = `export function FileDrop({ label, accept }: any) {
  return (
    <label className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border-2 border-dashed p-8 text-center">
      <span className="text-sm font-medium">{label}</span>
      <span className="text-xs text-muted-foreground">Drag a file here or click to browse</span>
      <input type="file" accept={accept} className="sr-only" />
    </label>
  )
}
`
// a thin wrapper: 3 features of its own (root, one class, one edge)
const uploads = (name, a, b) => `import { FileDrop } from './FileDrop'
export function ${name}() {
  return (
    <div className="space-y-3">
      <FileDrop label="${a}" accept=".pdf" />
      <FileDrop label="${b}" accept=".pdf,.jpg" />
    </div>
  )
}
`
const EXTRA = uploads('ExtraUploads', 'Floor plan', 'Other')
const COPY = uploads('ExtraUploadsCopy', 'Floor plan', 'Other')
const ID = uploads('IdUploads', 'Passport', 'Proof of address')
const chip = (name, slot) => `export function ${name}({ children, label }: any) {
  return <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs font-medium">{${slot}}</span>
}
`
const pairOf = (d) => [d.component, d.name].sort().join('~')
const NONE = /none is nearly identical to another/
const EXACT = /library component (ExtraUploadsCopy is an exact copy of ExtraUploads|ExtraUploads is an exact copy of ExtraUploadsCopy): the same file with only its own names changed/

try {
  console.log('[audit] the issue\'s project')
  {
    const root = project({ FileDrop: FILE_DROP, ExtraUploads: EXTRA, ExtraUploadsCopy: COPY, IdUploads: ID })
    const { result, out } = await similar(root, { audit: true })
    expect(result.findings?.length === 1 && pairOf(result.findings[0]) === 'ExtraUploads~ExtraUploadsCopy' && result.findings[0].via === 'exact-copy', 'one finding: the exact copy (IdUploads and FileDrop are in none)', out)
    expect(EXACT.test(out) && !/almost the same classes/.test(out), 'the line says it is an exact copy', out)
    expect(result.unscoredPairs?.count === 2 && result.unscoredPairs.pairs.map(pairOf).sort().join() === 'ExtraUploadsCopy~IdUploads,ExtraUploads~IdUploads', 'the preset pairs are on the result (unscoredPairs)', JSON.stringify(result.unscoredPairs))
    expect(out.split('\n').filter((l) => /ℹ 2 pair\(s\) of library components not scored/.test(l) && /app\/components\/ExtraUploads\.tsx:4 ExtraUploads ~ <IdUploads>/.test(l) && !/…/.test(l)).length === 1, 'and named on one ℹ line', out)
    expect(result.droppedComposition?.matches.some((d) => pairOf(d) === 'ExtraUploads~FileDrop'), 'ExtraUploads ~ FileDrop is still composition', JSON.stringify(result.droppedComposition))
    // whitespace is collapsed; the text is otherwise compared as written
    w(root, 'app/components/ExtraUploadsCopy.tsx', COPY.replace(/\n {6}</g, '\n\t\t\t\t<'))
    expect((await similar(root, { audit: true })).result.findings?.length === 1, 'a copy indented another way is the same code')
  }

  console.log('[summary] the count, never "none is nearly identical"')
  {
    const root = project({ FileDrop: FILE_DROP, ExtraUploads: EXTRA, IdUploads: ID })
    const { result, out } = await similar(root, { audit: true })
    expect(!(result.findings ?? []).length && result.unscoredPairs?.count === 1 && result.code === 0, 'the preset pair is not reported', out)
    expect(!NONE.test(out) && /^similar — nothing to check .*no copy found, 1 pair\(s\) with too few features of their own to score \(below\)$/m.test(out), 'the summary gives the count', out)
    w(root, 'app/screens/Home.tsx', 'export function Home() {\n  return <main className="mx-auto max-w-4xl px-6 py-12 text-left leading-loose tracking-wide">Hello</main>\n}\n')
    const s = await similar(root, { audit: true })
    expect(/^✓ similar — .*; 1 pair\(s\) with too few features of their own to score \(below\)$/m.test(s.out), 'so does the ✓ summary of a run that read a screen', s.out)
    const none = await similar(project({ FileDrop: FILE_DROP, ExtraUploads: EXTRA }), { audit: true })
    expect(NONE.test(none.out) && !/not scored|too few features of their own/.test(none.out) && !('unscoredPairs' in none.result), 'with no such pair, the summary is as before', none.out)
  }

  console.log('[code] the same JSX, and what its names mean')
  {
    const TABLE = `export function DataTable({ columns, data }: any) {
  return <div className="rounded-md border bg-card p-4 text-sm shadow-sm"><table className="w-full caption-bottom"><tr className="border-b font-medium">{columns.length}{data}</tr></table></div>
}
`
    // `top`: the file's own lines; `body`: lines before the return
    const table = (name, { top = '', body = '', params = '{ data }: any', dir = '.' } = {}) => `import { DataTable } from '${dir}/DataTable'
${top}
export function ${name}(${params}) {
  ${body}
  return <div className="space-y-4"><DataTable columns={columns} data={data} /></div>
}
`
    const own = (a) => `const columns = ['${a}', 'date']`
    const nested = 'const base = 4\nconst columns = [base]'
    const cases = [
      // [what, Users' file, Orders' file, a copy?, where Orders' file is]
      ['each with its own `const columns`', { top: own('name') }, { top: own('total') }, false],
      ['a copy with its file-level constant', { top: own('name') }, { top: own('name') }, true],
      ['a constant exported in one file only', { top: `export ${own('name')}` }, { top: own('name') }, false],
      ['`columns` imported from two modules', { top: "import { columns } from './users'" }, { top: "import { columns } from './orders'" }, false],
      ['`columns` imported from one module', { top: "import { columns } from './users'" }, { top: "import { columns } from './users'" }, true],
      ['two exports of one module under one name', { top: "import { a as columns } from './cols'" }, { top: "import { b as columns } from './cols'" }, false],
      ['a default and a named import', { top: "import columns from './cols'" }, { top: "import { columns } from './cols'" }, false],
      ['one package', { top: "import { columns } from 'cols'" }, { top: "import { columns } from 'cols'" }, true],
      ['declared in one file, imported in the other', { top: own('name') }, { top: "import { columns } from './users'" }, false],
      ['`columns` made inside the body', { body: "const columns = useColumns('users')" }, { body: "const columns = useColumns('orders')" }, false],
      ['other parameters', { top: own('name') }, { top: own('name'), params: '{ rows: data }: any' }, false],
      ['a constant made from another constant that differs', { top: nested }, { top: nested.replace('4', '5') }, false],
      ['a constant made from another constant that does not', { top: nested }, { top: nested }, true],
      ['a file-level function', { top: 'function make() { return 4 }\nconst columns = make()' }, { top: 'function make() { return 4 }\nconst columns = make()' }, true],
      ['a component that names itself', { top: own('name'), body: 'const id = UsersTable.name' }, { top: own('name'), body: 'const id = OrdersTable.name' }, true],
      ['declared in one file only', { top: own('name') }, {}, false],
      ['declared in the other file only', {}, { top: own('total') }, false],
      ['destructured from two sources', { top: "import { users as src } from './cols'\nconst { columns } = src" }, { top: "import { orders as src } from './cols'\nconst { columns } = src" }, false],
      ['a copy in another folder, its imports adjusted', { top: "import { columns } from './users'" }, { dir: '..', top: "import { columns } from '../users'" }, true, 'orders/OrdersTable'],
      ['in another folder, the same import text is another module', { top: "import { columns } from './users'" }, { dir: '..', top: "import { columns } from './users'" }, false, 'orders/OrdersTable'],
      ['in another folder, a require of the same text', { body: "const { columns } = require('./users')" }, { dir: '..', body: "const { columns } = require('./users')" }, false, 'orders/OrdersTable'],
    ]
    for (const [what, a, b, copy, at = 'OrdersTable'] of cases) {
      const { result, out } = await similar(project({ DataTable: TABLE, UsersTable: table('UsersTable', a), [at]: table('OrdersTable', b) }), { audit: true })
      const f = result.findings ?? []
      expect(copy ? f.length === 1 && f[0].via === 'exact-copy' && !result.unscoredPairs : !f.length && result.unscoredPairs?.pairs.map(pairOf).join() === 'OrdersTable~UsersTable', `${what}: ${copy ? 'an exact copy' : 'named, not reported'}`, out)
    }
    const moved = await similar(project({ FileDrop: FILE_DROP, ExtraUploads: EXTRA, 'uploads/ExtraUploadsCopy': COPY.replace('./FileDrop', '../FileDrop') }), { audit: true })
    expect(moved.result.findings?.length === 1 && EXACT.test(moved.out), 'ExtraUploadsCopy in another folder: an exact copy', moved.out)
    // whole files: `one` with every whole word User(s) changed to Order(s) is `two`, unless given
    const DROP = "import { FileDrop } from './FileDrop'\n"
    const BODY = '<div className="space-y-3"><FileDrop label="a" /></div>'
    const FN = `export function Users() { return ${BODY} }\n`
    const orders = (src) => src.replace(/Users/g, 'Orders')
    const files = [
      // real copies
      ['a function', FN, orders(FN), true],
      ['a default export', `export default function Users() { return ${BODY} }\n`, null, true],
      ['an arrow', `export const Users = () => ${BODY}\n`, null, true],
      ['memo', `import { memo } from 'react'\nexport const Users = memo(() => ${BODY})\n`, null, true],
      ['an inner function, renamed too', `function UsersLabel() { return 'a' }\nexport function Users() { return <div className="space-y-3"><FileDrop label={UsersLabel()} /></div> }\n`, null, true],
      ['an inner function that kept its name', `function label() { return 'a' }\nexport function Users() { return <div className="space-y-3"><FileDrop label={label()} /></div> }\n`, null, true],
      ['forwardRef with a named function and displayName', `import { forwardRef } from 'react'\nexport const Users = forwardRef(function Users(p: any, ref: any) { return ${BODY} })\nUsers.displayName = 'Users'\n`, null, true],
      ['forwardRef, only the const renamed', `import { forwardRef } from 'react'\nexport const Users = forwardRef(function Users(p: any, ref: any) { return ${BODY} })\nUsers.displayName = 'Users'\n`, `import { forwardRef } from 'react'\nexport const Orders = forwardRef(function Users(p: any, ref: any) { return ${BODY} })\nOrders.displayName = 'Users'\n`, true],
      ['a renamed props type', `type UsersProps = { id: string }\nexport function Users(p: UsersProps) { return ${BODY} }\n`, null, true],
      ['a class', `import { Component } from 'react'\nexport class Users extends Component { limit = 1; #left = 2; render() { return ${BODY} } }\n`, null, true],
      ['a changed comment', `// the users\n${FN.replace('return', '/* a */ return').replace('</div>', '{/* b */}</div>')}`, `/** the orders */\n${orders(FN)}`, true],
      ['other quotes, semicolons, parentheses and a trailing comma', `const list = ['a', 'b']\n${FN}`, `const list = [\n  "a",\n  "b",\n];\n${orders(FN).replace('<div', '(\n<div').replace('</div>', '</div>\n);')}`, true],
      ['`export { X }` after the declaration', `function Users() { return ${BODY} }\nexport { Users }\n`, null, true],
      ['two components, each a copy at its place', `${FN}export function UsersTwo() { return <section className="space-y-3"><FileDrop label="b" /></section> }\n`, null, true],
      // the name the file declares is also a name of something else
      ['`api.Users` against `api.Orders`', `import { api } from './api'\nexport function Users() { const d = api.Users; return ${BODY} }\n`, null, false],
      ['`<Tab.Users/>`', `import { Tab } from './tab'\nexport function Users() { return <div className="space-y-3"><FileDrop label="a" /><Tab.Users /></div> }\n`, null, false],
      ['`Tab.Users` as a value', `import { Tab } from './tab'\nexport function Users() { return <div className="space-y-3"><FileDrop label={Tab.Users} /></div> }\n`, null, false],
      ['`<Icons.Users/>` in a prop', `import * as Icons from './icons'\nexport function Users() { return <div className="space-y-3"><FileDrop label="a" accept={<Icons.Users />} /></div> }\n`, null, false],
      ['`const { Users } = load()`', `import { load } from './load'\nconst { Users: Row } = load()\nexport function Users() { return <div className="space-y-3"><FileDrop label={Row} /></div> }\n`, null, false],
      ['a destructured key that declares the name', `import { load } from './load'\nconst { UsersList } = load()\nexport function Users() { return <div className="space-y-3"><FileDrop label={UsersList} /></div> }\n`, null, false],
      ['a key `{ Users }`', `import { track } from './track'\nexport function Users() { track({ Users }); return ${BODY} }\n`, null, false],
      ['an object key', `const map = { Users: 1 }\nexport function Users() { return <div className="space-y-3"><FileDrop label={map} /></div> }\n`, null, false],
      ['an imported name', `import { Users as rows } from './data'\nexport function Users() { return <div className="space-y-3"><FileDrop label={rows} /></div> }\n`, null, false],
      ['an attribute', `export function Users() { return <div className="space-y-3"><FileDrop Users label="a" /></div> }\n`, null, false],
      ['a name in a type import', `type Row = import('./types').Users\nexport function Users(p: Row) { return ${BODY} }\n`, null, false],
      ['a type of a namespace', `import type * as T from './types'\nexport function Users(p: T.Users) { return ${BODY} }\n`, null, false],
      ['a re-exported name', `const Row = 1\nexport { Row } from './rows'\n${FN}`, `const Col = 1\nexport { Col } from './rows'\n${orders(FN)}`, false],
      ['the name something is exported as', `const Row = 1, one = Row\nexport { one as Row }\n${FN}`, `const Col = 1, one = Col\nexport { one as Col }\n${orders(FN)}`, false],
      ['a host tag', `const i = 1\nexport function Users() { return <div className="space-y-3"><i /><FileDrop label={i} /></div> }\n`, `const b = 1\nexport function Orders() { return <div className="space-y-3"><b /><FileDrop label={b} /></div> }\n`, false],
      ['a displayName that is another declared name', `const First = 1\n${FN}Users.displayName = 'First'\n`, `const Second = 1\n${orders(FN)}Orders.displayName = 'Second'\n`, false],
      ['a named function that means itself, against one that means the component', `import { forwardRef } from 'react'\nexport const Users = forwardRef(function Users(p: any, ref: any) { const me = Users; return ${BODY} })\n`, `import { forwardRef } from 'react'\nexport const Orders = forwardRef(function Users(p: any, ref: any) { const me = Orders; return ${BODY} })\n`, false],
      ['a local that hides the name', `export function Users() { const f = (Users: any) => Users; return ${BODY} }\n`, null, false],
      ['a string that is the name', `export function Users() { return <div className="space-y-3"><FileDrop label="Users" /></div> }\n`, null, false],
      ['JSX text that is the name', `export function Users() { return <div className="space-y-3"><FileDrop>Users</FileDrop></div> }\n`, null, false],
      ['a template', 'export function Users() { return <div className="space-y-3"><FileDrop label={`Users ${1}`} /></div> }\n', null, false],
      ['a private field', `import { Component } from 'react'\nexport class Users extends Component { #a = 1; #b = 2; render() { return <div className="space-y-3"><FileDrop label={this.#a} /></div> } }\n`, `import { Component } from 'react'\nexport class Orders extends Component { #a = 1; #b = 2; render() { return <div className="space-y-3"><FileDrop label={this.#b} /></div> } }\n`, false],
      ['two names changed for one', `const a = 1\nconst b = 2\nexport function Users() { return <div className="space-y-3"><FileDrop label={a} accept={b} /></div> }\n`, `const a = 1\nconst b = 2\nexport function Orders() { return <div className="space-y-3"><FileDrop label={b} accept={a} /></div> }\n`, false],
      // what changes a component from outside its body
      ...[['defaultProps', "Users.defaultProps = { kind: 'a' }"], ['a static', 'Users.limit = 1'], ['another displayName', "Users.displayName = 'First'"], ['an object changed after its declaration', "const cols: any[] = []\ncols.push('a')"]]
        .map(([what, line]) => [what, `${FN}${line}\n`, `${orders(`${FN}${line}`).replace(/'(a|First)'/, "'z'").replace('= 1', '= 2')}\n`, false]),
      ['connect(…)', `import { connect } from 'redux'\nexport const Users = connect((s: any) => s.a)(() => ${BODY})\n`, `import { connect } from 'redux'\nexport const Orders = connect((s: any) => s.b)(() => ${BODY})\n`, false],
      ['connect(…) of an inner function', `import { connect } from 'redux'\nfunction Inner() { return ${BODY} }\nexport const Users = connect((s: any) => s.a)(Inner)\nexport { Inner }\n`, `import { connect } from 'redux'\nfunction Inner2() { return ${BODY} }\nexport const Orders = connect((s: any) => s.b)(Inner2)\nexport { Inner2 }\n`, false],
      ['an `FC<…>` annotation', `import type { FC } from 'react'\nexport const Users: FC<{ a: 1 }> = () => ${BODY}\n`, `import type { FC } from 'react'\nexport const Orders: FC<{ b: 1 }> = () => ${BODY}\n`, false],
      ['type parameters', `export function Users<T extends string>(p: { a: T }) { return ${BODY} }\n`, `export function Orders<T extends number>(p: { a: T }) { return ${BODY} }\n`, false],
      ['a class `extends`', `import { Component, PureComponent } from 'react'\nexport class Users extends Component { render() { return ${BODY} } }\n`, `import { Component, PureComponent } from 'react'\nexport class Orders extends PureComponent { render() { return ${BODY} } }\n`, false],
      ['a class decorator', `import { Component } from 'react'\nimport { at } from './at'\n@at('/a')\nexport class Users extends Component { render() { return ${BODY} } }\n`, `import { Component } from 'react'\nimport { at } from './at'\n@at('/b')\nexport class Orders extends Component { render() { return ${BODY} } }\n`, false],
      ['a directive', `'use client'\n${FN}`, orders(FN), false],
      ['an operator', `export function Users(p: any) { const d = !p.a; return ${BODY} }\n`, `export function Orders(p: any) { const d = +p.a; return ${BODY} }\n`, false],
      ['the parts of a for', `export function Users(p: any) { for (; p.a();) {} return ${BODY} }\n`, `export function Orders(p: any) { for (;; p.a()) {} return ${BODY} }\n`, false],
      ['a file holding other code', FN, `${orders(FN)}export const more = 1\n`, false],
    ]
    const judge = async (what, tree, copy) => {
      const { result, out } = await similar(project({ FileDrop: FILE_DROP, ...tree }), { audit: true })
      const f = result.findings ?? []
      expect(copy ? f.some((x) => x.via === 'exact-copy') && f.length === copy && !(result.unscoredPairs?.pairs ?? []).some((d) => pairOf(d) === 'Orders~Users') : !f.length && result.unscoredPairs?.count >= 1, `${what}: ${copy ? 'an exact copy' : 'named, not reported'}`, out)
    }
    for (const [what, one, two, copy] of files) await judge(what, { Users: DROP + one, Orders: DROP + (two ?? orders(one)) }, copy ? (/two components/.test(what) ? 2 : 1) : 0)
    await judge('two components of one file', { Both: `${DROP}${FN}${orders(FN)}` }, 0)
    await judge('two names of one component', { Both: `${DROP}export const Users = () => ${BODY}\nexport const Orders = Users\n` }, 0)
    {
      const twice = `${FN}${FN.replace('Users', 'UsersTwo')}`
      const { result, out } = await similar(project({ FileDrop: FILE_DROP, Users: DROP + twice, Orders: DROP + orders(twice) }), { audit: true })
      expect(result.unscoredPairs?.pairs.map(pairOf).sort().join() === 'OrdersTwo~Orders,OrdersTwo~Users,Orders~UsersTwo,UsersTwo~Users'.split(',').map((x) => x.split('~').sort().join('~')).sort().join(), 'the same file, another place in it: named, not reported', out)
    }
    await judge('two like components a file, each a copy at its place', { Users: `${DROP}${FN}export function Other() { return ${BODY} }\n`, Orders: `${DROP}${orders(FN)}export function Next() { return ${BODY} }\n` }, 2)

    // what is read from the file's folder or its package
    const up = (src) => src.replace("'./FileDrop'", "'../FileDrop'")
    const uses = (line, use) => `${DROP}${line}\nexport function Users() { return <div className="space-y-3"><FileDrop label={${use}} /></div> }\n`
    const here = [
      ['import.meta.url', uses("const u = new URL('./a.png', import.meta.url)", 'u'), false],
      ['import.meta.env', uses('const u = import.meta.env.DEV', 'u'), true],
      ['import() of a built path', uses("const u = (n: string) => import(`./${n}`)", 'u'), false],
      ['import() of the same relative text', uses("const u = import('./a')", 'u'), false],
      ['a type import() of the same relative text', uses("type U = import('./a').U\nconst u: U = 1", 'u'), false],
      ['import = require() of the same relative text', uses("import u = require('./a')", 'u'), false],
      ['an alias', uses("import { u } from '@/columns'", 'u'), true],
      ['a package', uses("import { u } from '@acme/columns'", 'u'), true],
      ['a scoped alias', uses("import { u } from '@components/x'", 'u'), true],
      ['a baseUrl path', uses("import { u } from 'src/x'", 'u'), true], // generic-ok: a baseUrl import inside a fixture, not a consumer path
    ]
    for (const [what, src, copy] of here) await judge(`${what}, in another folder of the package`, { Users: src, 'orders/Orders': up(orders(src)) }, copy ? 1 : 0)
    for (const [from, copy] of [['@/columns', false], ['~/columns', false], ['#columns', false], ['@components/x', false], ['src/x', false], ['columns', false], ['../columns', true]]) { // generic-ok: import texts inside a fixture, not consumer paths
      const src = uses(`import { u } from '${from}'`, 'u')
      const root = project({ FileDrop: FILE_DROP, 'a/Users': up(src), 'b/Orders': up(orders(src)) })
      for (const d of ['a', 'b']) w(root, `app/components/${d}/package.json`, '{}')
      const { result, out } = await similar(root, { audit: true })
      expect(copy ? result.findings?.[0]?.via === 'exact-copy' : !(result.findings ?? []).length && result.unscoredPairs?.count === 1, `'${from}' in two packages: ${copy ? 'an exact copy' : 'named, not reported'}`, out)
    }
    // 5 features of its own on one side, 4 on the other: still too few to score
    const wide = (name, cls) => uploads(name, 'a', 'b').replace('space-y-3', cls)
    const uneven = { One: wide('One', 'space-y-3 mt-2 pb-1'), Two: wide('Two', 'space-y-3 mt-2') }
    for (const [there, added] of [['One', 'Two'], ['Two', 'One']]) {
      const root = repo({ FileDrop: FILE_DROP, [there]: uneven[there] })
      w(root, `app/components/${added}.tsx`, uneven[added])
      const { result, out } = await similar(root)
      expect(!(result.findings ?? []).length && result.unscoredPairs?.count === 1, `too few features on ${added === 'Two' ? 'the added' : 'the existing'} side only: named, not reported`, out)
    }
    // enough features of its own: reported as on 0.2.45, and the exact-copy line only for the same code
    const toned = (name, tone) => `const tone = '${tone}'\n${chip(name, 'children').replace('<span ', '<span title={tone} ')}`
    const big = await similar(project({ Alpha: toned('Alpha', 'ok'), Beta: toned('Beta', 'bad') }), { audit: true })
    expect(big.result.findings?.length === 1 && big.result.findings[0].via === 'near-identical' && /library component Beta is nearly identical to Alpha: the same root element and almost the same classes/.test(big.out), 'a full-size pair with the same JSX and another constant: 0.2.45\'s line', big.out)
  }

  console.log('[three] four presets: six pairs')
  {
    const root = project({ FileDrop: FILE_DROP, ExtraUploads: EXTRA, IdUploads: ID, TaxUploads: uploads('TaxUploads', 'W-2', '1099'), VisaUploads: uploads('VisaUploads', 'Visa', 'Stamp') })
    const { result, out } = await similar(root, { audit: true })
    const line = out.split('\n').find((l) => /not scored/.test(l)) ?? ''
    expect(result.unscoredPairs?.pairs.length === 6 && /ℹ 6 pair\(s\)/.test(line) && (line.match(/ ~ </g) ?? []).length === 3 && line.endsWith('; …'), 'three on the line and `…`, six on the result', out)
  }

  console.log('[tie] as near to two components: the exact copy is the one named')
  {
    const root = project({ Alpha: chip('Alpha', 'label'), Beta: chip('Beta', 'children'), Copy: chip('Copy', 'children') })
    const { result, out } = await similar(root, { audit: true })
    expect(result.findings?.some((f) => f.component === 'Copy' && f.name === 'Beta' && f.via === 'exact-copy'), 'Copy is reported as a copy of Beta, not of Alpha', out)
  }

  console.log('[diff] a changed library file: a diff, the hook and similar.block')
  for (const block of [false, true]) {
    const root = repo({ FileDrop: FILE_DROP, ExtraUploads: EXTRA }, { block })
    w(root, 'app/components/ExtraUploadsCopy.tsx', COPY)
    const d = await similar(root)
    expect(d.result.findings?.length === 1 && d.result.findings[0].component === 'ExtraUploadsCopy' && d.result.findings[0].name === 'ExtraUploads' && EXACT.test(d.out), `diff: the added copy is reported (block ${block})`, d.out)
    expect(d.result.code === (block ? 1 : 0), `diff: exit ${block ? 1 : 0}`, d.out)
    git(root, 'add', '-A')
    const h = hook(root)
    expect(EXACT.test(h.out) && h.code === (block ? 1 : 0), `hook: the same, exit ${block ? 1 : 0}`, h.out)

    const root2 = repo({ FileDrop: FILE_DROP, ExtraUploads: EXTRA }, { block })
    w(root2, 'app/components/IdUploads.tsx', ID)
    const p = await similar(root2)
    expect(!(p.result.findings ?? []).length && p.result.code === 0 && p.result.unscoredPairs?.count === 1 && !NONE.test(p.out) && /no copy found, 1 pair\(s\)/.test(p.out), `diff: a preset is only named, exit 0 (block ${block})`, p.out)
    git(root2, 'add', '-A')
    const h2 = hook(root2)
    expect(h2.code === 0 && /ℹ 1 pair\(s\) of library components not scored/.test(h2.out), `hook: the same, exit 0 (block ${block})`, h2.out)
  }

  console.log('[merge] what each side of a merge adds')
  const merged = async (base, a, b) => {
    const root = repo(base, { block: true })
    for (const [br, files] of [['a', a], ['b', b]]) { git(root, 'checkout', '-q', '-b', br, 'main'); for (const [n, c] of Object.entries(files)) w(root, `app/components/${n}.tsx`, c); commit(root, br) }
    git(root, 'checkout', '-q', 'main')
    for (const br of ['a', 'b']) git(root, 'merge', '-q', '--no-ff', '--no-verify', '-m', `merge ${br}`, br)
    return { root, ...(await similar(root, { base: 'HEAD^1' })) }
  }
  {
    const { result, out } = await merged({ FileDrop: FILE_DROP }, { ExtraUploads: EXTRA }, { ExtraUploadsCopy: COPY })
    const m = result.mergeFindings ?? []
    expect(m.length === 1 && m[0].via === 'exact-copy' && m[0].keep.name === 'ExtraUploads' && m[0].blocking && /an exact copy, the same file with only its own names changed \(100%\); keep ExtraUploads/.test(out) && result.code === 1, 'an exact copy is a duplicate of the merge, and blocks', out)
    expect(!result.unscoredPairs, 'and is not also named as unscored', JSON.stringify(result.unscoredPairs))
  }
  {
    const { root, result, out } = await merged({ FileDrop: FILE_DROP }, { ExtraUploads: EXTRA }, { IdUploads: ID })
    expect(result.merge?.sides.length === 2 && !(result.mergeFindings ?? []).length && result.code === 0 && result.unscoredPairs?.count === 1 && !NONE.test(out), 'a preset is only named, exit 0', out)
    // against another commit with the same files nothing changed: only the merge pass compares the two
    git(root, 'checkout', '-q', '-b', 'same'); git(root, 'commit', '-q', '--allow-empty', '--no-verify', '-m', 'same files'); git(root, 'checkout', '-q', 'main')
    const only = await similar(root, { base: 'same' })
    expect(only.result.unscoredPairs?.count === 1 && /no JSX files changed vs same.*; 1 pair\(s\) with too few features of their own to score \(below\)/.test(only.out), 'and by the merge pass alone, in the summary too', only.out)
  }
  {
    // only the merge pass compares side a's IdUploads (not changed vs HEAD^1) with the library
    const { result, out } = await merged({ FileDrop: FILE_DROP, ExtraUploads: EXTRA }, { IdUploads: ID }, { Beta: chip('Beta', 'children') })
    expect(!(result.mergeFindings ?? []).length && result.code === 0 && result.unscoredPairs?.pairs.map(pairOf).join() === 'ExtraUploads~IdUploads', 'a preset of a component the base has is named by the merge pass', out)
  }
  {
    // both are copies of Row, which writes the Chip by hand; with each other they share only <Chip>
    const row = (name, inner, imp = '') => `${imp}export function ${name}() {\n  return <div className="space-y-3">${inner}</div>\n}\n`
    const IMP = "import { Chip } from './Chip'\n"
    const { result, out } = await merged(
      { Chip: chip('Chip', 'children'), Row: row('Row', '<span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs font-medium">x</span>') },
      { RowA: row('RowA', '<Chip>a</Chip>', IMP) }, { RowB: row('RowB', '<Chip>b</Chip>', IMP) })
    expect(result.mergeFindings?.[0]?.via === 'copies' && !result.unscoredPairs, 'two copies of one component are reported, so the pair is not named as unscored', out)
  }

  console.log('[mcp] the dna_similar payload')
  {
    const root = project({ FileDrop: FILE_DROP, ExtraUploads: EXTRA, ExtraUploadsCopy: COPY, IdUploads: ID })
    let handler = null
    similarToolGroup.register({ tool: (_n, _d, _s, h) => { handler = h } }, async () => ({ root }))
    const payload = JSON.parse((await handler({ audit: true, cwd: root })).content[0].text)
    expect(payload.count === 1 && payload.findings[0].kind === 'rebuild' && payload.findings[0].via === 'exact-copy', 'the exact copy is a finding, with `via`', JSON.stringify(payload))
    expect(payload.unscoredPairs?.count === 2 && payload.unscoredPairs.pairs.length === 2, 'unscoredPairs names every pair', JSON.stringify(payload.unscoredPairs))
    expect(!('truncated' in (payload.unscoredPairs ?? {})), 'and is not marked as cut')
    const many = project({ FileDrop: FILE_DROP, ...Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`Preset${i}`, uploads(`Preset${i}`, `a${i}`, `b${i}`)])) })
    const cut = JSON.parse((await handler({ audit: true, cwd: many })).content[0].text).unscoredPairs
    expect(cut?.count === 55 && cut.pairs.length === 50 && cut.truncated === true, '55 pairs: the first 50, the full count and `truncated`', JSON.stringify({ ...cut, pairs: cut?.pairs.length }))
    expect((await similar(many, { audit: true })).result.unscoredPairs?.pairs.length === 55, 'the result object keeps all 55')
  }
} finally { for (const t of tmps) fs.rmSync(t, { recursive: true, force: true }) }
console.log(failures ? `\n✗ similar-exact-copy-752 — ${failures} failure(s)` : '\n✓ similar-exact-copy-752 — all checks passed')
process.exit(failures ? 1 : 0)
