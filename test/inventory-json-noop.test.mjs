#!/usr/bin/env node
/**
 * Issue #524 (i) — `dna inventory --json` printed plain text, not JSON, when there were no
 * `inventory.dirs` or no TypeScript. A machine reader piping it into a JSON parser got a parse
 * error instead of the reason. Now every outcome under --json is one JSON document in the
 * existing shape (`status`, `count`, `components`) with the `reason` and the `message`:
 *   1. no inventory.dirs configured     → reason `no-inventory-dirs`
 *   2. TypeScript not found anywhere    → reason `typescript-unavailable` (a copy of dna with no
 *      `typescript` beside it, over a project that has none either)
 *   3. configured dirs holding nothing  → the same document, no reason (status `no-op`)
 *   4. exit code and the "checked nothing" line are unchanged (exit 2; --allow-empty → 0, line on stderr)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ninventory-json-noop (issue #524) — --json is JSON when there is nothing to list')

const tmps = []
const mk = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); tmps.push(d); return d }
const project = (config) => {
  const d = mk('dna-inv-json-')
  fs.mkdirSync(path.join(d, 'src'))
  fs.writeFileSync(path.join(d, 'ds-lint.config.json'), JSON.stringify(config))
  return d
}
const run = (bin, cwd, args = []) => {
  const r = spawnSync(process.execPath, [bin, 'inventory', '--json', ...args], { cwd, encoding: 'utf8' })
  let doc = null, parseError = null
  try { doc = JSON.parse(r.stdout) } catch (e) { parseError = e.message }
  return { code: r.status, out: r.stdout, err: r.stderr, doc, parseError }
}
const BIN = path.join(PKG, 'bin/dna.mjs')

try {
  {
    const r = run(BIN, project({ includePaths: ['src'] }))
    expect(r.doc && r.doc.status === 'no-op' && r.doc.reason === 'no-inventory-dirs' && r.doc.count === 0 && Array.isArray(r.doc.components) && r.doc.components.length === 0 && r.doc.skipped === null && 'skipped' in r.doc && /no inventory\.dirs configured/.test(r.doc.message), `1: no inventory.dirs → one JSON document with reason no-inventory-dirs (got ${r.parseError ?? ''} ${r.out})`)
    expect(r.code === 2 && /checked nothing/.test(r.err) && !/checked nothing/.test(r.out), `1: exit 2 and the "checked nothing" line stays on stderr (got ${r.code} ${r.err})`)
    const a = run(BIN, project({ includePaths: ['src'] }), ['--allow-empty'])
    expect(a.code === 0 && a.doc?.reason === 'no-inventory-dirs', `1: --allow-empty → exit 0, same document (got ${a.code})`)
  }
  {
    // a copy of this package with every dependency but typescript linked in
    const copy = mk('dna-inv-nots-')
    for (const d of ['bin', 'core', 'figma', 'render', 'mcp']) fs.cpSync(path.join(PKG, d), path.join(copy, d), { recursive: true })
    fs.copyFileSync(path.join(PKG, 'package.json'), path.join(copy, 'package.json'))
    fs.mkdirSync(path.join(copy, 'node_modules'))
    for (const n of fs.readdirSync(path.join(PKG, 'node_modules'))) if (n !== 'typescript') fs.symlinkSync(path.join(PKG, 'node_modules', n), path.join(copy, 'node_modules', n))
    const r = run(path.join(copy, 'bin/dna.mjs'), project({ includePaths: ['src'], inventory: { dirs: ['src'] } }))
    expect(r.doc && r.doc.status === 'no-op' && r.doc.reason === 'typescript-unavailable' && r.doc.count === 0 && r.doc.components.length === 0 && r.doc.skipped === null && /typescript not found/.test(r.doc.message), `2: no TypeScript → one JSON document with reason typescript-unavailable (got ${r.parseError ?? ''} ${r.out})`)
    expect(r.code === 2, `2: exit 2 as before (got ${r.code})`)
  }
  {
    const r = run(BIN, project({ includePaths: ['src'], inventory: { dirs: ['src'] } }))
    expect(r.doc && r.doc.status === 'no-op' && r.doc.count === 0 && Array.isArray(r.doc.components), `3: configured dirs with no components → JSON as before (got ${r.parseError ?? ''} ${r.out})`)
  }
} finally {
  for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
}
console.log(failures ? `\n✗ inventory-json-noop: ${failures} failure(s)\n` : '\n✓ inventory-json-noop: all checks passed\n')
process.exit(failures ? 1 : 0)
