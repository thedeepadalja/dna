#!/usr/bin/env node
/**
 * Issue #113 — this package's own design comment (core/start.mjs, above `observed`)
 * states the two extractors must agree about what counts as a color: "the two
 * extractors must agree" between `dna start`'s observed-colour scanner and `dna
 * check`'s postcss resolver (`core/resolvers.mjs`'s `resolvePostcss`, the same one that
 * powers real-color-literal linting). This fixture asserts that agreement directly on
 * the same CSS source, covering exactly the vectors #113 fixed: a value fabricated by
 * the old text-scan (comment/url()-id/quoted-string) must NOT be something `dna check`
 * would flag as a real color literal either, and a real declaration value both sides
 * must treat as a genuine color.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { computeIdentity } from '../core/start.mjs'
import { resolverFor } from '../core/resolvers.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
// #330 — the readers this file calls directly (outside a command) use the typescript found from here
await loadDefaultTypescript()

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nstart-check-agreement (issue #113) — dna start\'s observed colours and dna check\'s postcss resolver agree about what counts as a color')

const SRC = [
  ':root { --brand: #2E7D32; }              /* was #FF0000 before the rebrand */',
  '.a { color: #336699; }',
  '.b { fill: url(#a1b2c3); clip-path: url(#fade); }',
  '.c::after { content: "#ffeecc"; }',
].join('\n') + '\n'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-start-check-agreement-'))
fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), SRC)

const startResult = await computeIdentity({ root: tmp })
const startObserved = new Set(startResult.structured.palette.filter((p) => !p.declared).map((p) => p.value))

const model = { colorTokens: new Set(), varDefs: new Set() }
const resolver = resolverFor('app.css', { resolvers: 'auto' })
const checkItems = resolver.resolve('app.css', SRC, model)
const checkColors = new Set(checkItems.filter((it) => it.kind === 'color' && it.hex).map((it) => it.hex.toLowerCase()))

expect(startObserved.has('#336699'), '[agreement] dna start observes the real usage color')
expect(checkColors.has('#336699'), '[agreement] dna check\'s resolver also classifies it as a real color literal')

for (const fabricated of ['#ff0000', '#a1b2c3', '#fade', '#ffeecc']) {
  expect(!startObserved.has(fabricated), `[agreement] dna start does not observe fabricated vector ${fabricated}`)
  expect(!checkColors.has(fabricated), `[agreement] dna check's resolver also never classifies fabricated vector ${fabricated} as a color`)
}

fs.rmSync(tmp, { recursive: true, force: true })

console.log(failures ? `\n✗ start-check-agreement: ${failures} failure(s)\n` : '\n✓ start-check-agreement: all checks passed\n')
process.exit(failures ? 1 : 0)
