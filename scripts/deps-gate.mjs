#!/usr/bin/env node
/**
 * `prepublishOnly` gate (issue #280, item 7) — the installed `node_modules` must be the one
 * `package-lock.json` describes, or `npm publish` stops here and says `npm ci`.
 *
 * Without it, a stale install fails somewhere far from the cause: at the 0.2.20 publish the
 * install predated `es-module-lexer`, and `npm test` — the next step of `prepublishOnly` —
 * failed inside a check script with an import error that did not mention the install.
 *
 * What is compared, for every entry of "dependencies" and "devDependencies" in package.json
 * (peer dependencies are the consumer's, optional ones may be absent by design):
 *   - the lockfile has the package, and its root entry asks for the same range as package.json
 *     (otherwise the lockfile is what is stale: `npm install`, not `npm ci`);
 *   - `node_modules/<name>/package.json` exists, and its version is the lockfile's.
 * No dependency of its own, and no range arithmetic: the lockfile already pins what the ranges
 * resolve to, which is what `npm ci` installs.
 *
 *   node scripts/deps-gate.mjs            # exits 1, naming each package, when they differ
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }

/** The ways the install in `dir` differs from `dir`'s package.json and package-lock.json. */
export function installProblems(dir) {
  const pkg = readJson(path.join(dir, 'package.json'))
  if (!pkg) return { install: [], lock: [`${path.join(dir, 'package.json')} cannot be read`] }
  const lock = readJson(path.join(dir, 'package-lock.json'))
  const wanted = { ...pkg.dependencies, ...pkg.devDependencies }
  const install = [], lockProblems = []
  if (!lock || !lock.packages) return { install, lock: ['package-lock.json is missing or has no "packages" table'] }
  const root = lock.packages[''] || {}
  const rootWanted = { ...root.dependencies, ...root.devDependencies }
  for (const [name, range] of Object.entries(wanted)) {
    const locked = lock.packages[`node_modules/${name}`]
    if (rootWanted[name] !== range) { lockProblems.push(`${name}: package.json asks for ${range}, package-lock.json for ${rootWanted[name] ?? 'nothing'}`); continue }
    if (!locked?.version) { lockProblems.push(`${name}: not in package-lock.json`); continue }
    const installed = readJson(path.join(dir, 'node_modules', name, 'package.json'))
    if (!installed) install.push(`${name}: not installed (package-lock.json has ${locked.version})`)
    else if (installed.version !== locked.version) install.push(`${name}: installed ${installed.version}, package-lock.json has ${locked.version}`)
  }
  return { install, lock: lockProblems }
}

const realpath = (f) => { try { return fs.realpathSync(f) } catch { return path.resolve(f) } }
if (process.argv[1] && realpath(process.argv[1]) === realpath(fileURLToPath(import.meta.url))) {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
  const { install, lock } = installProblems(dir)
  if (lock.length) {
    console.error(`\nSTOP: package-lock.json does not match package.json:\n${lock.map((l) => `  - ${l}`).join('\n')}\nRun \`npm install\`, commit the lockfile, then \`npm ci\`.\n`)
    process.exit(1)
  }
  if (install.length) {
    console.error(`\nSTOP: the installed node_modules does not match package-lock.json — a stale install fails \`npm test\` with an error that does not say so:\n${install.map((l) => `  - ${l}`).join('\n')}\nRun \`npm ci\`, then publish again.\n`)
    process.exit(1)
  }
}
