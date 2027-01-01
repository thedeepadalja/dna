#!/usr/bin/env node
/**
 * Issue #89 — `resolvers.mjs`/`inventory.mjs`/`similar.mjs` used to check "does
 * `typescript` exist" (does `import('typescript')` resolve) instead of "is `typescript`
 * usable" (does it expose the API these files call: `ScriptTarget`, `createSourceFile`,
 * ...). TypeScript 7's module shape resolves truthy but without that surface, so `ts`
 * stayed truthy-but-broken and the first real call (`ts.createSourceFile(...)`) crashed
 * with an unhandled TypeError instead of degrading to the existing "resolver
 * unavailable, CSS-only mode" tri-state path already used when `typescript` is absent.
 *
 * Fix lives in the shared `core/ts-capability.mjs` helper (`isUsableTs`/
 * `loadTypescript`), imported by all three affected files.
 *
 * Three layers of proof, not just reasoning about the code:
 *   1. isUsableTs() unit-tested against fixture shapes, including the REAL installed
 *      typescript (regression guard: must stay usable).
 *   2. End-to-end, typescript ABSENT: a child process is started with a Node ESM loader
 *      hook (test/fixtures/absent-ts-loader.mjs) that makes `import('typescript')`
 *      reject, exercising the same already-correct path as before this fix
 *      (regression guard).
 *   3. End-to-end, typescript PRESENT BUT API-INCOMPATIBLE: a child process is started
 *      with a loader hook (test/fixtures/fake-ts-loader.mjs) that shadows the
 *      `typescript` specifier with a stub module — present, truthy, missing
 *      ScriptTarget/createSourceFile, i.e. TypeScript 7's shape — for the WHOLE
 *      process, then exercises resolvers.mjs, inventory.mjs and similar.mjs's real
 *      entry points and reports whether any of them threw. This is what actually
 *      proves the validation gate catches the incompatible-but-present case, not just
 *      the predicate in isolation.
 */
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isUsableTs, loadTypescript } from '../core/ts-capability.mjs'
import realTs from 'typescript'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

console.log('\nts-capability fixture — incompatible-but-present `typescript` degrades, never throws')

// ── 1. isUsableTs() unit fixtures ──────────────────────────────────────────────
expect(isUsableTs(null) === false, 'isUsableTs(null) → false (absent)')
expect(isUsableTs(undefined) === false, 'isUsableTs(undefined) → false')
expect(isUsableTs({}) === false, 'isUsableTs({}) → false (empty object)')
expect(isUsableTs({ version: '7.0.0' }) === false, 'isUsableTs({version}) → false (TS7-shaped stub: truthy, no API)')
expect(isUsableTs({ ScriptTarget: {} }) === false, 'isUsableTs({ScriptTarget only}) → false (missing createSourceFile)')
expect(isUsableTs({ createSourceFile: () => {} }) === false, 'isUsableTs({createSourceFile only}) → false (missing ScriptTarget)')
expect(isUsableTs({ ScriptTarget: {}, createSourceFile: () => {} }) === true, 'isUsableTs({both}) → true (minimal usable shape)')
// regression guard: the REAL installed typescript must still be recognized as usable
expect(isUsableTs(realTs) === true, 'isUsableTs(real installed typescript) → true (regression guard)')

// loadTypescript() against the real, currently-installed typescript@5.x
const loaded = await loadTypescript()
expect(loaded === realTs, 'loadTypescript() with real typescript installed → returns it unchanged')

// ── 2. end-to-end: typescript ABSENT (regression guard — must already work) ────
// `--experimental-loader` (not `--import` + `module.register()`) so this test runs on
// this package's declared floor, Node 18.17.0 — `--import` was only added in Node
// 18.19.0/20.6.0 and is a hard CLI parse error ("bad option: --import") below that.
const absentOut = execFileSync(
  process.execPath,
  ['--experimental-loader', './fixtures/absent-ts-loader.mjs', './fixtures/incompatible-ts-child.mjs'],
  { cwd: __dirname, encoding: 'utf8' },
)
const absentResults = JSON.parse(absentOut)

expect(absentResults.resolvers.threw !== true, `[absent] resolvers.mjs did not throw (${absentResults.resolvers.message ?? 'ok'})`)
expect(absentResults.resolvers.jstsRegistered === false, '[absent] resolvers.mjs: RESOLVERS has no jsts entry')
expect(absentResults.inventory.threw !== true, `[absent] inventory.mjs did not throw (${absentResults.inventory.message ?? 'ok'})`)
expect(absentResults.inventory.status === 'no-op', `[absent] inventory.mjs: status 'no-op' (got '${absentResults.inventory.status}')`)
expect(absentResults.inventory.code === 0, `[absent] inventory.mjs: exit code 0 (got ${absentResults.inventory.code})`)
expect(absentResults.similar.threw !== true, `[absent] similar.mjs did not throw (${absentResults.similar.message ?? 'ok'})`)
expect(absentResults.similar.status === 'no-op', `[absent] similar.mjs: status 'no-op' (got '${absentResults.similar.status}')`)
expect(absentResults.similar.code === 0, `[absent] similar.mjs: exit code 0 (got ${absentResults.similar.code})`)

// ── 3. end-to-end: typescript PRESENT BUT API-INCOMPATIBLE (TS7 shape) ─────────
const childOut = execFileSync(
  process.execPath,
  ['--experimental-loader', './fixtures/fake-ts-loader.mjs', './fixtures/incompatible-ts-child.mjs'],
  { cwd: __dirname, encoding: 'utf8' },
)
const results = JSON.parse(childOut)

expect(results.resolvers.threw !== true, `resolvers.mjs did not throw (${results.resolvers.message ?? 'ok'})`)
expect(results.resolvers.jstsRegistered === false, 'resolvers.mjs: RESOLVERS has no jsts entry (CSS-only degrade, same as ts absent)')
expect(results.resolvers.resolverFound === false, 'resolvers.mjs: resolverFor a .tsx file → null (CSS-only degrade, same as ts absent)')

expect(results.inventory.threw !== true, `inventory.mjs did not throw (${results.inventory.message ?? 'ok'})`)
expect(results.inventory.status === 'no-op', `inventory.mjs: status 'no-op' (got '${results.inventory.status}')`)
expect(results.inventory.code === 0, `inventory.mjs: exit code 0 (got ${results.inventory.code})`)

expect(results.similar.threw !== true, `similar.mjs did not throw (${results.similar.message ?? 'ok'})`)
expect(results.similar.status === 'no-op', `similar.mjs: status 'no-op' (got '${results.similar.status}')`)
expect(results.similar.code === 0, `similar.mjs: exit code 0 (got ${results.similar.code})`)

console.log(failures === 0 ? `\n✓ ts-capability: all checks passed\n` : `\n✗ ts-capability: ${failures} failure(s)\n`)
process.exit(failures === 0 ? 0 : 1)
