#!/usr/bin/env node
/**
 * Issue #3: a capitalised export built by a call that never returns a component (`z.object(…)`,
 * `createContext(…)`, `cva(…)`) is no library component: `dna inventory` names it as what it is, and
 * `dna similar` neither counts it nor compares with it. Decided by what the file imports, so a
 * component factory, and a component with a schema-like name, stay components.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-non-components-')))
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))
let failures = 0
const check = (name, fn) => {
  try { fn(); console.log(`  ✓ ${name}`) } catch (e) { failures++; console.log(`  ✗ ${name}\n      ${String(e.message).split('\n').slice(0, 30).join('\n      ')}`) }
}
let n = 0
const project = (files) => {
  const dir = path.join(tmp, `p${n++}`)
  const all = { 'ds-lint.config.json': JSON.stringify({ includePaths: ['app'], tokenSources: [], inventory: { dirs: ['app/lib'] } }), ...files }
  for (const [f, text] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text) }
  return dir
}
const dna = (cwd, ...args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', maxBuffer: 2 ** 26 }); return { code: r.status, stdout: r.stdout, out: r.stdout + r.stderr } }
const inventory = (dir) => { const d = JSON.parse(dna(dir, 'inventory', '--json').stdout); return { components: d.components.map((c) => c.name).sort(), others: (d.skipped?.files ?? []).filter((s) => s.reason === 'not-a-component'), skipped: d.skipped } }

console.log('\nexports that are no components (#3)')

const IMPORTS = `import { z } from 'zod'
import * as zod4 from 'zod/v4'
import * as yup from 'yup'
import * as v from 'valibot'
import { type } from 'arktype'
import { object as shape } from 'superstruct'
import * as AllOfReact from 'react'
import React, { createContext, forwardRef, memo, lazy, createContext as makeContext } from 'react'
import { createStore } from 'zustand/vanilla'
import { cva } from 'class-variance-authority'
import { tv } from 'tailwind-variants'
import { createTheme } from '@mui/material/styles'
import styled from 'styled-components'
import { createContext as localContext } from './context'
import { cva as aliasCva } from '@/lib/cva'
import { make } from './make'
import { createTheme as baseTheme, tv as baseTv } from 'components/make'
import { createStore as baseStore } from 'app/factories'
import { createContext as workspaceContext } from '@acme/ui'
`
const OTHERS = {
  ZForm: 'z.object({ a: z.string() })', ZChain: 'z.object({}).strict().optional()', ZNew: 'zod4.string()', YForm: 'yup.object({})', VForm: 'v.object({})', AForm: 'type({ a: "string" })', SForm: 'shape({})',
  ZBase: '(z.object({}) as any)', ZExtended: 'ZBase.extend({ b: z.string() }).strict()', ZAgain: 'ZExtended.pick({ b: true })',
  Ctx: 'createContext(null)', CtxTyped: 'createContext<string | null>(null)', CtxMember: 'React.createContext(null)', CtxNamespace: 'AllOfReact.createContext(null)', CtxRenamed: 'makeContext(null)', Store: 'createStore<string>()(() => ({}))', ButtonVariants: "cva('p-4')", CardVariants: "tv({ base: 'p-4' })", Theme: 'createTheme({})',
}
const COMPONENTS = {
  Fwd: 'forwardRef((p, ref) => <b ref={ref}>x</b>)', Memo: 'memo(() => <b>x</b>)', MemberMemo: 'React.memo(() => <b>x</b>)', Lazy: "lazy(() => import('./x'))", Styled: 'styled(Fwd)({})', StyledDiv: 'styled.div({})', Body: "make('Body', 'p')", LocalMade: "localMake('p')",
  ZCard: '() => <b>x</b>', ZPanel: "localMake('div')", FromLocal: 'localContext(null)', FromAlias: 'aliasCva(null)', Shadowed: 'tvLocal(null)', StoreView: 'Store.view(() => <b>x</b>)', CtxPart: 'Ctx.with(() => <b>x</b>)', BaseTheme: "baseTheme('Body', 'p')", BaseTv: "baseTv('p')", BaseStore: "baseStore('p')", WorkspaceContext: "workspaceContext('p')", SchemaCalled: 'ZBase(() => <b>x</b>)',
}
const LATER = { LateCall: 'ZBase(() => <b>x</b>)' } // after ZBase was read as a schema
const lines = (o) => Object.entries(o).map(([k, e]) => `export const ${k} = ${e}\n`).join('')
const LIB = `${IMPORTS}const localMake = (tag) => () => tag\nconst tvLocal = localMake\n${lines(COMPONENTS)}${lines(OTHERS)}${lines(LATER)}`
await check('[inventory] schemas, contexts, stores, variants and themes are named, not listed', () => {
  const r = inventory(project({ 'app/lib/All.tsx': LIB }))
  assert.deepEqual(r.components, Object.keys({ ...COMPONENTS, ...LATER }).sort())
  assert.deepEqual(r.others.map((s) => s.name).sort(), Object.keys(OTHERS).sort())
  const detail = (name) => r.others.find((s) => s.name === name).detail
  assert.match(detail('ZForm'), /a schema built with zod, not a component/)
  assert.match(detail('ZAgain'), /a schema built with zod/)
  assert.match(detail('CtxMember'), /a context made with createContext from react/)
})
await check('[inventory] the printed list: one line, no warning, the rest counted', () => {
  const r = dna(project({ 'app/lib/All.tsx': LIB }), 'inventory')
  assert.equal(r.code, 0)
  assert.match(r.out, new RegExp(`ℹ ${Object.keys(OTHERS).length} exported value\\(s\\) not listed, not components .*and ${Object.keys(OTHERS).length - 5} more`))
  assert.doesNotMatch(r.out, /⚠/)
  const only = dna(project({ 'app/lib/s.ts': "import { z } from 'zod'\nexport const ZForm = z.object({})\n" }), 'inventory')
  assert.match(only.out, /nothing to list[\s\S]*ℹ 1 exported value/)
})
await check('[inventory] another name, a default export and a barrel say the same, once each', () => {
  const r = inventory(project({
    'app/lib/schema.ts': "import { z } from 'zod'\nconst ZForm = z.object({})\nexport { ZForm, ZForm as Renamed }\nexport default ZForm\n", 'app/lib/inline.ts': "import { z } from 'zod'\nexport const ZTwo = z.object({})\nexport default ZTwo\n",
    'app/lib/top.ts': "export { ZForm as Top } from './index'\n",
    'app/lib/index.ts': "export { ZForm } from './schema'\nexport { default as ZThree } from './inline'\nexport * from './inline'\n", 'app/lib/Alias.ts': "import { z } from 'zod'\nconst base = z.object({})\nexport const Alias = base\n",
  }))
  assert.deepEqual(r.components, [])
  assert.deepEqual(r.others.map((s) => `${s.file} ${s.name}`).sort(), ['app/lib/Alias.ts Alias', 'app/lib/index.ts ZForm', 'app/lib/index.ts ZThree', 'app/lib/inline.ts ZTwo', 'app/lib/schema.ts Renamed', 'app/lib/schema.ts ZForm', 'app/lib/top.ts Top'])
  assert.deepEqual(Object.keys(r.skipped.byReason), ['not-a-component'])
})
await check('[similar] they are in no count and in no line', () => {
  const lib = { 'app/lib/Card.tsx': 'export const Card = () => (\n  <div className="rounded border bg-white p-4 shadow"><h3 className="text-lg font-bold">a</h3><p className="mt-2 text-sm">b</p></div>\n)\n' }
  const plain = project(lib), mixed = project({ ...lib, 'app/lib/All.tsx': `${IMPORTS}${lines(OTHERS)}` })
  const [a, b] = [plain, mixed].map((d) => dna(d, 'similar', '--audit').out.replaceAll(d, ''))
  assert.equal(b, a)
  assert.doesNotMatch(b, /ZForm|Ctx|Variants/)
})
await check('[inventory] a schema built on thousands of others is read, and the file with it', () => {
  const chain = Array.from({ length: 12000 }, (_, i) => `export const B${i + 1} = B${i}.extend({})\n`).reverse().join('')
  const r = inventory(project({ 'app/lib/long.ts': `import { z } from 'zod'\n${chain}const B0 = z.object({})\nexport const Real = make('p')\n` }))
  assert.equal(r.others.length, 12000)
  assert.deepEqual(r.components, ['Real'])
})
await check('[inventory] a name that leads back to itself ends', () => {
  const r = inventory(project({ 'app/lib/loop.ts': 'const A = B.x({}), B = A.y({})\nexport { A, B }\n' }))
  assert.deepEqual(r.components, ['A', 'B'])
})

console.log(failures ? `\n✗ library-non-components: ${failures} check(s) failed` : '\n✓ library-non-components: all checks passed')
process.exit(failures ? 1 : 0)
