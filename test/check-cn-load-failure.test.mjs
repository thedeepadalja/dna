#!/usr/bin/env node
/**
 * check:cn load-failure fixture (issue #202) — the `cn` step must never crash the
 * process when the project's cn() helper (or anything it imports) cannot be loaded.
 * Before this fix, a missing dependency (`import 'tailwind-merge'` with no
 * node_modules), a syntax error in the helper, or a helper exporting no `cn` function
 * all threw an uncaught error out of `runCheckCn`'s dynamic `import()` — a raw Node
 * stack trace, no named failure, and (via `bin/dna.mjs`'s `check()`) the lint step's
 * already-printed result lost with it. Each case must now report a named failure,
 * `{ code: 1, status: 'fail', reason: <stable-reason> }`, never a no-op (a configured
 * check that could not run is a false green if silenced) and never an uncaught throw.
 *
 * A genuine ASSERTION failure inside a successfully-loaded helper's run (a real cn
 * regression) must stay on the pre-existing `fail` path with its own output — not be
 * reclassified as a load failure. Covered below as a control case.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runCheckCn, runStart, classifyCnLoadError } from '../core/index.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret, threw = null
  try { ret = await fn() } catch (e) { threw = e } finally { console.log = orig }
  return { output: out, ret, threw }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-check-cn-load-'))
const dir = (name, files = {}) => {
  const d = path.join(tmp, name)
  fs.mkdirSync(d, { recursive: true })
  for (const [f, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true })
    fs.writeFileSync(path.join(d, f), content)
  }
  return d
}

// An identity with at least one size token and one colour token, and `cn.module`
// configured — otherwise runCheckCn short-circuits to a "nothing to check" no-op BEFORE
// ever reaching the import, and the load-failure path this fixture targets would never
// be exercised.
const configWithCn = (module) => JSON.stringify({
  includePaths: ['app'],
  tokenSources: ['app/tokens.css'],
  rules: { 'arbitrary-values': { severity: 'error' } },
  cn: { module },
})

console.log('\ncheck:cn load-failure fixture — the cn step never crashes the process')

// ── 1. missing dependency (ERR_MODULE_NOT_FOUND) — the reported real-world crash ──────
{
  const d = dir('cn-deps-missing', {
    'ds-lint.config.json': configWithCn('cn.mjs'),
    'app/tokens.css': ':root { --size-body: 16px; --ink: #14141a; }',
    'cn.mjs': "import { twMerge } from 'tailwind-merge'\nexport const cn = (...a) => twMerge(...a)\n",
  })
  const { output, ret, threw } = await capture(() => runCheckCn({ root: d }))
  expect(threw === null, `does not throw out of runCheckCn (threw: ${threw?.message})`)
  expect(ret?.code === 1, `exit code 1 (got ${ret?.code})`)
  expect(ret?.status === 'fail', `status 'fail', not a no-op (got ${ret?.status})`)
  expect(ret?.reason === 'cn-deps-missing', `reason 'cn-deps-missing' (got ${ret?.reason})`)
  expect(output.includes('could not load your cn() helper'), `named failure message printed (got: ${output.trim()})`)
  expect(output.includes('Install the project\'s dependencies (npm install) and re-run'), 'message tells the user how to fix it')
  expect(!/at Object\.|at async|node:internal/.test(output), 'no raw Node stack trace in the printed output')
}

// ── 1b. broken import INSIDE the helper's own source — same Node error code as a missing
// npm dependency (ERR_MODULE_NOT_FOUND), but "npm install" can never fix it: the bug is
// in the helper's own import path, not an uninstalled dependency. ─────────────────────
{
  const d = dir('cn-import-not-found', {
    'ds-lint.config.json': configWithCn('cn.mjs'),
    'app/tokens.css': ':root { --size-body: 16px; --ink: #14141a; }',
    'cn.mjs': "import { helper } from './does-not-exist.mjs'\nexport const cn = (...a) => helper(...a)\n",
  })
  const { output, ret, threw } = await capture(() => runCheckCn({ root: d }))
  expect(threw === null, `does not throw out of runCheckCn (threw: ${threw?.message})`)
  expect(ret?.code === 1 && ret?.status === 'fail', `broken internal import → fail (got ${JSON.stringify(ret)})`)
  expect(ret?.reason === 'cn-import-not-found', `reason 'cn-import-not-found' (got ${ret?.reason})`)
  expect(output.includes('does-not-exist.mjs'), `message names the missing specifier (got: ${output.trim()})`)
  expect(!output.includes('npm install'), `message does NOT tell the user to npm install — that can never fix a broken import inside their own helper (got: ${output.trim()})`)
}

// ── 2. syntax error in the helper ──────────────────────────────────────────────────────
{
  const d = dir('cn-syntax-error', {
    'ds-lint.config.json': configWithCn('cn.mjs'),
    'app/tokens.css': ':root { --size-body: 16px; --ink: #14141a; }',
    'cn.mjs': 'export const cn = (...a) => {\n  return a.join( \n', // unterminated
  })
  const { output, ret, threw } = await capture(() => runCheckCn({ root: d }))
  expect(threw === null, `does not throw out of runCheckCn (threw: ${threw?.message})`)
  expect(ret?.code === 1 && ret?.status === 'fail', `syntax error → fail (got ${JSON.stringify(ret)})`)
  expect(ret?.reason === 'cn-syntax-error', `reason 'cn-syntax-error' (got ${ret?.reason})`)
  expect(output.includes('could not load your cn() helper'), 'named failure message printed for syntax error')
}

// ── 3. helper module loads but exports no cn() function ───────────────────────────────
{
  const d = dir('cn-no-export', {
    'ds-lint.config.json': configWithCn('cn.mjs'),
    'app/tokens.css': ':root { --size-body: 16px; --ink: #14141a; }',
    'cn.mjs': 'export const notCn = (...a) => a.join(" ")\n',
  })
  const { output, ret, threw } = await capture(() => runCheckCn({ root: d }))
  expect(threw === null, `does not throw out of runCheckCn (threw: ${threw?.message})`)
  expect(ret?.code === 1 && ret?.status === 'fail', `no export → fail (got ${JSON.stringify(ret)})`)
  expect(ret?.reason === 'cn-no-export', `reason 'cn-no-export' (got ${ret?.reason})`)
  expect(output.includes('exports no cn() function'), 'named failure message printed for missing export')
}

// ── 4. control case: a genuine ASSERTION failure inside a successfully-loaded helper
// stays on the pre-existing fail path, never reclassified as a load failure. Needs a
// REAL identity (size + colour tokens observed in usage), so `dna start` builds one —
// hand-rolling identity.yaml's provenance format would be brittle and miss the point. ─
{
  const d = dir('cn-real-assertion-failure')
  fs.mkdirSync(path.join(d, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(d, 'styles/app.css'), `
:root { --ink: #14141a; --brand: #0a5c36; }
.a { font-size: 16px; color: var(--ink); }
.b { font-size: 16px; }
.c { font-size: 24px; color: var(--brand); }
.d { font-size: 24px; }
`)
  await runStart({ yes: true, root: d })
  // `dna start` already wrote a starter ds-lint.config.json with the right tokenSources —
  // merge cn.module into it rather than clobbering it.
  const startedCfg = JSON.parse(fs.readFileSync(path.join(d, 'ds-lint.config.json'), 'utf8'))
  fs.writeFileSync(path.join(d, 'ds-lint.config.json'), JSON.stringify({ ...startedCfg, cn: { module: 'cn.mjs' } }))
  // drops every second class — simulates a real merge bug, not a load problem.
  fs.writeFileSync(path.join(d, 'cn.mjs'), 'export const cn = (...a) => a.filter((_, i) => i % 2 === 0).join(" ")\n')

  const { output, ret, threw } = await capture(() => runCheckCn({ root: d }))
  expect(threw === null, `does not throw (threw: ${threw?.message})`)
  expect(ret?.code === 1 && ret?.status === 'fail', `real assertion failure → fail (got ${JSON.stringify(ret)})`)
  expect(ret?.reason === undefined, `real assertion failure carries no load-failure reason (got ${ret?.reason})`)
  expect(output.includes('dropping custom tokens'), `existing per-pair assertion output is preserved, unchanged (got: ${output.trim()})`)
}

// ── 5. classifyCnLoadError unit coverage — direct, no real missing-dep/syntax fixture needed.
// A specifier is path-like ONLY if it starts with '.', '/', or a Windows drive letter —
// "contains a slash" is NOT the test: a scoped package (@scope/pkg) or a subpath import
// (pkg/sub) both contain '/' and are still legitimate npm specifiers. Under CJS's
// require() wording Node reports the FULL specifier for a subpath import too (unlike
// ESM, which truncates it to the package name for "Cannot find package"), so both a
// scoped and a subpath specifier reaching "Cannot find module" is a real, reproduced
// case (round 3 review), not a hypothetical. ──────────────────────────────────────────
{
  const reasonFor = (msg, code) => classifyCnLoadError(Object.assign(new Error(msg), { code })).reason
  const cases = [
    // [description, message, code, expected reason]
    ['ESM missing npm package (bare)', "Cannot find package 'tailwind-merge'", 'ERR_MODULE_NOT_FOUND', 'cn-deps-missing'],
    ['ESM missing npm package (scoped)', "Cannot find package '@scope/pkg'", 'ERR_MODULE_NOT_FOUND', 'cn-deps-missing'],
    ['CJS missing npm package (bare)', "Cannot find module 'tailwind-merge'", 'MODULE_NOT_FOUND', 'cn-deps-missing'],
    ['CJS missing npm package (scoped)', "Cannot find module '@scope/pkg'", 'MODULE_NOT_FOUND', 'cn-deps-missing'],
    ['CJS missing npm package (subpath)', "Cannot find module 'tailwind-merge/lite'", 'MODULE_NOT_FOUND', 'cn-deps-missing'],
    ['relative import missing', "Cannot find module './does-not-exist.js'", 'MODULE_NOT_FOUND', 'cn-import-not-found'],
    ['absolute path missing', "Cannot find module '/abs/does-not-exist.js'", 'MODULE_NOT_FOUND', 'cn-import-not-found'],
    ['relative import with a scoped-looking segment', "Cannot find module './lib/@internal/thing.js'", 'MODULE_NOT_FOUND', 'cn-import-not-found'],
  ]
  for (const [desc, msg, code, want] of cases) {
    const got = reasonFor(msg, code)
    expect(got === want, `${desc} → ${want} (got ${got})`)
  }
  expect(classifyCnLoadError(new SyntaxError('Unexpected end of input')).reason === 'cn-syntax-error', 'SyntaxError classifies as cn-syntax-error')
  expect(classifyCnLoadError(new Error('permission denied')).reason === 'cn-load-failed', 'generic error classifies as cn-load-failed')
}

// ── 6. `configPath` threading (issue #215) — `runCheckCn` accepted a `configPath`
// option since #202/#214, but nothing outside this function actually passed one
// through (bin/dna.mjs's `check()` called `runCheckCn({ root: ROOT })`, dropping
// `--config`). Verifies the parameter itself works: a non-default config path is
// actually read (its `cn.module` is honored), and an explicit path that does not
// exist fails loudly rather than silently falling back to built-in defaults — the
// same #214 contract `runLint`'s `configPath` already has. ──────────────────────────
{
  // fontTokens is sourced from `cfg.identity.type` (core/model.mjs), which in turn comes
  // from `.dna/identity.yaml` — always read from that fixed path regardless of
  // `configPath` (core/lint.mjs's `loadConfig`). So a real identity needs `dna start`
  // first, exactly like the fixture-4 control case above, before a custom-path config
  // can be merged in and still see real size/colour tokens.
  const d = dir('cn-config-path')
  fs.mkdirSync(path.join(d, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(d, 'styles/app.css'), ':root { --ink: #14141a; }\n.a { font-size: 16px; color: var(--ink); }\n')
  await runStart({ yes: true, root: d })
  const startedCfg = JSON.parse(fs.readFileSync(path.join(d, 'ds-lint.config.json'), 'utf8'))
  fs.writeFileSync(path.join(d, 'custom.ds-lint.json'), JSON.stringify({ ...startedCfg, cn: { module: 'cn.mjs' } }))
  fs.rmSync(path.join(d, 'ds-lint.config.json'))
  fs.writeFileSync(path.join(d, 'cn.mjs'), 'export const cn = (...a) => a.join(" ")\n')
  const { output, ret, threw } = await capture(() => runCheckCn({ root: d, configPath: 'custom.ds-lint.json' }))
  expect(threw === null, `configPath threading does not throw (threw: ${threw?.message})`)
  expect(ret?.status === 'pass', `a non-default --config path is actually read and its cn.module honored (got ${JSON.stringify(ret)})`)
  expect(!output.includes('nothing to check'), 'the custom config\'s cn.module was found, not treated as unconfigured')

  const { ret: missing, threw: threwMissing } = await capture(() => runCheckCn({ root: d, configPath: 'does-not-exist.json' }))
  expect(threwMissing === null, `an explicit missing --config path does not throw out of runCheckCn (threw: ${threwMissing?.message})`)
  expect(missing?.code === 1 && missing?.status === 'error', `explicit missing config path fails loudly, exit 1 (got ${JSON.stringify(missing)})`)
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log(failures ? `\n✗ check:cn load-failure fixture — ${failures} failure(s).` : '\n✓ check:cn load-failure fixture — the cn step never crashes the process; each failure mode is named.')
process.exit(failures ? 1 : 0)
