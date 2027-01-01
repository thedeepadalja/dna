#!/usr/bin/env node
/**
 * Issue #454 — `check:lint`: the package's own source and tests are linted with the minimal
 * rule set in eslint.config.mjs, and the step is proven able to fail.
 *
 *   1. the real tree (everything the config covers) has no finding;
 *   2. each rule of the set, run on a deliberately broken file in test/fixtures/lint, reports
 *      exactly that rule (so an undefined variable, for one, fails the step);
 *   3. the `^_` escape for unused arguments and caught errors holds (clean.mjs reports nothing).
 *
 * ESLint is run through its CLI as a child process of the running Node, so the check uses
 * whatever Node `npm test` runs under.
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const ESLINT = path.join(PKG, 'node_modules', 'eslint', 'bin', 'eslint.js')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nlint (issue #454) — the minimal rule set passes on the tree and fails on a planted mistake')

/** Runs eslint with the package config; returns { status, results, stderr }. */
function lint(args) {
  const r = spawnSync(process.execPath, [ESLINT, '--format', 'json', ...args], { cwd: PKG, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  let results = null
  try { results = JSON.parse(r.stdout) } catch { /* reported by the caller */ }
  return { status: r.status, results, stderr: r.stderr, stdout: r.stdout }
}
const describeFindings = (results) => (results ?? []).flatMap((f) => f.messages.map((m) => `${path.relative(PKG, f.filePath)}:${m.line} ${m.ruleId ?? 'parse'}: ${m.message}`)).join('\n      ')

const tree = lint(['.'])
expect(tree.results != null, 'eslint ran on the tree and printed its report', () => `exit ${tree.status}; ${tree.stderr || tree.stdout.slice(0, 300)}`)
const treeFiles = tree.results?.length ?? 0
expect(treeFiles > 100, `the tree run covered the package's files (${treeFiles} files, not an empty glob)`)
expect(tree.status === 0 && !tree.results?.some((f) => f.messages.length), 'the tree has no finding', () => describeFindings(tree.results))

const RULES = [
  ['no-undef', 'no-undef.mjs'],
  ['no-unused-vars', 'no-unused-vars.mjs'],
  ['no-unreachable', 'no-unreachable.mjs'],
  ['no-dupe-keys', 'no-dupe-keys.mjs'],
  ['no-dupe-args', 'no-dupe-args.cjs'],
  ['no-func-assign', 'no-func-assign.mjs'],
  ['no-import-assign', 'no-import-assign.mjs'],
  ['no-self-assign', 'no-self-assign.mjs'],
  ['no-unsafe-finally', 'no-unsafe-finally.mjs'],
  ['valid-typeof', 'valid-typeof.mjs'],
]
for (const [rule, file] of RULES) {
  // --no-ignore: the config ignores test/fixtures/lint so the tree run above stays green.
  const r = lint(['--no-ignore', `test/fixtures/lint/${file}`])
  const ids = [...new Set((r.results ?? []).flatMap((f) => f.messages.map((m) => m.ruleId)))]
  expect(r.status === 1 && ids.length === 1 && ids[0] === rule, `${rule}: a planted mistake fails the step, with that rule only`, () => `exit ${r.status}, rules ${JSON.stringify(ids)} ${r.stderr.slice(0, 200)}`)
}

const clean = lint(['--no-ignore', 'test/fixtures/lint/clean.mjs'])
expect(clean.status === 0 && !clean.results?.[0]?.messages.length, 'unused arguments and caught errors named with a leading underscore are allowed', () => describeFindings(clean.results))

if (failures) { console.log(`\n✗ lint: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ lint: all checks passed')
process.exit(0)
