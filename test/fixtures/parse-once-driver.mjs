/**
 * Driver for test/parse-once.test.mjs (issue #521), run under counting-ts-loader.mjs so every
 * `createSourceFile` is counted per file. Two phases, one JSON line `RESULT {...}` on stdout:
 *   - `oneRun`: lint (every `check` step), `dna similar` and `dna inventory` inside ONE parse
 *     cache (what `dna check --audit` is for lint, and what a run that asks all three is);
 *   - `calls`: two `dna_check`-shaped calls (`buildCheckDocument`) in this process with a file
 *     changed between them — same size, same mtime, other content.
 */
import fs from 'node:fs'
import path from 'node:path'
import { withParseCache, changedStylesheets, parseCacheStats } from '../../core/parse-cache.mjs'
import { buildCheckDocument } from '../../core/check-document.mjs'
import { runSimilar, runInventory, runDoctor, runLint, runStart } from '../../core/index.mjs'
import { silently } from '../../mcp/silence.mjs'
import { setEngine } from '../../core/engine.mjs'
setEngine('old') // #694: parse-once's checks read the old engine's findings; learned is the default

await import('typescript') // evaluates the counting module (counting-ts-loader.mjs) before anything is counted
const root = process.argv[2]
const counts = globalThis.__dnaParseCounts
const take = () => { const o = Object.fromEntries(counts); counts.clear(); return o }

let guard = -1, sheets = 0
await silently(() => withParseCache(async () => {
  await buildCheckDocument({ root, audit: true })
  await runSimilar({ root, audit: true })
  await runInventory({ root, json: true })
  await runDoctor({ root })
  guard = changedStylesheets(); sheets = parseCacheStats().sheetParses
}))
const oneRun = take()

const rulesOf = (doc) => (doc.findings ?? []).map((f) => `${f.file}:${f.line}:${f.rule}:${f.value}`)
const first = await silently(() => buildCheckDocument({ root, audit: true }))
const afterFirst = take()
const target = path.join(root, 'app/Edit.tsx')
const before = fs.statSync(target)
fs.writeFileSync(target, fs.readFileSync(target, 'utf8').replace('p-[13px]', 'p-[14px]'))
fs.utimesSync(target, before.atime, before.mtime) // the size and the mtime are what they were (to the second)
const same = { size: fs.statSync(target).size === before.size, mtime: Math.floor(fs.statSync(target).mtimeMs / 1000) === Math.floor(before.mtimeMs / 1000) }
const second = await silently(() => buildCheckDocument({ root, audit: true }))
const afterSecond = take()

// the write guard on the paths that change files: the `--fix` preview (a plan, nothing written) and `dna start`
let guardWrites = -1
await silently(() => withParseCache(async () => {
  await runLint({ root, audit: true, fixes: true })
  await runStart({ root, force: true, yes: true })
  guardWrites = changedStylesheets()
}))

process.stdout.write(`RESULT ${JSON.stringify({ guard, guardWrites, sheets, oneRun, calls: { afterFirst, afterSecond, same, firstRules: rulesOf(first), secondRules: rulesOf(second) } })}\n`)
