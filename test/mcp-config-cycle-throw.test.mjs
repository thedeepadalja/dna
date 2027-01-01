#!/usr/bin/env node
/**
 * Issue #280, item 3 — an exception thrown by `mcp-config-cycle.test.mjs` ITSELF, inside its
 * section H (where the last-resort guard is installed process-wide), fails that script.
 *
 * The guard exists to survive uncaught errors, so while it was installed a throw from the
 * test's own code was reported to the guard's fake stream and swallowed; the script ran on
 * to its end and exited 0 — without the summary line it prints when it has finished.
 *
 * Here the script's header and its section H are cut out into a scratch file, a `throw` is
 * put right after the guard is installed, and the result is run: it must exit non-zero and
 * say the test itself threw. The same cut WITHOUT the throw is the control: exit 0, summary.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.join(HERE, '..')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nmcp-config-cycle-throw (issue #280) — the test itself throwing inside the installed guard fails the script')

const source = fs.readFileSync(path.join(HERE, 'mcp-config-cycle.test.mjs'), 'utf8')
const fromHeader = source.indexOf("import fs from 'node:fs'")
const fromA = source.indexOf('const JS_CONFIG') // the header ends where the fixtures begin
const fromH = source.indexOf('// ── H. the guard itself')
const installLine = 'uninstall = installLastResortGuard({ report: (line) => lines.push(line), exit: (code) => exits.push(code), streams: [out, err] })'
expect(fromHeader >= 0 && fromA > fromHeader && fromH > fromA && source.includes(installLine), 'fixture: mcp-config-cycle.test.mjs still has the header, section H and the install line this cut relies on')

const header = source.slice(fromHeader, fromA)
  .replace("from './fixtures/mcp-stdio-session.mjs'", `from ${JSON.stringify('file://' + path.join(HERE, 'fixtures', 'mcp-stdio-session.mjs'))}`)
  .replace("from '../mcp/server.mjs'", `from ${JSON.stringify('file://' + path.join(PKG, 'mcp', 'server.mjs'))}`)
  .replace("const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')", `const PKG = ${JSON.stringify(PKG)}`)
const sectionH = source.slice(fromH)
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-cycle-throw-'))
const runCut = (name, body) => {
  const file = path.join(scratch, `${name}.mjs`)
  fs.writeFileSync(file, header + body)
  return spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 60000 })
}

const control = runCut('control', sectionH)
expect(control.status === 0 && /✓ mcp-config-cycle: all checks passed/.test(control.stdout), 'control: the cut-out header + section H, unchanged, exits 0 and prints its summary', () => `exit ${control.status}\n${control.stdout.slice(-300)}${control.stderr.slice(0, 500)}`)

const broken = runCut('throws', sectionH.replace(installLine, `${installLine}\n  throw new Error('INJECTED: the test itself broke inside section H')`))
expect(broken.status !== 0, 'a throw from the test itself inside section H: the script exits non-zero', () => `exit ${broken.status}\n${broken.stdout.slice(-300)}`)
expect(/the test itself threw/.test(broken.stdout) && /INJECTED: the test itself broke/.test(broken.stdout), '...and says so, with the error', () => broken.stdout.slice(-300))
expect(!/✓ mcp-config-cycle: all checks passed/.test(broken.stdout), '...and does not print the pass summary')

fs.rmSync(scratch, { recursive: true, force: true })
if (failures) { console.log(`\n✗ mcp-config-cycle-throw: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ mcp-config-cycle-throw: all checks passed')
