#!/usr/bin/env node
/**
 * Issue #753 — a project on TypeScript 7 (npm's `latest`: a version export, no compiler API) gets
 * its JS/TS files read, because dna brings its own TypeScript 5.
 *
 * dna is laid out as npm installs it: the shipped files in `node_modules/@calibrate-ds/dna`, its
 * dependencies linked into the project's `node_modules`, and a real TypeScript 5 nested in dna's
 * own `node_modules` ONLY when dna's package.json lists `typescript` under `dependencies` (npm
 * never installs an optional peer). Nothing is downloaded: the project's TypeScript 7 is a stub
 * with its real root export, which also writes a marker when it is imported.
 *
 *   [package]  package.json and package-lock.json: a dependency, no peer, no devDependency
 *   [ts7]      start, check --audit, --base, the hook run, doctor: every file read, one ℹ line
 *   [no-exec]  --no-exec-config still never imports the project's copy (#611)
 *   [ts5]      a project whose own TypeScript 5 is used: no line about it
 *   [broken]   no usable copy, with and without --no-exec-config: named skips, exit codes as before,
 *              the fix is about dna's install
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const DNA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      ${String(detail()).slice(0, 1500)}` : ''}`) } else console.log(`  ✓ ${msg}`) }
const link = (target, at) => fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir')
const write = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))

console.log('\nown-typescript (issue #753) — dna reads JS/TS with its own TypeScript 5 when the project\'s is 7')

const tsDir = path.dirname(createRequire(import.meta.url).resolve('typescript/package.json'))
const tsVersion = readJson(path.join(tsDir, 'package.json')).version
const pkg = readJson(path.join(DNA, 'package.json'))

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-own-ts-')))
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))

/** The project of the issue, with dna installed in it. `ts`: the project's own copy; `own`: dna's. */
function project(name, { ts = 'v7', own = !!pkg.dependencies?.typescript } = {}) {
  const root = path.join(tmp, name)
  const nm = path.join(root, 'node_modules')
  const at = path.join(nm, '@calibrate-ds', 'dna')
  fs.mkdirSync(at, { recursive: true })
  for (const entry of ['bin', 'core', 'data', 'render', 'figma', 'mcp', 'index.mjs', 'package.json']) fs.cpSync(path.join(DNA, entry), path.join(at, entry), { recursive: true })
  for (const dep of fs.readdirSync(path.join(DNA, 'node_modules'))) {
    if (dep === 'typescript' || dep === '@calibrate-ds' || dep.startsWith('.')) continue
    link(path.join(DNA, 'node_modules', dep), path.join(nm, dep))
  }
  if (own) { fs.mkdirSync(path.join(at, 'node_modules')); link(tsDir, path.join(at, 'node_modules', 'typescript')) }
  if (ts === 'v5') link(tsDir, path.join(nm, 'typescript'))
  if (ts === 'v7') {
    write(root, 'node_modules/typescript/package.json', '{ "name": "typescript", "version": "7.1.2", "exports": { ".": "./lib/version.cjs", "./package.json": "./package.json" } }\n')
    write(root, 'node_modules/typescript/lib/version.cjs', `require('node:fs').appendFileSync(${JSON.stringify(path.join(tmp, `${name}.imported`))}, 'x')\nmodule.exports = { version: "7.1.2", versionMajorMinor: "7.1" }\n`)
  }
  write(root, 'package.json', '{ "name": "ts7-app", "private": true }\n')
  write(root, '.gitignore', 'node_modules\n')
  write(root, 'src/styles/tokens.css', ':root { --brand: #0055aa; --surface: #ffffff; }\nbody { color: var(--brand); background: var(--surface); }\n') // generic-ok: the scratch project of the issue's reproduction
  write(root, 'src/components/Button.tsx', 'export function Button() {\n  return <button className="rounded-[7px] bg-[#ff00aa] p-[13px] text-[#123456]">Save</button>\n}\n') // generic-ok: the scratch project of the issue's reproduction
  write(root, 'src/components/Card.tsx', "export function Card() {\n  return <div style={{ color: '#fe01ab', padding: 13 }}>Card</div>\n}\n") // generic-ok: the scratch project of the issue's reproduction
  git(root, 'init', '-q')
  commit(root)
  const dna = (args, env = {}) => {
    const r = spawnSync(process.execPath, [path.join(at, 'bin', 'dna.mjs'), ...args], { cwd: root, encoding: 'utf8', timeout: 120000, env: { ...process.env, ...env } })
    return { code: r.status, stdout: r.stdout ?? '', out: (r.stdout ?? '') + (r.stderr ?? '') }
  }
  const imported = () => fs.existsSync(path.join(tmp, `${name}.imported`))
  return { root, dna, imported, doctor: (...args) => JSON.parse(dna(['doctor', '--json', ...args]).stdout).checks.find((c) => c.id === 'typescript') }
}
function git(root, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
}
function commit(root) { git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'c') }
const count = (text, part) => text.split(part).length - 1
const OLD_ADVICE = /requires \^5|typescript@5/

// ── [package] ────────────────────────────────────────────────────────────────────────
{
  const lock = readJson(path.join(DNA, 'package-lock.json'))
  for (const [name, p] of [['package.json', pkg], ['package-lock.json', lock.packages['']]]) {
    expect(/^\^5\./.test(p.dependencies?.typescript ?? ''), `[package] ${name}: typescript 5 is under "dependencies"`, () => JSON.stringify(p.dependencies))
    expect(!p.peerDependencies?.typescript && !p.peerDependenciesMeta?.typescript && !p.devDependencies?.typescript, `[package] ${name}: ...and is no peer and no devDependency`)
  }
  expect(lock.packages['node_modules/typescript']?.dev === undefined, '[package] package-lock.json: the locked typescript is not marked dev')
}

// ── [ts7] ────────────────────────────────────────────────────────────────────────────
const NOTE = `JS/TS is read with dna's own typescript ${tsVersion}: project typescript 7.1.2 has no compiler API dna can use`
const once = (r) => count(r.out, NOTE) === 1 && r.out.includes(`  ℹ ${NOTE}\n`) && !OLD_ADVICE.test(r.out)
{
  const { root, dna, doctor } = project('ts7')
  const start = dna(['start', '--yes'])
  expect(start.code === 0 && !/resolver-unavailable|not read|skipped/.test(start.out) && /#ff00aa/.test(fs.readFileSync(path.join(root, '.dna', 'identity.yaml'), 'utf8')), '[ts7] dna start skips no file, and a value used in a .tsx is in the identity', () => start.out)
  expect(once(start), '[ts7] ...one ℹ line names the copy used and why', () => start.out)
  commit(root)

  const audit = dna(['check', '--audit'])
  expect(/examined 3 · skipped 0/.test(audit.out), '[ts7] dna check --audit examines the three files', () => audit.out)
  for (const v of ['rounded-[7px]', 'bg-[#ff00aa]', 'p-[13px]', 'text-[#123456]', 'color: #fe01ab', 'padding: 13']) expect(audit.out.includes(`  ${v} →`), `[ts7] ...and reports ${v}`, () => audit.out)
  expect(once(audit), '[ts7] ...one ℹ line', () => audit.out)

  const doc = doctor()
  expect(doc?.status === 'ok' && doc.fix === null && doc.typescript.origin === 'dna install' && doc.detail.startsWith(`typescript ${tsVersion} (dna install)`) && doc.detail.includes(NOTE), '[ts7] dna doctor: ✓, dna\'s copy named, no fix', () => JSON.stringify(doc))

  write(root, 'src/components/Badge.tsx', 'export function Badge() {\n  return <span className="bg-[#00ff00] p-[11px]">New</span>\n}\n') // generic-ok: the scratch project of the issue's reproduction
  commit(root)
  const diff = dna(['check', '--base=HEAD~1'])
  expect(diff.out.includes('bg-[#00ff00]') && diff.out.includes('p-[11px]') && !/not checked/.test(diff.out) && once(diff), '[ts7] dna check --base reports the values the commit adds, one ℹ line', () => diff.out)

  write(root, 'src/components/Tag.tsx', 'export const Tag = () => <i className="text-[#abcdef]">t</i>\n') // generic-ok: the scratch project of the issue's reproduction
  git(root, 'add', '-A')
  const hook = dna(['check', '--only=lint,cn'], { DNA_HOOK: '1', DNA_HOOK_SIMILAR: '1' }) // the installed hook's own run: lint, then similar
  expect(hook.out.includes('text-[#abcdef]') && /similar/.test(hook.out) && once(hook), '[ts7] the hook run reports the staged value, one ℹ line over its steps', () => hook.out)
}

// ── [no-exec] ────────────────────────────────────────────────────────────────────────
{
  const { dna, imported, doctor } = project('no-exec')
  const start = dna(['start', '--yes', '--no-exec-config'])
  const check = dna(['check', '--audit', '--no-exec-config'])
  const doc = doctor('--no-exec-config')
  expect(!imported(), '[no-exec] the project\'s typescript is never imported (start, check, doctor)')
  expect(!/resolver-unavailable/.test(start.out) && /examined 3 · skipped 0/.test(check.out), '[no-exec] ...and JS/TS is read with dna\'s own', () => check.out)
  // dna is installed inside the project here, which the flag cannot protect against: still a warning
  expect(/ {2}⚠ the project's typescript \(node_modules\/typescript\/lib\/version\.cjs\) was not imported/.test(check.out) && doc?.status === 'warn', '[no-exec] ...the local-install caveat stays a warning (#611)', () => check.out + JSON.stringify(doc))
  dna(['check', '--audit'])
  expect(imported(), '[no-exec] control: without the flag the project\'s copy is looked at first')
}

// ── [ts5] ────────────────────────────────────────────────────────────────────────────
{
  const { dna, doctor } = project('ts5', { ts: 'v5' })
  const start = dna(['start', '--yes'])
  const check = dna(['check', '--audit'])
  expect(!/typescript/i.test(start.out + check.out) && /examined 3 · skipped 0/.test(check.out), '[ts5] the project\'s own TypeScript 5 is used and no line mentions it', () => start.out + check.out)
  const doc = doctor()
  expect(doc?.status === 'ok' && doc.typescript.origin === 'project' && !doc.typescript.note, '[ts5] dna doctor: the project\'s copy', () => JSON.stringify(doc))
}

// ── [broken] ─────────────────────────────────────────────────────────────────────────
{
  const { root, dna, doctor } = project('broken', { own: false })
  const start = dna(['start', '--yes'])
  expect(start.code === 0 && ['Button', 'Card'].every((f) => start.out.includes(`  ⚠ resolver-unavailable: src/components/${f}.tsx\n`)), '[broken] dna start names each file it did not read, exit 0', () => start.out)
  commit(root)
  const check = dna(['check', '--audit'])
  expect(check.code === 0 && /examined 1 · skipped 2 \(2 resolver-unavailable\)/.test(check.out), '[broken] dna check --audit: two named skips, exit 0', () => check.out)
  const doc = doctor()
  const text = dna(['doctor']).out
  expect(doc?.status === 'missing' && /install dna again/.test(doc.fix) && /install dna again/.test(text), '[broken] dna doctor: missing, and the fix is to install dna again', () => JSON.stringify(doc))
  expect(!OLD_ADVICE.test(start.out + check.out + JSON.stringify(doc) + text), '[broken] nothing says the project needs typescript 5', () => start.out + check.out + text)
}
// --no-exec-config: dna's own copy only, and it is missing. `v7`: dna's files then resolve the project's stub
for (const ts of ['v7', 'none']) {
  const { dna, doctor } = project(`broken-no-exec-${ts}`, { ts, own: false })
  dna(['start', '--yes', '--no-exec-config'])
  const check = dna(['check', '--audit', '--no-exec-config'])
  expect(check.code === 0 && /examined 1 · skipped 2 \(2 resolver-unavailable\)/.test(check.out) && / {2}⚠ JS\/TS resolver unavailable: dna's own .* — install dna again: it brings its own typescript 5, or run without --no-exec-config/.test(check.out), `[broken, --no-exec-config, project ${ts}] dna check: two named skips, exit 0, and the advice is to install dna again`, () => check.out)
  const doc = doctor('--no-exec-config')
  expect(doc?.status === 'missing' && /install dna again .*; or run without --no-exec-config/.test(doc.fix), `[broken, --no-exec-config, project ${ts}] dna doctor: missing, the same fix`, () => JSON.stringify(doc))
  expect(!/typescript@5|install typescript/.test(check.out + JSON.stringify(doc)), `[broken, --no-exec-config, project ${ts}] nothing says to install typescript`, () => check.out + JSON.stringify(doc))
}

console.log(failures ? `\n✗ own-typescript-753: ${failures} failure(s)` : '\n✓ own-typescript-753: all checks passed')
process.exit(failures ? 1 : 0)
