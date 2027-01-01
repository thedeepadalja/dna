#!/usr/bin/env node
/**
 * Issue #405 — three outputs still followed the order `fs.readdirSync` returns, which differs
 * between file systems (APFS, ext4, NTFS, network drives). #385 put every glob and scan walk in
 * project path order (core/path-order.mjs); these now use the same helper:
 *   [inventory]  `dna inventory` (text and --json): which of two same-named components is listed
 *                first, the order of the `skipped:` lines, and which spelling of one file (a link
 *                and its target) is the one read (core/library.mjs `collectLibraryFiles`)
 *   [doctor]     `dna doctor`'s `ci` line names the path-first workflow file that runs `dna check`
 *                (core/doctor.mjs `ciCandidateFiles`)
 *   [manifest]   `dna check --only=manifest` checks, and prints, the manifests in path order
 *                (figma/manifest.mjs)
 *
 * Every part runs the real binary under several listing orders (test/fixtures/readdir-order.cjs
 * makes `fs.readdirSync` return sorted, reversed or shuffled listings) and asserts one output.
 * Under `sorted` (a file system that already lists in path order) the output is pinned to the
 * text the code printed before this change.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')
const PRELOAD = path.join(__dirname, 'fixtures/readdir-order.cjs')
const ORDERS = [['sorted'], ['reversed'], ['shuffled', 1], ['shuffled', 2], ['shuffled', 3]]
const label = ([o, s]) => (s ? `${o}#${s}` : o)

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nlisting-order (issue #405) — inventory, the doctor ci line and the manifest check do not depend on the file system\'s listing order')

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-listing-order-')))
const project = (name, files) => {
  const root = path.join(tmp, name)
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  return root
}
const runCli = (root, [order, seed], ...args) => {
  const env = { ...process.env, DNA_TEST_READDIR_ORDER: order, DNA_TEST_READDIR_SEED: String(seed ?? 1) }
  const r = spawnSync(process.execPath, ['--require', PRELOAD, BIN, ...args], { cwd: root, env, encoding: 'utf8' })
  return `exit ${r.status}\n${r.stdout}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}`.split(root).join('<ROOT>')
}
// the same command under every listing order, in its own copy of the project
const underEveryOrder = (name, files, fn) => ORDERS.map((o) => [label(o), fn(project(`${name}-${label(o)}`, files), o)])
const allSame = (runs) => runs.every(([, r]) => r === runs[0][1])
const differing = (runs) => runs.filter(([, r]) => r !== runs[0][1]).map(([o]) => o).join(', ')
const sameAcross = (runs, what) => `${what} under every listing order (sorted, reversed, 3 shuffles)${allSame(runs) ? '' : ` — differs under ${differing(runs)}`}`

try {
  // ── [inventory] ──────────────────────────────────────────────────────────────────────────
  // three components named Button (told apart by their props), a fourth in a second
  // inventory.dirs entry, and three files that do not parse
  const button = (prop) => `export function Button({ ${prop} }: { ${prop}: string }) { return <button>{${prop}}</button> }\n`
  const broken = (n) => `export function Broken${n}() { return <div> \n`
  const invFiles = {
    'ds-lint.config.json': JSON.stringify({ includePaths: ['ui'], inventory: { dirs: ['ui/components', 'ui/more'] } }) + '\n',
    'ui/components/a/Button.tsx': button('fromA'),
    // #404 — a folder `a` beside `a-b`: by PATH `a-b/…` comes first (`-` sorts before the `/` that
    // follows `a`), by folder NAME `a` would
    'ui/components/a-b/Button.tsx': button('fromAB'),
    'ui/components/b/Button.tsx': button('fromB'),
    'ui/components/c/Button.tsx': button('fromC'),
    'ui/components/a/Broken1.tsx': broken(1),
    'ui/components/a-b/Broken0.tsx': broken(0),
    'ui/components/b/Broken2.tsx': broken(2),
    'ui/components/c/Broken3.tsx': broken(3),
    'ui/more/z.tsx': 'export function Zed() { return <i /> }\n',
    'ui/more/Button.tsx': button('fromMore'),
  }
  const invText = underEveryOrder('inv-text', invFiles, (root, o) => runCli(root, o, 'inventory'))
  const invJson = underEveryOrder('inv-json', invFiles, (root, o) => runCli(root, o, 'inventory', '--json'))
  expect(allSame(invText), sameAcross(invText, '[inventory] `dna inventory` prints the same text'))
  expect(allSame(invJson), sameAcross(invJson, '[inventory] `dna inventory --json` prints the same JSON'))
  // KILLS (#404): the library walk ordering a directory's entries by NAME (`a` before `a-b`)
  // instead of by PATH (core/library.mjs `collectLibraryFiles` / core/path-order.mjs `entryKey`:
  // a directory sorts as `name/`). Every listing order gives the same output either way, so
  // only the expected order below can tell them apart.
  const buttonPaths = ['ui/components/a-b/Button.tsx', 'ui/components/a/Button.tsx', 'ui/components/b/Button.tsx', 'ui/components/c/Button.tsx', 'ui/more/Button.tsx']
  const textOrder = [...invText[0][1].matchAll(/(ui\/\S*Button\.tsx)/g)].map((m) => m[1])
  expect(JSON.stringify(textOrder) === JSON.stringify(buttonPaths), `[inventory] same-named components tie in the path order of their files (folder a-b before folder a: path order, not name order), the inventory.dirs entries in the order listed (${JSON.stringify(textOrder)})`)
  const jsonOf = (out) => JSON.parse(out.slice(out.indexOf('{')))
  const json0 = jsonOf(invJson[0][1])
  expect(JSON.stringify(json0.components.filter((c) => c.name === 'Button').map((c) => c.path)) === JSON.stringify(buttonPaths), '[inventory] --json lists them in that order')
  const skippedText = [...invText[0][1].matchAll(/skipped: (\S+)/g)].map((m) => m[1])
  expect(JSON.stringify(skippedText) === JSON.stringify(['ui/components/a-b/Broken0.tsx', 'ui/components/a/Broken1.tsx', 'ui/components/b/Broken2.tsx', 'ui/components/c/Broken3.tsx']), `[inventory] the skipped: lines come in path order (${JSON.stringify(skippedText)})`)
  expect(JSON.stringify(json0.skipped.files.map((f) => f.file)) === JSON.stringify(skippedText), '[inventory] --json names the skipped files in that order')
  // under `sorted` (a file system that lists in path order) the text keeps the format it had before #405
  expect(invText[0][1].startsWith('exit 0\n') && invText[0][1].includes('  Button             {fromA}\n                     (no description)  ·  ui/components/a/Button.tsx\n') && invText[0][1].includes("  ⚠ skipped: ui/components/a/Broken1.tsx — ui/components/a/Broken1.tsx: 2 syntax error(s) — JSX element 'div' has no corresponding closing tag.\n"), '[inventory] under a path-ordered listing the text keeps its format')

  // one folder reached by two links and directly: the file is read once, at the path-first spelling
  // (the link `alink`, which sorts before the folder `real/`; `zlink` and `real/` follow), not at
  // whichever the file system lists first
  const linkFiles = { 'ds-lint.config.json': JSON.stringify({ includePaths: ['ui'], inventory: { dirs: ['ui/components'] } }) + '\n', 'ui/components/real/Card.tsx': 'export function Card() { return <div /> }\n' }
  let linkable = true
  const viaLinks = underEveryOrder('inv-links', linkFiles, (root, o) => {
    try { for (const l of ['alink', 'zlink']) fs.symlinkSync(path.join(root, 'ui/components/real'), path.join(root, 'ui/components', l), 'dir') } catch { linkable = false }
    return runCli(root, o, 'inventory', '--json')
  })
  if (linkable) {
    expect(allSame(viaLinks), sameAcross(viaLinks, '[inventory] a folder reached by two links and directly: the same output'))
    const card = jsonOf(viaLinks[0][1]).components.find((c) => c.name === 'Card')
    expect(card?.path === 'ui/components/alink/Card.tsx', `[inventory] the file is listed once, at its path-first spelling (${card?.path})`)
  } else console.log('  - [inventory] symbolic links cannot be created here; the link part is skipped')

  // ── [doctor] ─────────────────────────────────────────────────────────────────────────────
  const ciLine = (out) => out.split('\n').find((l) => /\bci\b/.test(l) && /dna check/.test(l)) ?? ''
  const wf = 'name: x\non: push\njobs:\n  j:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npx dna check --audit\n'
  const docFiles = {
    '.github/workflows/b-release.yml': wf, '.github/workflows/a-build.yml': wf, '.github/workflows/m.yaml': wf, '.github/workflows/z.yml': wf,
    'pipelines/y.yml': wf, 'pipelines/x.yml': wf,
  }
  const doc = underEveryOrder('doctor', docFiles, (root, o) => runCli(root, o, 'doctor'))
  const docLines = doc.map(([o, out]) => [o, ciLine(out)])
  expect(allSame(docLines), sameAcross(docLines, '[doctor] the ci line is the same'))
  expect(docLines[0][1].includes('.github/workflows/a-build.yml'), `[doctor] the ci line names the path-first workflow file (${docLines[0][1].trim()})`)
  const docJson = underEveryOrder('doctor-json', docFiles, (root, o) => runCli(root, o, 'doctor', '--json'))
  expect(allSame(docJson), sameAcross(docJson, '[doctor] `dna doctor --json` is the same'))
  // only the pipelines directory holds one: its path-first file
  const pipeOnly = underEveryOrder('doctor-pipes', { 'pipelines/y.yml': wf, 'pipelines/x.yml': wf }, (root, o) => ciLine(runCli(root, o, 'doctor')))
  expect(allSame(pipeOnly) && pipeOnly[0][1].includes('pipelines/x.yml'), `[doctor] in pipelines/ too the path-first file is named (${pipeOnly[0][1].trim()})`)

  // ── [manifest] ───────────────────────────────────────────────────────────────────────────
  // none of the pages exist, so each manifest prints its own line.
  // KILLS (#404): the manifests sorted with `localeCompare` instead of in code unit order
  // (figma/manifest.mjs `sortByProjectPath`). `Omega` (upper case) sorts BEFORE every lower-case
  // name by code unit, but between `mid` and `zeta` by locale.
  const mf = (screen) => JSON.stringify({ screen, figma: 'x', page: `pages/${screen}.tsx`, sections: ['hero'] })
  const manFiles = {
    'manifest.config.json': JSON.stringify({ manifestDir: 'manifests', cacheDir: '.dna/figma' }),
    'manifests/zeta.json': mf('zeta'), 'manifests/alpha.json': mf('alpha'), 'manifests/mid.json': mf('mid'), 'manifests/beta.json': mf('beta'), 'manifests/Omega.json': mf('Omega'),
    'manifests/notes.txt': 'not a manifest',
  }
  const man = underEveryOrder('manifest', manFiles, (root, o) => runCli(root, o, 'check', '--only=manifest'))
  expect(allSame(man), sameAcross(man, '[manifest] `dna check --only=manifest` prints the same lines'))
  const screens = [...man[0][1].matchAll(/✗ (\w+): page not found/g)].map((m) => m[1])
  expect(JSON.stringify(screens) === JSON.stringify(['Omega', 'alpha', 'beta', 'mid', 'zeta']), `[manifest] manifests are checked in path order, by code unit: an upper-case name first (not by locale) (${JSON.stringify(screens)})`)
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ listing-order: ${failures} failure(s)\n` : '\n✓ listing-order: all checks passed\n')
process.exit(failures ? 1 : 0)
