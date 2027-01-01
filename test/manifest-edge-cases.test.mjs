#!/usr/bin/env node
/**
 * Issue #422 — three manifest edge cases, found after #398.
 *
 *  1. A `*.json` in the manifest dir that is not a regular file (a directory, a link to one,
 *     a named pipe, a link to nothing, an unreadable file) crashed `check:manifest` with an
 *     EISDIR stack, or would block on a FIFO; now one named line, counted as not read in the
 *     headline, every other manifest still checked, and `dna_check` returns a structured step.
 *  2. A manifest with no `screen` printed `✓ undefined`; now it is checked under its file name
 *     and a ⚠ line says the key is missing (like #398's no-`page` ⚠ in gen-manifest).
 *  3. `dna gen-manifest` with `"page": ""` said `(got a string)`; now `(got an empty string)`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runStart } from '../core/index.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? ` — ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
const dna = (args, cwd) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', timeout: 30000 }); return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' } }
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `dna-422-${n}-`))
const put = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const noStack = (r) => !/EISDIR|SyntaxError|TypeError|\n\s+at /.test(r.out + r.err)
const lines = (s) => s.split('\n')

async function project(name) {
  const root = tmp(name)
  put(root, 'styles/a.css', ':root { --space: 8px; }\n.a { padding: var(--space); }\n')
  await runStart({ yes: true, root })
  put(root, 'manifest.config.json', JSON.stringify({ manifestDir: 'manifests' }))
  put(root, 'pages/Home.tsx', 'export const Home = () => <main><section data-section="hero" /></main>\n')
  return root
}
const GOOD = { screen: 'home', figma: 'k', page: 'pages/Home.tsx', sections: ['hero'] }
const NOT_READ = '✗ check:manifest — 1 screen(s) checked, 1 manifest(s) not read: 0 error(s), 0 warning(s)'

console.log('1. a *.json in the manifest dir that is not a regular file')
{
  const root = await project('dir')
  put(root, 'manifests/a.json/inner.json', '{}')
  put(root, 'manifests/b.json', JSON.stringify({ ...GOOD, screen: 'b' }))
  put(root, 'manifests/c.json', JSON.stringify({ ...GOOD, screen: 'c' }))
  const r = dna(['check', '--only=manifest'], root)
  expect(r.code === 1 && noStack(r), `a directory named a.json: exit 1, no stack (got ${r.code})`, () => r.err + r.out)
  expect(lines(r.out).includes('✗ manifests/a.json is a directory, not a manifest — not checked'), `…named in one line (got ${JSON.stringify(r.out)})`)
  expect(r.out.includes('✓ b: [hero] matches frame [hero]') && r.out.includes('✓ c: [hero] matches frame [hero]'), '…the manifests after it are still checked')
  expect(r.out.includes('✗ check:manifest — 2 screen(s) checked, 1 manifest(s) not read: 0 error(s), 0 warning(s)'), `…and the headline counts it as not read (got ${JSON.stringify(r.out)})`)
}
{
  const root = await project('kinds')
  put(root, 'manifests/b.json', JSON.stringify({ ...GOOD, screen: 'b' }))
  // a link to a directory
  fs.mkdirSync(path.join(root, 'real'))
  fs.symlinkSync(path.join(root, 'real'), path.join(root, 'manifests/d.json'))
  let r = dna(['check', '--only=manifest'], root)
  expect(r.code === 1 && noStack(r) && lines(r.out).includes('✗ manifests/d.json is a link to a directory, not a manifest — not checked') && r.out.includes(NOT_READ) && r.out.includes('✓ b: [hero]'), `a link to a directory: named, counted, b still checked (got ${JSON.stringify(r.out)})`)
  fs.rmSync(path.join(root, 'manifests/d.json'))
  // a link to nothing
  fs.symlinkSync(path.join(root, 'nothing'), path.join(root, 'manifests/e.json'))
  r = dna(['check', '--only=manifest'], root)
  expect(r.code === 1 && noStack(r) && lines(r.out).includes('✗ manifests/e.json is a link to nothing, not a manifest — not checked') && r.out.includes(NOT_READ), `a link to nothing: named, counted (got ${JSON.stringify(r.out)})`)
  fs.rmSync(path.join(root, 'manifests/e.json'))
  // a named pipe: never opened (opening it would block)
  if (process.platform !== 'win32' && spawnSync('mkfifo', [path.join(root, 'manifests/f.json')]).status === 0) {
    r = dna(['check', '--only=manifest'], root)
    expect(r.code === 1 && noStack(r) && lines(r.out).includes('✗ manifests/f.json is a named pipe, not a manifest — not checked') && r.out.includes(NOT_READ), `a named pipe: named, not opened, counted (got ${JSON.stringify(r.out)})`)
    fs.rmSync(path.join(root, 'manifests/f.json'))
  } else console.log('  - no mkfifo here: the named-pipe case is skipped')
  // an unreadable file
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    put(root, 'manifests/g.json', JSON.stringify({ ...GOOD, screen: 'g' }))
    fs.chmodSync(path.join(root, 'manifests/g.json'), 0)
    r = dna(['check', '--only=manifest'], root)
    expect(r.code === 1 && noStack(r) && lines(r.out).includes('✗ manifests/g.json cannot be read (EACCES) — not checked') && r.out.includes(NOT_READ), `an unreadable file: named, counted (got ${JSON.stringify(r.out)})`)
    fs.rmSync(path.join(root, 'manifests/g.json'))
  } else console.log('  - root or Windows: the unreadable-file case is skipped')
  // only regular files: unchanged
  const ok = dna(['check', '--only=manifest'], root)
  expect(ok.code === 0 && ok.out.includes('✓ check:manifest — 1 screen(s) checked: 0 error(s), 0 warning(s) — structural') && ok.err === '', `only regular manifests: unchanged (got ${JSON.stringify(ok.out)})`)
}

console.log('\n1b. dna_check returns a structured step')
{
  const root = await project('mcp')
  put(root, 'manifests/a.json/inner.json', '{}')
  put(root, 'manifests/b.json', JSON.stringify({ ...GOOD, screen: 'b' }))
  const server = { tools: {}, tool(name, _d, _s, handler) { this.tools[name] = handler } }
  checkToolGroup.register(server, async () => ({ root }))
  let body, threw = null
  try { body = JSON.parse((await server.tools.dna_check({ audit: true, cwd: root })).content[0].text) } catch (e) { threw = e }
  const m = body?.steps?.manifest
  expect(threw === null && m?.status === 'fail' && m.reason === 'manifest-invalid' && m.message === 'manifests/a.json is a directory, not a manifest — not checked' && m.notRead === 1 && m.checked === 1, `steps.manifest is fail / manifest-invalid, names the directory, carries the counts (got ${threw?.message ?? JSON.stringify(m)})`)
  expect(body?.status === 'fail' && body.steps.lint?.status && !/EISDIR|\n\s+at /.test(JSON.stringify(body)), 'the overall status is fail, the other steps ran, no stack in the payload')
}

console.log('\n2. a manifest with no screen key')
{
  const root = await project('screen')
  const { screen, ...noScreen } = GOOD
  put(root, 'manifests/x.json', JSON.stringify(noScreen))
  const r = dna(['check', '--only=manifest'], root)
  expect(r.code === 0 && noStack(r) && !r.out.includes('undefined'), `no screen key: no "undefined", exit 0 — it is still checked (got ${r.code} ${JSON.stringify(r.out)})`)
  expect(lines(r.out).includes('⚠ manifests/x.json: "screen" is missing — checked anyway; re-run gen-manifest to write it'), '…a ⚠ line names the file and the key')
  expect(lines(r.out).includes('✓ manifests/x.json (no screen name): [hero] matches frame [hero]'), '…the result line names the file')
  expect(r.out.includes('✓ check:manifest — 1 screen(s) checked: 0 error(s), 1 warning(s) — structural'), `…the headline counts the warning (got ${JSON.stringify(r.out)})`)
  put(root, 'manifests/x.json', JSON.stringify({ ...GOOD, screen: 7 }))
  const n = dna(['check', '--only=manifest'], root)
  expect(lines(n.out).includes('⚠ manifests/x.json: "screen" is not a name — checked anyway; re-run gen-manifest to write it') && lines(n.out).includes('✓ manifests/x.json (no screen name): [hero] matches frame [hero]'), `a screen that is not a string: the same, "not a name" (got ${JSON.stringify(n.out)})`)
  put(root, 'manifests/x.json', JSON.stringify({ ...GOOD, screen: '  ' }))
  const bl = dna(['check', '--only=manifest'], root)
  expect(lines(bl.out).includes('⚠ manifests/x.json: "screen" is not a name — checked anyway; re-run gen-manifest to write it') && lines(bl.out).includes('✓ manifests/x.json (no screen name): [hero] matches frame [hero]'), `a blank screen ("  "): "not a name" and the file label (got ${JSON.stringify(bl.out)})`)
  put(root, 'manifests/x.json', JSON.stringify(GOOD))
  const ok = dna(['check', '--only=manifest'], root)
  expect(ok.out === '✓ home: [hero] matches frame [hero]\n\n✓ check:manifest — 1 screen(s) checked: 0 error(s), 0 warning(s) — structural (presence + order); density/hierarchy stay with the visual audit.\n', `a manifest with a screen: byte-identical output (got ${JSON.stringify(ok.out)})`)
}

console.log('\n2b. dna_check counts the missing screen')
{
  const root = await project('screen-mcp')
  const { screen, ...noScreen } = GOOD
  put(root, 'manifests/x.json', JSON.stringify(noScreen))
  const server = { tools: {}, tool(name, _d, _s, handler) { this.tools[name] = handler } }
  checkToolGroup.register(server, async () => ({ root }))
  const body = JSON.parse((await server.tools.dna_check({ audit: true, cwd: root })).content[0].text)
  const f = (body.findings ?? []).filter((x) => x.source === 'manifest')
  expect(f.length === 1 && f[0].rule === 'manifest-no-screen' && f[0].severity === 'warn' && f[0].file === 'manifests/x.json' && f[0].value === '"screen" is missing — checked anyway; re-run gen-manifest to write it', `one warn finding, rule manifest-no-screen, file the path only (got ${JSON.stringify(f)})`)
  expect(body.summary?.warnings === 1 && body.steps.manifest.status === 'pass', `…counted in summary.warnings, the step still passes (got ${JSON.stringify([body.summary, body.steps.manifest])})`)
  // no screen AND a section problem: that finding's file is the path, not the label
  put(root, 'manifests/x.json', JSON.stringify({ ...noScreen, sections: [] }))
  const g = JSON.parse((await server.tools.dna_check({ audit: true, cwd: root })).content[0].text)
  expect(g.findings.some((x) => x.rule === 'manifest-extra-section' && x.file === 'manifests/x.json') && g.summary.warnings === 2, `a section finding of a manifest with no screen: file is the path only (got ${JSON.stringify(g.findings.filter((x) => x.source === 'manifest'))})`)
  // a named screen whose page has an extra section: its finding's file is still the screen name (unchanged)
  put(root, 'manifests/x.json', JSON.stringify({ ...GOOD, sections: [] }))
  const e = JSON.parse((await server.tools.dna_check({ audit: true, cwd: root })).content[0].text)
  expect(e.findings.some((x) => x.source === 'manifest' && x.file === 'home' && x.rule === 'manifest-extra-section'), 'a named screen: findings keep the screen name as file')
}

console.log('\n3. gen-manifest with an empty page')
{
  const root = tmp('gen')
  put(root, 'manifest.config.json', JSON.stringify({ screens: { a: { figma: 'k', page: '' }, b: { figma: 'k', page: 3 }, c: { figma: 'k', page: '  ' } } }))
  for (const n of ['a', 'b', 'c']) put(root, `.dna/figma/${n}.figma.json`, JSON.stringify([{ name: 'Sec-Hero', y: 0 }]))
  const r = dna(['gen-manifest'], root)
  const tail = 'check:manifest cannot check it until you fix "page" in manifest.config.json'
  expect(lines(r.out).includes(`⚠ a: ${path.join('manifests', 'a.json')} written with a "page" that is not a path string (got an empty string) — ${tail}`), `page "": says it is an empty string (got ${JSON.stringify(r.out)})`)
  expect(lines(r.out).includes(`⚠ b: ${path.join('manifests', 'b.json')} written with a "page" that is not a path string (got a number) — ${tail}`), '…a number keeps its text')
  expect(lines(r.out).includes(`⚠ c: ${path.join('manifests', 'c.json')} written with a "page" that is not a path string (got an empty string) — ${tail}`), '…a blank page ("  ") is an empty string too, as check:manifest says')
}

console.log(failures ? `\n✗ manifest-edge-cases: ${failures} failure(s)\n` : '\n✓ manifest-edge-cases: all checks passed\n')
process.exit(failures ? 1 : 0)
