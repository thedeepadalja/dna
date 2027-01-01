#!/usr/bin/env node
/**
 * Issue #638 — under the learned engine, when the project is on Tailwind 3 (read statically from
 * package.json and the lockfile) and its Tailwind config did not load (a load error, or
 * --no-exec-config), Tailwind 3's default spacing scale is declared, origin `default`, and the
 * start/check line says so. Everything else is a no-op. Font sizes and colours are NOT assumed (the
 * corpus replay showed declaring text sizes turns frequent 10/11/13px arbitrary sizes into
 * near-miss errors of `text-xs`/`text-sm`: see ADR-0006, #638).
 *
 *   [load-error]  `module.exports` in an ES-module package: the config fails; `px-3.5` (14px) is
 *                 declared, no finding, the text sizes are judged as before, and the check line
 *                 says defaults were assumed
 *   [no-exec]     --no-exec-config (setExecConfig(false)): same
 *   [no-dep]      no tailwindcss dependency (and no package.json): no-op, the 14px step is judged
 *                 as before, no line
 *   [tw4]         tailwindcss ^4: no-op, silent
 *   [version]     the range and the lockfile: ^3 / ~3.3 / 3.x / >=3 <4 / a hyphen range are 3;
 *                 `*`, `latest`, `>=3`, `workspace:*` decide by the lockfile (npm, pnpm, yarn) or
 *                 stay a no-op, naming why; a 3.x range against a lockfile that resolves 4.x is a no-op
 *   [monorepo]    the checked subdirectory's own package.json decides; one without the dependency is
 *                 "no dependency" even when the repository root declares Tailwind 3; no package.json
 *                 in the subdirectory: the nearest ancestor, up to the repository root
 *   [loaded]      a config that loads is read as before (no line, no assumption)
 *   [old]         the old engine's output is byte-identical with or without package.json
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runLint, DEFAULT_CONFIG } from '../core/index.mjs'
import { OLD_ENGINE_RULES } from '../core/lint.mjs'
import { setExecConfig } from '../core/exec-config.mjs'
import { readTailwind3, classifyRange } from '../core/tailwind-version.mjs'

let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nTailwind 3 defaults when the config did not load (issue #638)')

const tmps = []
const TW = ['tailwind', 'config', 'js'].join('.')
const IDENTITY = `palette:
  primary: { value: "#0F172A", from: code }
scales:
  type:
    body: { value: "12", from: code }
  spacing: 4
families:
  allowed: []
`
// the 14px step (px-3.5, pt-3.5) a failed config hides; text-sm / text-xs must NOT change
const SCREEN = `export function Screen() {
  return <div className="px-3.5 pt-3.5 text-sm text-xs">Screen</div>
}
`
const BAD_CONFIG = 'module.exports = { content: [], theme: { extend: {} } }\n' // fails in an ES-module package
const GOOD_CONFIG = 'export default { content: [], theme: { extend: {} } }\n'
const pkg = (extra = {}, type = 'module') => JSON.stringify({ name: 'fixture', type, ...extra })
function project({ engine = 'old', files = {}, sub = '' }) { // #694: no engine given = the old engine, pinned (learned is the default)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-638-'))
  tmps.push(root)
  const at = (f) => path.join(sub, f)
  const all = {
    [at('.dna/identity.yaml')]: IDENTITY,
    [at('app/Screen.tsx')]: SCREEN,
    [at('ds-lint.config.json')]: JSON.stringify({
      ...(engine ? { engine } : {}),
      includePaths: ['app'],
      tokenSources: [TW],
      // #721 — the old engine's value rules are turned on for the old engine only: on the learned
      // engine a config that turns them on closes their axes (test/closed-systems.test.mjs), and these
      // cases are about the open default
      rules: engine === 'old'
        ? { ...DEFAULT_CONFIG.rules, 'off-grid-spacing': { severity: 'error', exceptions: [] }, 'unknown-utility': { severity: 'off' }, 'contradicting-utilities': { severity: 'off' } }
        : { ...Object.fromEntries(Object.entries(DEFAULT_CONFIG.rules).filter(([r]) => !Object.hasOwn(OLD_ENGINE_RULES, r))), 'off-grid-spacing': { exceptions: [] }, 'unknown-utility': { severity: 'off' }, 'contradicting-utilities': { severity: 'off' } },
    }),
    ...Object.fromEntries(Object.entries(files).map(([f, c]) => [f.startsWith('/') ? f.slice(1) : at(f), c])),
  }
  for (const [f, c] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  return { top: root, root: path.join(root, sub) }
}
async function lint(root, { exec = true } = {}) {
  const log = console.log, err = console.error, write = process.stderr.write
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  console.error = (...a) => { out += a.join(' ') + '\n' }
  process.stderr.write = (c) => { out += String(c); return true }
  setExecConfig(exec)
  try {
    const r = await runLint({ root, audit: true })
    return { out, findings: [...r.errors, ...r.warnings].filter((f) => f.rule !== 'ghost-tokens').map((f) => `${f.rule} ${f.value}`) }
  } finally { setExecConfig(true); console.log = log; console.error = err; process.stderr.write = write }
}
const near = (f) => f.filter((x) => /px-3\.5|pt-3\.5/.test(x))
const text = (f) => f.filter((x) => /text-sm|text-xs/.test(x))
const ASSUMED = /Tailwind 3 defaults assumed/

// ── the version reader ──────────────────────────────────────────────────────────────────────
for (const r of ['^3.4.1', '~3.3', '3.x', '3', '3.4.17', 'v3.0.0', '>=3.0.0 <4', '>=3.1 <3.5', '3.0.0 - 3.4.1', '^3.0.0 || ^3.2.0']) expect(classifyRange(r) === 'v3', `[range] ${r} is 3.x`)
for (const r of ['^4.0.0', '4.1.3', '^2.2.19']) expect(classifyRange(r) === 'other', `[range] ${r} is another major`)
for (const r of ['*', 'latest', '>=3', '>=3.0.0 <5', '^3 || ^4', 'workspace:*', 'catalog:', 'npm:tailwindcss@^3', '', '^3.4.1 <3.4.5 foo']) expect(classifyRange(r) === 'unknown', `[range] "${r}" does not pin 3.x`)

// ── load error ──────────────────────────────────────────────────────────────────────────────
{
  const files = { [TW]: BAD_CONFIG, 'package.json': pkg({ devDependencies: { tailwindcss: '^3.4.1' } }) }
  const learned = await lint(project({ engine: 'learned', files }).root)
  expect(near(learned.findings).length === 0, '[load-error] learned: px-3.5 and pt-3.5 are declared defaults, no finding', learned.findings.join('\n'))
  expect(/config-load-error/.test(learned.out) && ASSUMED.test(learned.out), '[load-error] the check line names the load error AND that Tailwind 3 defaults were assumed', learned.out)
  expect(/not known/.test(learned.out) && /theme\.spacing/.test(learned.out), '[load-error] ...and that a theme override is not known', learned.out)
  const nodep = await lint(project({ engine: 'learned', files: { [TW]: BAD_CONFIG, 'package.json': pkg() } }).root)
  expect(near(nodep.findings).length > 0, '[load-error] without the dependency the same classes are still judged (the bug this fixes)', nodep.findings.join('\n'))
  expect(JSON.stringify(text(learned.findings)) === JSON.stringify(text(nodep.findings)), '[load-error] text sizes are judged exactly as without the assumption (font sizes are not assumed)', text(learned.findings).join('\n') + '\n---\n' + text(nodep.findings).join('\n'))
  expect(!ASSUMED.test(nodep.out), '[no-dep] no line without a tailwindcss dependency', nodep.out)
}

// ── --no-exec-config ────────────────────────────────────────────────────────────────────────
{
  const files = { [TW]: GOOD_CONFIG, 'package.json': pkg({ devDependencies: { tailwindcss: '~3.3.0' } }) }
  const proj = project({ engine: 'learned', files })
  const on = await lint(proj.root)
  expect(near(on.findings).length === 0 && !ASSUMED.test(on.out), '[loaded] a config that loads is read as before: no assumption, no line', on.out + on.findings.join('\n'))
  const off = await lint(proj.root, { exec: false })
  expect(near(off.findings).length === 0, '[no-exec] --no-exec-config: the defaults are declared, no finding', off.findings.join('\n'))
  expect(/exec disabled/.test(off.out) && ASSUMED.test(off.out), '[no-exec] the line names the disabled execution and the assumed defaults', off.out)
  const none = await lint(project({ engine: 'learned', files: { [TW]: GOOD_CONFIG, 'package.json': pkg() } }).root, { exec: false })
  expect(near(none.findings).length > 0 && !ASSUMED.test(none.out), '[no-exec] no tailwindcss dependency: no-op', none.out)
  const noPkg = await lint(project({ engine: 'learned', files: { [TW]: GOOD_CONFIG } }).root, { exec: false })
  expect(near(noPkg.findings).length > 0 && !ASSUMED.test(noPkg.out), '[no-exec] no package.json at all: no-op', noPkg.out)
}

// ── Tailwind 4 ──────────────────────────────────────────────────────────────────────────────
{
  const files = { [TW]: BAD_CONFIG, 'package.json': pkg({ dependencies: { tailwindcss: '^4.0.0' } }) }
  const r = await lint(project({ engine: 'learned', files }).root)
  expect(near(r.findings).length > 0 && !ASSUMED.test(r.out) && !/no Tailwind 3 defaults/.test(r.out), '[tw4] tailwindcss ^4: no-op and silent (Tailwind 4 gets its defaults from @theme)', r.out + r.findings.join('\n'))
  expect(/config-load-error/.test(r.out), '[tw4] the load error is still named', r.out)
}

// ── the lockfile ────────────────────────────────────────────────────────────────────────────
{
  const mk = (dep, lockName, lock, sub = '', extraTop = {}) => {
    const p = project({ engine: 'learned', sub, files: { [path.posix.join(sub, 'package.json')]: pkg({ devDependencies: { tailwindcss: dep } }), [path.posix.join(sub, TW)]: BAD_CONFIG, ...(lockName ? { [`/${lockName}`]: lock } : {}), ...extraTop } })
    return p
  }
  const npm = (v, key = 'node_modules/tailwindcss') => JSON.stringify({ lockfileVersion: 3, packages: { '': {}, [key]: { version: v } } })
  let p = mk('*', 'package-lock.json', npm('3.4.17'))
  let v = readTailwind3(p.root)
  expect(v.assumed && v.version === '3.4.17' && /package-lock\.json/.test(v.via), '[lock] `*` + package-lock 3.4.17 → 3.x (via the lockfile)', JSON.stringify(v))
  p = mk('*', 'package-lock.json', npm('4.1.0'))
  v = readTailwind3(p.root)
  expect(!v.assumed && v.declared && v.why === undefined, '[lock] `*` + package-lock 4.1.0 → no-op, silent (Tailwind 4)', JSON.stringify(v))
  p = mk('latest', null)
  v = readTailwind3(p.root)
  expect(!v.assumed && /no readable lockfile/.test(v.why), '[lock] `latest`, no lockfile → no-op, says why (ambiguous)', JSON.stringify(v))
  p = mk('^3.4.1', 'package-lock.json', npm('4.0.0'))
  v = readTailwind3(p.root)
  expect(!v.assumed && /resolves "4\.0\.0"/.test(v.why), '[lock] ^3.4.1 against a lockfile that resolves 4.0.0 → ambiguous, no-op', JSON.stringify(v))
  p = mk('^3.4.1', 'package-lock.json', npm('3.4.17'))
  v = readTailwind3(p.root)
  expect(v.assumed && /package\.json "\^3\.4\.1", package-lock\.json 3\.4\.17/.test(v.via), '[lock] ^3.4.1 + package-lock 3.4.17 → 3.x, both named', JSON.stringify(v))
  const r = await lint(mk('^3.4.1', 'package-lock.json', npm('4.0.0')).root)
  expect(near(r.findings).length > 0 && /no Tailwind 3 defaults assumed/.test(r.out), '[lock] the ambiguous case is named on the line, nothing assumed', r.out)
  p = mk('workspace:*', 'pnpm-lock.yaml', "lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    devDependencies:\n      tailwindcss:\n        specifier: workspace:*\n        version: 3.4.1(ts-node@10.9.2)\n\npackages:\n  tailwindcss@3.4.1: {}\n")
  v = readTailwind3(p.root)
  expect(v.assumed && v.version === '3.4.1' && /pnpm-lock\.yaml/.test(v.via), '[lock] pnpm importer entry 3.4.1 decides a `workspace:*` range', JSON.stringify(v))
  p = mk('catalog:', 'yarn.lock', '# yarn lockfile v1\n\n"tailwindcss@catalog:":\n  version "3.3.5"\n  resolved "x"\n\nfoo@^1:\n  version "9.9.9"\n')
  v = readTailwind3(p.root)
  expect(v.assumed && v.version === '3.3.5' && /yarn\.lock/.test(v.via), '[lock] yarn.lock entry of the declared specifier decides a `catalog:` range', JSON.stringify(v))
}

// ── monorepo ────────────────────────────────────────────────────────────────────────────────
{
  const rootPkg = pkg({ devDependencies: { tailwindcss: '^3.4.1' } })
  // the checked subdirectory has its own package.json that does not declare tailwindcss
  let p = project({ engine: 'learned', sub: 'apps/web', files: { '/package.json': rootPkg, '/.git/HEAD': 'ref: refs/heads/x\n', 'package.json': pkg(), [TW]: BAD_CONFIG } })
  let v = readTailwind3(p.root)
  expect(!v.assumed && !v.declared, '[monorepo] the subdirectory\'s own package.json decides: no dependency there → no-op even if the root declares 3.x', JSON.stringify(v))
  // ...declaring its own
  p = project({ engine: 'learned', sub: 'apps/web', files: { '/package.json': pkg(), '/.git/HEAD': 'x\n', 'package.json': pkg({ dependencies: { tailwindcss: '^3.4.1' } }), [TW]: BAD_CONFIG } })
  v = readTailwind3(p.root)
  expect(v.assumed, '[monorepo] the subdirectory declares it itself → 3.x', JSON.stringify(v))
  const r = await lint(p.root)
  expect(near(r.findings).length === 0 && ASSUMED.test(r.out), '[monorepo] ...and the check run on the subdirectory declares the defaults', r.out + r.findings.join('\n'))
  // no package.json in the subdirectory: the nearest ancestor, up to the repository root
  p = project({ engine: 'learned', sub: 'apps/web', files: { '/package.json': rootPkg, '/.git/HEAD': 'x\n', [TW]: BAD_CONFIG } })
  v = readTailwind3(p.root)
  expect(v.assumed, '[monorepo] no package.json in the subdirectory: the root\'s declaration is the nearest one', JSON.stringify(v))
  // the repository root bounds the walk: a package.json above it is not read
  p = project({ engine: 'learned', sub: 'repo/apps/web', files: { '/package.json': rootPkg, '/repo/.git/HEAD': 'x\n', [TW]: BAD_CONFIG } })
  v = readTailwind3(p.root)
  expect(!v.assumed && !v.declared, '[monorepo] a package.json above the repository root is never read', JSON.stringify(v))
  // the monorepo's lockfile at the root resolves the subdirectory's own dependency
  p = project({ engine: 'learned', sub: 'apps/web', files: { '/package.json': pkg(), '/.git/HEAD': 'x\n', 'package.json': pkg({ dependencies: { tailwindcss: 'latest' } }), '/package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { 'apps/web/node_modules/tailwindcss': { version: '3.4.3' }, 'node_modules/tailwindcss': { version: '4.0.0' } } }), [TW]: BAD_CONFIG } })
  v = readTailwind3(p.root)
  expect(v.assumed && v.version === '3.4.3', '[monorepo] the root lockfile entry of the subdirectory\'s own copy decides (not the hoisted one)', JSON.stringify(v))
}

// ── S1, S2, C1, C3 ──────────────────────────────────────────────────────────────────────────
{
  const t0 = Date.now()
  expect(classifyRange('^3' + ' '.repeat(65536) + '3') === 'unknown' && Date.now() - t0 < 50, '[S1] a 64k-space range classifies unknown in under 50 ms', `${Date.now() - t0} ms`)
  expect(classifyRange('^3.4.1' + 'x'.repeat(300)) === 'unknown', '[S1] long ranges are unknown')
  expect(classifyRange('^3.4.1' + ' '.repeat(300)) === 'v3', '[S1] trailing blanks are trimmed before the length bound')
  const esc = project({ engine: 'learned', files: { 'package.json': pkg({ devDependencies: { tailwindcss: '*\u001b[31m' } }), [TW]: BAD_CONFIG } })
  const ve = readTailwind3(esc.root)
  expect(!/\u001b/.test(JSON.stringify(ve.why ?? '')) || /\\u001b/.test(JSON.stringify(ve)), '[S1] control characters are escaped in the why', JSON.stringify(ve))
  const ev = readTailwind3(project({ engine: 'learned', files: { 'package.json': pkg({ devDependencies: { tailwindcss: '^3.4.1\u001b[31m' } }), [TW]: BAD_CONFIG } }).root)
  expect(!ev.assumed || !ev.via.includes('\u001b'), '[S1] control characters never reach via', JSON.stringify(ev))

  // S2 — links and special files read as absent
  if (process.platform !== 'win32') {
    const p = project({ engine: 'learned', files: { [TW]: BAD_CONFIG, '/.git/HEAD': 'x\n' } })
    fs.writeFileSync(path.join(p.root, 'package.json'), pkg({ devDependencies: { tailwindcss: '*' } }))
    fs.symlinkSync('/dev/zero', path.join(p.root, 'package-lock.json'))
    const t1 = Date.now()
    const v1 = readTailwind3(p.root)
    expect(!v1.assumed && Date.now() - t1 < 2000, '[S2] a package-lock.json linked to /dev/zero is not read', `${JSON.stringify(v1)} ${Date.now() - t1} ms`)
    const q = project({ engine: 'learned', files: { [TW]: BAD_CONFIG, '/.git/HEAD': 'x\n' } })
    fs.symlinkSync('/dev/zero', path.join(q.root, 'package.json'))
    expect(!readTailwind3(q.root).assumed, '[S2] a package.json linked to /dev/zero is not read')
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-638-out-')); tmps.push(out)
    fs.writeFileSync(path.join(out, 'lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/tailwindcss': { version: '3.4.3' } } }))
    const o = project({ engine: 'learned', files: { 'package.json': pkg({ devDependencies: { tailwindcss: '*' } }), [TW]: BAD_CONFIG, '/.git/HEAD': 'x\n' } })
    fs.symlinkSync(path.join(out, 'lock.json'), path.join(o.root, 'package-lock.json'))
    expect(!readTailwind3(o.root).assumed, '[S2] a lockfile linked to a file outside the repository is not read', JSON.stringify(readTailwind3(o.root)))
    try {
      const f = project({ engine: 'learned', files: { 'package.json': pkg({ devDependencies: { tailwindcss: '*' } }), [TW]: BAD_CONFIG, '/.git/HEAD': 'x\n' } })
      const { execFileSync } = await import('node:child_process')
      execFileSync('mkfifo', [path.join(f.root, 'package-lock.json')])
      const t2 = Date.now()
      expect(!readTailwind3(f.root).assumed && Date.now() - t2 < 2000, '[S2] a FIFO named package-lock.json is not read (no hang)')
    } catch { console.log('  - FIFO case skipped (no mkfifo)') }
  }

  // C1 — pnpm lockfile v5.4: `specifiers:` lists tailwindcss first
  const v5single = "lockfileVersion: 5.4\n\nspecifiers:\n  tailwindcss: ^3.4.0\n\ndependencies:\n  tailwindcss: 3.4.1\n\npackages:\n  /tailwindcss/3.4.1: {}\n"
  let c = readTailwind3(project({ engine: 'learned', files: { 'package.json': pkg({ devDependencies: { tailwindcss: 'latest' } }), '/pnpm-lock.yaml': v5single, [TW]: BAD_CONFIG } }).root)
  expect(c.assumed && c.version === '3.4.1', '[C1] pnpm v5.4 single project: the dependencies entry, not specifiers, gives 3.4.1', JSON.stringify(c))
  const v5veto = "lockfileVersion: 5.4\n\nspecifiers:\n  tailwindcss: ^3.4.0\n\ndevDependencies:\n  tailwindcss: 4.0.0\n"
  c = readTailwind3(project({ engine: 'learned', files: { 'package.json': pkg({ devDependencies: { tailwindcss: '^3.4.0' } }), '/pnpm-lock.yaml': v5veto, [TW]: BAD_CONFIG } }).root)
  expect(!c.assumed && /resolves/.test(c.why ?? ''), '[C1] ^3.4.0 against a v5 lock resolving 4.0.0 → not assumed (veto)', JSON.stringify(c))
  const v5imp = "lockfileVersion: 5.4\n\nimporters:\n\n  .:\n    specifiers:\n      tailwindcss: latest\n    devDependencies:\n      tailwindcss: 3.3.5\n"
  c = readTailwind3(project({ engine: 'learned', files: { 'package.json': pkg({ devDependencies: { tailwindcss: 'latest' } }), '/pnpm-lock.yaml': v5imp, [TW]: BAD_CONFIG } }).root)
  expect(c.assumed && c.version === '3.3.5', '[C1] pnpm v5.4 importer: specifiers skipped, devDependencies read', JSON.stringify(c))

  // 200k sibling lines under `specifiers:` — one forward pass
  const many = '  tailwindcss: x\n'.repeat(200000)
  const pj = pkg({ devDependencies: { tailwindcss: 'latest' } })
  const t3 = Date.now()
  c = readTailwind3(project({ engine: 'learned', files: { 'package.json': pj, '/pnpm-lock.yaml': 'lockfileVersion: 5.4\n\nspecifiers:\n' + many + '\ndevDependencies:\n  tailwindcss: 3.4.1\n', [TW]: BAD_CONFIG } }).root)
  const ms1 = Date.now() - t3
  expect(c.assumed && ms1 < 1000, `[DoS] 200k specifiers lines, single project: ${ms1} ms`, JSON.stringify(c))
  const t4 = Date.now()
  c = readTailwind3(project({ engine: 'learned', files: { 'package.json': pj, '/pnpm-lock.yaml': 'lockfileVersion: 5.4\n\nimporters:\n\n  .:\n    specifiers:\n' + '    ' + many.trimEnd().split('\n').join('\n    ') + '\n' + '    devDependencies:\n      tailwindcss: 3.3.5\n', [TW]: BAD_CONFIG } }).root)
  const ms2 = Date.now() - t4
  expect(c.assumed && ms2 < 1000, `[DoS] 200k specifiers lines, importer: ${ms2} ms`, JSON.stringify(c))
  console.log(`  timings: single ${ms1} ms, importer ${ms2} ms`)

  // lone \r / U+2028 inside a line: `.` stops there, `\s` does not (dotAll flag)
  const tm = []
  for (const [name, ch] of [['\\r', '\r'], ['U+2028', '\u2028'], ['U+2029', '\u2029']]) {
    const bigPad = ' '.repeat(200000)
    const lockA = `lockfileVersion: 5.4\n\ndevDependencies:\n  tailwindcss:${bigPad}x${ch}x\n`
    let tt = Date.now()
    readTailwind3(project({ engine: 'learned', files: { 'package.json': pj, '/pnpm-lock.yaml': lockA, [TW]: BAD_CONFIG } }).root)
    const a1 = Date.now() - tt
    const lockB = `lockfileVersion: 9.0\n\nimporters:\n\n  .:\n    devDependencies:\n      tailwindcss:\n        specifier: latest\n        version:${bigPad}x${ch}x\n`
    tt = Date.now()
    readTailwind3(project({ engine: 'learned', files: { 'package.json': pj, '/pnpm-lock.yaml': lockB, [TW]: BAD_CONFIG } }).root)
    const b1 = Date.now() - tt
    const lockY = `# yarn\n\n"tailwindcss@latest":\n  version${bigPad}x${ch}x\n`
    tt = Date.now()
    readTailwind3(project({ engine: 'learned', files: { 'package.json': pj, '/yarn.lock': lockY, [TW]: BAD_CONFIG } }).root)
    const y1 = Date.now() - tt
    tm.push(`${name}: ${a1}/${b1}/${y1} ms`)
    expect(a1 < 100 && b1 < 100 && y1 < 100, `[ReDoS] ${name} after 200k blanks in a pnpm entry, a pnpm version line and a yarn version line: ${a1}/${b1}/${y1} ms`)
  }
  console.log('  timings (entry/version/yarn): ' + tm.join('; '))

  // C3 — package.json present but not read safely stops the search too (a directory named package.json)
  const dirpkg = project({ engine: 'learned', sub: 'apps/web', files: { '/package.json': pkg({ devDependencies: { tailwindcss: '^3.4.1' } }), '/.git/HEAD': 'x\n', 'package.json/x': '1', [TW]: BAD_CONFIG } })
  c = readTailwind3(dirpkg.root)
  expect(!c.assumed && /could not be read safely/.test(c.why ?? ''), '[C3] a package.json that is not a regular file stops the search', JSON.stringify(c))
  // ...and the message reaches the check output
  const badRun = project({ engine: 'learned', sub: 'apps/web', files: { '/package.json': pkg({ devDependencies: { tailwindcss: '^3.4.1' } }), '/.git/HEAD': 'x\n', 'package.json': '{ not json', [TW]: BAD_CONFIG } })
  const lr = await lint(badRun.root)
  expect(/not valid JSON/.test(lr.out) && !/Tailwind 3 defaults assumed \(/.test(lr.out), '[C3] runLint prints "not valid JSON" and assumes nothing', lr.out.slice(0, 600))
  const c2 = await lint(project({ engine: 'learned', files: { 'package.json': pkg({ dependencies: { tailwindcss: '^4.0.0' } }), [TW]: BAD_CONFIG } }).root)
  expect(!/no Tailwind 3 defaults/.test(c2.out) && !/not valid JSON/.test(c2.out), '[C2] Tailwind 4 stays silent in the output')

  // C3 — an unparsable package.json in the checked folder stops the search
  const bad = project({ engine: 'learned', sub: 'apps/web', files: { '/package.json': pkg({ devDependencies: { tailwindcss: '^3.4.1' } }), '/.git/HEAD': 'x\n', 'package.json': '{ not json', [TW]: BAD_CONFIG } })
  c = readTailwind3(bad.root)
  expect(!c.assumed && /not valid JSON/.test(c.why ?? ''), '[C3] unparsable package.json: no dependency, says so, the root\'s is not read', JSON.stringify(c))
}

// ── old engine: byte-identical ──────────────────────────────────────────────────────────────
{
  const withDep = await lint(project({ engine: undefined, files: { [TW]: BAD_CONFIG, 'package.json': pkg({ devDependencies: { tailwindcss: '^3.4.1' } }) } }).root)
  const without = await lint(project({ engine: undefined, files: { [TW]: BAD_CONFIG, 'package.json': pkg() } }).root)
  const named = await lint(project({ engine: 'old', files: { [TW]: BAD_CONFIG, 'package.json': pkg({ devDependencies: { tailwindcss: '^3.4.1' } }) } }).root)
  const norm = (s) => s.replace(/dna-638-[A-Za-z0-9]+/g, 'T')
  expect(norm(withDep.out) === norm(without.out) && JSON.stringify(withDep.findings) === JSON.stringify(without.findings), '[old] output and findings are byte-identical with and without the tailwindcss dependency', withDep.out + '\n---\n' + without.out)
  expect(norm(named.out) === norm(withDep.out), '[old] engine "old" = no engine key', named.out)
  expect(!ASSUMED.test(withDep.out) && /config-load-error/.test(withDep.out), '[old] no assumed-defaults line; the load error is named as before', withDep.out)
  const offOld = await lint(project({ engine: 'old', files: { [TW]: GOOD_CONFIG, 'package.json': pkg({ devDependencies: { tailwindcss: '^3.4.1' } }) } }).root, { exec: false })
  expect(!ASSUMED.test(offOld.out), '[old] --no-exec-config: no assumed-defaults line either', offOld.out)
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exit(failures ? 1 : 0)
