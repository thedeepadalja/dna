#!/usr/bin/env node
/**
 * Similarity fixture — the two rebuild classes that exact matching missed, locked in:
 *   1. a LEAF component clone (structure is one span — the class shape carries it)
 *   2. a tag-swapped tile clone (div>(div,div) rebuilding a div>(span,span))
 * plus a control subtree that must NOT match (fuzzy matching that flags everything
 * gets ignored, which is worse than no rule). Runs on a temp project; generic.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runSimilar } from '../core/index.mjs'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-similar-'))
const w = (f, c) => { fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true }); fs.writeFileSync(path.join(tmp, f), c) }

w('ds-lint.config.json', JSON.stringify({
  includePaths: ['app'],
  tokenSources: ['app/tokens.css'],
  inventory: { dirs: ['app/components'] },
  rules: {},
}))
w('app/tokens.css', ':root { --ink: 0 0% 0%; }\n')
// library: a leaf chip and a two-line tile
w('app/components/Tag.tsx', `
export function Tag({ children }: { children: string }) {
  return <span className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold bg-gray-100 text-gray-600">{children}</span>
}
`)
w('app/components/Tile.tsx', `
export function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">{label}</span>
      <span className="text-lg font-bold text-gray-900">{value}</span>
    </div>
  )
}
`)
// page: plant 1 (leaf clone), plant 2 (tag-swapped tile clone), control (unrelated form)
w('app/pages/Screen.tsx', `
export function Screen() {
  return (
    <main>
      <span className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold bg-gray-100 text-gray-600">new</span>
      <div className="flex flex-col gap-1">
        <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">Revenue</div>
        <div className="text-lg font-bold text-gray-900">$12k</div>
      </div>
      <form className="mx-auto max-w-md space-y-6 border-t pt-8">
        <input type="email" className="w-full border-b outline-none" />
        <textarea rows={4} className="w-full resize-none bg-transparent" />
        <button type="submit" className="w-full bg-black text-white py-3">Send</button>
      </form>
    </main>
  )
}
`)

let out = ''
const orig = console.log
console.log = (...a) => { out += a.join(' ') + '\n' }
const ret = await runSimilar({ root: tmp, audit: true })
console.log = orig
fs.rmSync(tmp, { recursive: true, force: true })

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nsimilar fixture — reinvention must be caught, the control must not')
expect(/match to <Tag>/.test(out), 'leaf clone caught (class shape carries a one-span component)')
expect(/match to <Tile>/.test(out), 'tag-swapped tile clone caught (div/div vs span/span)')
expect(!/form|Send/.test(out) && (out.match(/match to </g) || []).length === 2, 'control form not flagged (exactly 2 findings)')
expect((ret.code ?? ret) === 0, 'advisory: exit 0 with findings')
console.log(failures ? `\n✗ similar fixture — ${failures} failure(s)` : '\n✓ similar fixture — both rebuild classes caught, control clean.')
process.exit(failures ? 1 : 0)
