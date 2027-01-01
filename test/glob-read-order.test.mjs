#!/usr/bin/env node
/**
 * Issue #385 — the files a `tokenSources` glob (or an `includePaths` entry) matches are read in
 * one documented order on every machine: by project-relative path, code unit by code unit
 * (core/path-order.mjs). It used to be the order `fs.readdirSync` returned, which differs between
 * file systems, so the value recorded for a custom property declared in two files ("the last one
 * declared") and the order `dna check` printed its findings in could differ for one commit.
 *
 * Every part runs under several listing orders (test/fixtures/readdir-order.cjs makes
 * `fs.readdirSync` return sorted, reversed or shuffled listings) and asserts the same result:
 *   [order]     the helper: code unit order (not locale), and a walk's order is the sorted order
 *               (`a-b/x` before `a/x`, `a.css` before `a/x.css`)
 *   [glob]      `expandGlobs` / `expandTokenSources`: one pattern's files in path order, explicit
 *               entries where listed, a file matched twice read once, at its first entry
 *   [scan]      `scanFiles`: entries in the order listed, the files under one in path order
 *   [dtcg]      the DTCG reader uses the same order, leftovers included
 *   [start]     `dna start` records the same value for a property two glob-matched files declare
 *               (the path-last file's), names both values, and writes the same identity
 *   [check]     `dna check --audit` prints the same findings in the same order
 *   [starter]   with no config, the starter config's includePaths and tokenSources are the same
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expandGlobs, expandTokenSources } from '../core/model.mjs'
import { scanFiles } from '../core/scope.mjs'
import { readDtcgSources, CONFLICTING_TOKEN_VALUE } from '../core/dtcg.mjs'
import { comparePaths, sortByProjectPath, projectPath } from '../core/path-order.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')
const PRELOAD = path.join(__dirname, 'fixtures/readdir-order.cjs')
const { setReaddirOrder } = createRequire(import.meta.url)(PRELOAD)
const ORDERS = [['sorted'], ['reversed'], ['shuffled', 1], ['shuffled', 2], ['shuffled', 3]]
const THEME_CONFIG = 'tailwind.config.js' // generic-ok: a fixture project's theme config, matched by the tailwind.config.* pattern under test
const label = ([o, s]) => (s ? `${o}#${s}` : o)

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nglob-read-order (issue #385) — files one pattern matches are read in project path order on every file system')

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-glob-order-')))
const write = (root, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) } }
const project = (name, files) => { const root = path.join(tmp, name); write(root, files); return root }
const rel = (root, list) => list.map((f) => projectPath(f, root))
// the same call under every listing order (in this process): the results, by order
const underEveryOrder = (fn) => ORDERS.map((o) => { setReaddirOrder(o[0]); process.env.DNA_TEST_READDIR_SEED = String(o[1] ?? 1); try { return [label(o), fn()] } finally { setReaddirOrder('') } })
const allSame = (results) => results.every(([, r]) => JSON.stringify(r) === JSON.stringify(results[0][1]))
const differing = (results) => results.filter(([, r]) => JSON.stringify(r) !== JSON.stringify(results[0][1])).map(([o]) => o).join(', ')

try {
  // ── [order] the helper ───────────────────────────────────────────────────────────────────
  expect(comparePaths('B.css', 'a.css') < 0 && comparePaths('a-b/x', 'a/x') < 0 && comparePaths('a.css', 'a/x.css') < 0 && comparePaths('z.css', 'é.css') < 0 && comparePaths('a', 'a') === 0,
    '[order] code unit order, not locale: "B" before "a", "-" and "." before "/", "z" before "é"')
  expect(JSON.stringify(sortByProjectPath(['/r/b.css', '/r/a/x.css', '/r/a.css', '/r/a-b/x.css', '/r/B.css'], '/r')) === JSON.stringify(['/r/B.css', '/r/a-b/x.css', '/r/a.css', '/r/a/x.css', '/r/b.css']),
    '[order] sortByProjectPath sorts by the project-relative path')

  // a tree whose walk order differs from a per-directory name sort (no two names that differ only
  // in case: a case-insensitive file system, APFS's default, would make them one)
  const tree = project('tree', Object.fromEntries(['p/a.css', 'p/a/x.css', 'p/a/b.css', 'p/a/b/c.css', 'p/a-b/x.css', 'p/Z.css', 'p/ab.css', 'p/b.css', 'p/é.css', 'p/z/y/x.css', 'p/a/readme.md'].map((f) => [f, '.x { margin: 4px; }\n'])))
  const treeRuns = underEveryOrder(() => rel(tree, expandGlobs(['p/**/*.css'], tree)))
  const expected = ['p/Z.css', 'p/a-b/x.css', 'p/a.css', 'p/a/b.css', 'p/a/b/c.css', 'p/a/x.css', 'p/ab.css', 'p/b.css', 'p/z/y/x.css', 'p/é.css']
  expect(allSame(treeRuns) && JSON.stringify(treeRuns[0][1]) === JSON.stringify(expected),
    `[order] a deep glob walks in path order under every listing order (sorted, reversed, 3 shuffles): ${JSON.stringify(treeRuns[0][1])}${allSame(treeRuns) ? '' : ` — differs under ${differing(treeRuns)}`}`)
  expect(JSON.stringify(treeRuns[0][1]) === JSON.stringify(rel(tree, sortByProjectPath(treeRuns[0][1].map((f) => path.join(tree, f)), tree))),
    '[order] the walk order is exactly sortByProjectPath\'s (one ordering, two uses)')

  // ── [glob] expandGlobs / expandTokenSources ──────────────────────────────────────────────
  const globRoot = project('glob', {
    'ui/index.css': ':root { --primary: #111111; }\n',
    'ui/app/app.css': '.app { --primary: #222222; }\n',
    'ui/zz/last.css': '.z { --primary: #333333; }\n',
    'ui/base.css': ':root { --primary: #444444; }\n',
    [THEME_CONFIG]: 'export default { theme: {} }\n',
  })
  const globRuns = underEveryOrder(() => rel(globRoot, expandTokenSources(['ui/base.css', 'ui/**/*.css', 'tailwind.config.*'], globRoot).files))
  expect(allSame(globRuns) && JSON.stringify(globRuns[0][1]) === JSON.stringify(['ui/base.css', 'ui/app/app.css', 'ui/index.css', 'ui/zz/last.css', THEME_CONFIG]),
    `[glob] an explicit entry keeps its listed place (first), the glob's files follow in path order, a file it matches again is not read twice: ${JSON.stringify(globRuns[0][1])}${allSame(globRuns) ? '' : ` — differs under ${differing(globRuns)}`}`)
  const lastRuns = underEveryOrder(() => rel(globRoot, expandGlobs(['ui/**/*.css', 'ui/base.css'], globRoot)))
  expect(allSame(lastRuns) && lastRuns[0][1].at(-1) === 'ui/zz/last.css' && lastRuns[0][1].filter((f) => f === 'ui/base.css').length === 1,
    '[glob] listed AFTER the glob, the explicit entry is read at the glob\'s place (its first entry), once')

  // ── [scan] scanFiles ─────────────────────────────────────────────────────────────────────
  const scanRoot = project('scan', { 'lib/b.css': '', 'lib/a/x.css': '', 'lib/a-b/y.css': '', 'ui/z.css': '', 'ui/a.css': '', 'ui/m/n.css': '' })
  const scanRuns = underEveryOrder(() => [...scanFiles(scanRoot, { includePaths: ['ui', 'lib'] })].map((f) => f.split(path.sep).join('/')))
  expect(allSame(scanRuns) && JSON.stringify(scanRuns[0][1]) === JSON.stringify(['ui/a.css', 'ui/m/n.css', 'ui/z.css', 'lib/a-b/y.css', 'lib/a/x.css', 'lib/b.css']),
    `[scan] includePaths entries in the order listed (ui, then lib), the files under each in path order: ${JSON.stringify(scanRuns[0][1])}${allSame(scanRuns) ? '' : ` — differs under ${differing(scanRuns)}`}`)

  // ── [dtcg] the DTCG reader, one order ────────────────────────────────────────────────────
  const tok = (v) => JSON.stringify({ color: { brand: { $type: 'color', $value: v } } }) + '\n'
  const dtcgRoot = project('dtcg', { 'tokens/b/x.tokens.json': tok('#bbbbbb'), 'tokens/a.tokens.json': tok('#aaaaaa'), 'tokens/c.tokens.json': tok('#cccccc') })
  const abs = (f) => path.join(dtcgRoot, f)
  const conflictFirst = (out) => out.skips.filter((s) => s.reason === CONFLICTING_TOKEN_VALUE).map((s) => s.detail.match(/is declared in (\S+) as/)?.[1])
  const viaGlob = underEveryOrder(() => conflictFirst(readDtcgSources([abs('tokens/c.tokens.json'), abs('tokens/b/x.tokens.json'), abs('tokens/a.tokens.json')], dtcgRoot, { tokenSources: ['tokens/**/*.tokens.json'] })))
  expect(allSame(viaGlob) && viaGlob[0][1].length === 2 && viaGlob[0][1].every((f) => f === 'tokens/a.tokens.json'),
    `[dtcg] two DTCG files declaring one path under a glob: the path-first file's value is recorded under every listing order (${JSON.stringify(viaGlob[0][1])})`)
  const leftovers = conflictFirst(readDtcgSources([abs('tokens/c.tokens.json'), abs('tokens/b/x.tokens.json'), abs('tokens/a.tokens.json')], dtcgRoot, { tokenSources: [] }))
  expect(leftovers.length === 2 && leftovers.every((f) => f === 'tokens/a.tokens.json'),
    `[dtcg] files passed in directly (no tokenSources entry) are put in the same path order, not the order given (${JSON.stringify(leftovers)})`)

  // ── [start] / [check] the CLI, end to end, under every listing order ─────────────────────
  // two glob-matched stylesheets declare --primary; findings sit in several folders
  const cliFiles = {
    'ds-lint.config.json': JSON.stringify({ engine: 'old', includePaths: ['ui'], tokenSources: ['ui/**/*.css'] }) + '\n',
    'ui/index.css': ':root { --primary: #111111; --ink: #101010; }\n.a { color: var(--ink); margin: 13px; }\n',
    'ui/app/app.css': '.app { --primary: #222222; }\n.b { margin: 15px; color: #fedcba; }\n',
    'ui/a-b/c.css': '.c { margin: 17px; }\n',
    'ui/zz/z.css': '.d { margin: 19px; }\n',
  }
  const runCli = (root, order, seed, ...args) => {
    const env = { ...process.env, DNA_TEST_READDIR_ORDER: order, DNA_TEST_READDIR_SEED: String(seed ?? 1) }
    const r = spawnSync(process.execPath, ['--require', PRELOAD, BIN, ...args], { cwd: root, env, encoding: 'utf8' })
    return `exit ${r.status}\n${r.stdout}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}`.split(root).join('<ROOT>')
  }
  const cli = ORDERS.map(([order, seed]) => {
    const root = project(`cli-${order}-${seed ?? 0}`, cliFiles)
    const start = runCli(root, order, seed, 'start', '--yes')
    const identity = fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8')
    const check = runCli(root, order, seed, 'check', '--audit')
    return [label([order, seed]), { start, identity, check }]
  })
  const field = (k) => cli.map(([o, r]) => [o, r[k]])
  const primary = String(cli[0][1].identity).split('\n').find((l) => /^\s*primary:/.test(l)) ?? ''
  expect(allSame(field('identity')) && /value: "#111111"/.test(primary),
    `[start] the same identity under every listing order; --primary is ui/index.css's #111111, the path-last file's (${primary.trim()})${allSame(field('identity')) ? '' : ` — differs under ${differing(field('identity'))}`}`)
  expect(allSame(field('start')), `[start] dna start prints the same text under every listing order${allSame(field('start')) ? '' : ` — differs under ${differing(field('start'))}`}`)
  const startText = cli[0][1].start
  expect(startText.includes('--primary') && startText.includes('#111111') && startText.includes('#222222') && startText.includes('"tokenScopes"'),
    '[start] the redefinition warning names both values and the tokenScopes snippet: nothing about the order is silent')
  expect(allSame(field('check')), `[check] dna check --audit prints the same findings in the same order under every listing order${allSame(field('check')) ? '' : ` — differs under ${differing(field('check'))}`}`)
  const order = [...cli[0][1].check.matchAll(/off-grid-spacing\s+(\S+):\d+/g)].map((m) => m[1])
  expect(JSON.stringify(order) === JSON.stringify(['ui/a-b/c.css', 'ui/app/app.css', 'ui/index.css', 'ui/zz/z.css']),
    `[check] its findings come in project path order: ${JSON.stringify(order)}`)

  // ── [starter] no config: the discovered starter config is the same ───────────────────────
  const starterFiles = {
    'web/theme.css': ':root { --brand: #2e7d32; }\n',
    'web/app/override.css': '.app { --brand: #1b5e20; }\n',
    'web/page.css': '.p { color: var(--brand); padding: 8px; }\n',
    'app-shell/shell.css': ':root { --shell: #14141a; }\n.s { margin: 8px; }\n',
    'app/main.css': '.m { padding: 8px; }\n',
  }
  const starter = ORDERS.map(([o, seed]) => {
    const root = project(`starter-${o}-${seed ?? 0}`, starterFiles)
    runCli(root, o, seed, 'start', '--yes')
    let cfg = null
    try { cfg = JSON.parse(fs.readFileSync(path.join(root, 'ds-lint.config.json'), 'utf8')) } catch {}
    return [label([o, seed]), cfg && { includePaths: cfg.includePaths, tokenSources: cfg.tokenSources }]
  })
  const s0 = starter[0][1]
  expect(allSame(starter) && JSON.stringify(s0?.includePaths) === JSON.stringify(['app-shell', 'app', 'web']) && JSON.stringify(s0?.tokenSources?.slice(0, 3)) === JSON.stringify(['app-shell/shell.css', 'web/app/override.css', 'web/theme.css']),
    `[starter] the starter config's includePaths and tokenSources are in path order under every listing order: ${JSON.stringify(s0)}${allSame(starter) ? '' : ` — differs under ${differing(starter)}`}`)
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ glob-read-order: ${failures} failure(s)\n` : '\n✓ glob-read-order: all checks passed\n')
process.exit(failures ? 1 : 0)
