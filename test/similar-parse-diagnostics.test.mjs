#!/usr/bin/env node
/**
 * Issue #118 — `core/similar.mjs` never got #105/#111's `parseDiagnostics` fix, and has
 * the identical fabrication gap at BOTH of its `ts.createSourceFile` call sites: parsing
 * files under comparison, and `buildLibrary`'s parse of library-dir files. TypeScript's
 * parser is error-tolerant by design — it never throws on broken syntax, it recovers and
 * keeps parsing — so a syntactically broken `.tsx` produced a degraded-but-still-
 * structurally-shaped AST that `dna similar` confidently scored and reported as a real
 * structural match (reproduced in the issue: a broken `Card` rebuild scored a fabricated
 * 100% match).
 *
 * This locks in the fix at both call sites, plus two regression checks (the core value
 * prop: true positives/negatives must survive the fix untouched).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runSimilar } from '../core/index.mjs'

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dna-similar-diag-'))
const w = (tmp, f, c) => { fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true }); fs.writeFileSync(path.join(tmp, f), c) }
const cfgJson = (dirs) => JSON.stringify({
  includePaths: ['app'],
  tokenSources: ['app/tokens.css'],
  inventory: { dirs },
  rules: {},
})
const BROKEN_TSX = `
export function Broken() {
  return (
    <div className="card-wrap rounded-lg p-4"
      <div className="card-header flex items-center">
        <span className="card-title text-lg">oops unclosed tag above</span>
      </div>
      <div className="card-body">content</div>
    </div>
  )
}
`
const CARD_TSX = `
export function Card({ title, children }: { title: string; children: string }) {
  return (
    <div className="card-wrap rounded-lg p-4">
      <div className="card-header flex items-center">
        <span className="card-title text-lg">{title}</span>
      </div>
      <div className="card-body">{children}</div>
    </div>
  )
}
`
const CARD_REBUILD_TSX = `
export function Screen() {
  return (
    <main>
      <div className="card-wrap rounded-lg p-4">
        <div className="card-header flex items-center">
          <span className="card-title text-lg">Rebuilt</span>
        </div>
        <div className="card-body">stuff</div>
      </div>
    </main>
  )
}
`
const NON_MATCH_TSX = `
export function Screen() {
  return (
    <main>
      <form className="mx-auto max-w-md space-y-6 border-t pt-8">
        <input type="email" className="w-full border-b outline-none" />
        <textarea rows={4} className="w-full resize-none bg-transparent" />
        <button type="submit" className="w-full bg-black text-white py-3">Send</button>
      </form>
    </main>
  )
}
`

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const run = async (files, dirs = ['app/components']) => {
  const tmp = mk()
  w(tmp, 'ds-lint.config.json', cfgJson(dirs))
  w(tmp, 'app/tokens.css', ':root { --ink: 0 0% 0%; }\n')
  for (const [f, c] of Object.entries(files)) w(tmp, f, c)
  let out = ''
  const orig = console.log
  console.log = (...a) => { out += a.join(' ') + '\n' }
  const ret = await runSimilar({ root: tmp, audit: true })
  console.log = orig
  fs.rmSync(tmp, { recursive: true, force: true })
  return { out, ret }
}

console.log('\nsimilar-parse-diagnostics (issue #118) — broken .tsx never scored/matched, real rebuilds still caught')

// ── 1. Broken file under comparison → skipped with parse-error, never scored/matched ──
{
  const { out, ret } = await run({
    'app/components/Card.tsx': CARD_TSX,
    'app/Broken.tsx': BROKEN_TSX,
  })
  expect(!/match to </.test(out), '[scanned-file] broken file under comparison never produces a fabricated match')
  expect(ret.skipped?.byReason?.['parse-error'] >= 1, '[scanned-file] broken file is reported skipped with reason parse-error')
  expect(ret.skipped?.files?.some((s) => s.file === 'app/Broken.tsx'), '[scanned-file] the specific broken file path is named in the skip report')
}

// ── 2. Broken file in the library dir → excluded from the library, reported skipped ──
{
  const { out, ret } = await run({
    'app/components/Card.tsx': CARD_TSX,
    'app/components/Broken.tsx': BROKEN_TSX,
    'app/Screen.tsx': NON_MATCH_TSX,
  })
  expect(ret.skipped?.byReason?.['parse-error'] >= 1, '[library-dir] broken library file is reported skipped with reason parse-error')
  expect(ret.skipped?.files?.some((s) => s.file === 'app/components/Broken.tsx'), '[library-dir] the specific broken library file path is named in the skip report')
  expect(!/<Broken>/.test(out), '[library-dir] broken library file never appears as a match target (excluded from the library)')
}

// ── 3. Regression: a real rebuild of an existing component is still detected ──────────
{
  const { out, ret } = await run({
    'app/components/Card.tsx': CARD_TSX,
    'app/Screen.tsx': CARD_REBUILD_TSX,
  })
  expect(/match to <Card>/.test(out), '[regression] a genuine rebuild of Card is still caught')
  expect(ret.status === 'findings', '[regression] status is findings for a real match')
}

// ── 4. Regression: a real non-matching component still reports no match ───────────────
{
  const { out, ret } = await run({
    'app/components/Card.tsx': CARD_TSX,
    'app/Screen.tsx': NON_MATCH_TSX,
  })
  expect(!/match to </.test(out), '[regression] an unrelated form component is not flagged')
  expect(ret.status === 'pass' || ret.status === 'no-op', '[regression] status reflects no findings')
}

console.log(failures ? `\n✗ similar-parse-diagnostics: ${failures} failure(s)\n` : '\n✓ similar-parse-diagnostics: all checks passed\n')
process.exit(failures ? 1 : 0)
