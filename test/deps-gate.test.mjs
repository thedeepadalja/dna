#!/usr/bin/env node
/**
 * Issue #280, item 7 — `prepublishOnly` says "run npm ci" when the installed dependencies
 * are not the ones package.json and package-lock.json ask for, instead of letting `npm test`
 * fail with an import error that does not mention the install (the 0.2.20 publish: the
 * install predated `es-module-lexer`).
 *
 * `scripts/deps-gate.mjs` is run as `prepublishOnly` runs it, against scratch packages.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { installProblems } from '../scripts/deps-gate.mjs'

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const GATE = path.join(PKG, 'scripts', 'deps-gate.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ndeps-gate (issue #280) — a stale node_modules is named before npm test can fail on it')

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-depsgate-'))
let n = 0
/** A package asking for a@^1 and b@^2 (dev), with a lockfile for them and an install. */
function project({ install = { a: '1.2.0', b: '2.0.1' }, lockVersions = { a: '1.2.0', b: '2.0.1' }, lockAsks = { a: '^1.0.0' }, lockDevAsks = { b: '^2.0.0' } } = {}) {
  const dir = path.join(scratch, `p${n++}`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', dependencies: { a: '^1.0.0' }, devDependencies: { b: '^2.0.0' }, peerDependencies: { c: '>=1' } }))
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: {
    '': { dependencies: lockAsks, devDependencies: lockDevAsks },
    ...Object.fromEntries(Object.entries(lockVersions).map(([k, v]) => [`node_modules/${k}`, { version: v }])),
  } }))
  for (const [name, version] of Object.entries(install)) {
    fs.mkdirSync(path.join(dir, 'node_modules', name), { recursive: true })
    fs.writeFileSync(path.join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, version }))
  }
  return dir
}
const gate = (dir) => {
  // the gate always reads the package it sits in: run a copy of it inside the scratch package
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true })
  fs.copyFileSync(GATE, path.join(dir, 'scripts', 'deps-gate.mjs'))
  return spawnSync(process.execPath, [path.join(dir, 'scripts', 'deps-gate.mjs')], { encoding: 'utf8' })
}

{
  const ok = gate(project())
  expect(ok.status === 0 && ok.stderr === '', '[match] an install that matches the lockfile: exit 0, nothing printed', () => `${ok.status} ${ok.stderr}`)
}
{
  const r = gate(project({ install: { b: '2.0.1' } }))
  expect(r.status === 1 && /npm ci/.test(r.stderr) && /a: not installed \(package-lock\.json has 1\.2\.0\)/.test(r.stderr), '[missing] a dependency that is not installed: exit 1, the package named, and "npm ci"', () => `${r.status} ${r.stderr}`)
  expect(!/\bb:/.test(r.stderr), '[missing] ...and only the missing one is named')
}
{
  const r = gate(project({ install: { a: '1.1.0', b: '2.0.1' } }))
  expect(r.status === 1 && /npm ci/.test(r.stderr) && /a: installed 1\.1\.0, package-lock\.json has 1\.2\.0/.test(r.stderr), '[old] a dependency installed at another version than the lockfile: named with both versions', () => `${r.status} ${r.stderr}`)
}
{
  const r = gate(project({ install: { a: '1.2.0' } }))
  expect(r.status === 1 && /b: not installed/.test(r.stderr), '[dev] a devDependency is checked too (the tests need it)', () => r.stderr)
}
{
  const r = gate(project({ lockAsks: { a: '^0.9.0' } }))
  expect(r.status === 1 && /package-lock\.json does not match package\.json/.test(r.stderr) && /a: package\.json asks for \^1\.0\.0, package-lock\.json for \^0\.9\.0/.test(r.stderr) && /npm install/.test(r.stderr), '[lock] a lockfile that asks for another range than package.json: the lockfile is named as stale (npm install, not npm ci)', () => r.stderr)
}
{
  const dir = project()
  fs.rmSync(path.join(dir, 'package-lock.json'))
  const r = gate(dir)
  expect(r.status === 1 && /package-lock\.json is missing/.test(r.stderr), '[no lock] no lockfile: a named stop, not a crash', () => `${r.status} ${r.stderr}`)
}
{
  const p = installProblems(project({ install: {} }))
  expect(p.install.length === 2 && p.lock.length === 0, '[api] installProblems returns every problem, install and lock apart', () => JSON.stringify(p))
}
{
  // (not asserted: that this checkout's own install matches its lockfile. The root pnpm chain
  // installs this package from pnpm's lockfile, whose versions need not be npm's.)
  const pkg = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8'))
  expect(/^(node scripts\/pack-manifest\.mjs check && )?node scripts\/license-gate\.mjs && node scripts\/deps-gate\.mjs && npm test$/.test(pkg.scripts.prepublishOnly), '[wired] prepublishOnly runs the licence gate, then the dependency gate, then npm test')
}

fs.rmSync(scratch, { recursive: true, force: true })
if (failures) { console.log(`\n✗ deps-gate: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ deps-gate: all checks passed')
