#!/usr/bin/env node
/**
 * Issue #398 — `manifest.config.json` and `check-rendered.config.json` that cannot be used
 * ended in a stack trace; each is now one named line saying the file, why, and what did or
 * did not run.
 *
 *  1. `dna gen-manifest` with no `screens` was `TypeError: Cannot convert undefined or null
 *     to object`: now `nothing to generate (no screens configured)`, exit 0 (like `figma
 *     diff`). A `screens` that is not an object (or a screen that is not an object) is one
 *     named line, exit 1, nothing written.
 *  2. `dna check --only=render` with no `scopePaths` was `TypeError: cfg.scopePaths is not
 *     iterable` (Lead decision on the issue: an absent `scopePaths` is an empty list, and
 *     one line says so). A `scopePaths` that is present but not a list is a named failure
 *     (a string used to be spread into one-letter globs).
 *  3. Invalid JSON (or a top level that is not an object) in either file is a named line
 *     with the file, line, column and reason: the SAME wording `ds-lint.config.json` has
 *     (#356's `ConfigInvalidError` / `describeJsonError`), exit 1, no stack. `dna_check`
 *     returns it as the step's `message`, and the server keeps answering.
 *
 * The JSON reason text differs between Node versions ("Expected double-quoted property
 * name" / "Unexpected token '}'"), so it is never pinned: it is compared with what the
 * ds-lint config gets for the same text, and line/column are pinned.
 *
 * No Chrome and no puppeteer stub: every render case ends before a browser is looked for,
 * or at a no-op that is the same whether or not puppeteer-core is installed (`routes: []`).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runStart } from '../core/index.mjs'
import { runRendered } from '../render/rendered.mjs'
import { describeJsonError } from '../core/json-text.mjs'
import { checkToolGroup, renderStep, stepFrom } from '../mcp/tools/check-tools.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? ` — ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }

const dna = (args, cwd) => {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' })
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' }
}
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `dna-398-${name}-`))
const put = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const git = (cwd, ...args) => spawnSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=a', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })
const noStack = (r) => !/SyntaxError|TypeError|\n\s+at /.test(r.out + r.err)
/** The part in brackets of a "<file> is not valid JSON (…) — …" line. */
const detailOf = (s) => /is not valid JSON \((.*)\) — /.exec(s)?.[1] ?? null

/** A project with an identity, committed, so the diff-mode render step has a base. */
function project(name) {
  const root = tmp(name)
  put(root, 'styles/a.css', ':root { --space: 8px; }\n.a { padding: var(--space); }\n')
  git(root, 'init', '-q'); git(root, 'config', 'maintenance.auto', 'false'); git(root, 'config', 'gc.auto', '0')
  const s = dna(['start', '--yes'], root)
  expect(s.code === 0, `[${name}] dna start --yes made an identity`, () => s.err + s.out)
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'init')
  return root
}

console.log('\nissue #398 — manifest and render configs that cannot be used are named, never a stack trace')

// What the ds-lint config says for the same bad text: the manifest and render files must match it.
const BAD = '{ "screens": {}, }'
let dsDetail
{
  const root = project('ds-parity')
  put(root, 'ds-lint.config.json', BAD)
  const r = dna(['check'], root)
  dsDetail = detailOf(r.err + r.out)
  expect(dsDetail != null && /^line 1, column 18: /.test(dsDetail), `ds-lint.config.json gives the reference wording (got ${dsDetail})`)
}

// ── 1. gen-manifest ──────────────────────────────────────────────────────────────────
console.log('\ngen-manifest')
{
  const root = tmp('gen-noscreens')
  put(root, 'manifest.config.json', '{}')
  const r = dna(['gen-manifest'], root)
  expect(r.code === 0, `no "screens": exit 0 (got ${r.code})`, () => r.err)
  expect(r.out === 'gen-manifest — nothing to generate (no screens configured)\n', `…one line saying nothing was generated and why (got ${JSON.stringify(r.out)})`)
  expect(noStack(r) && r.err === '', 'no stack trace, nothing on stderr')
  expect(!fs.existsSync(path.join(root, 'manifests')), 'no manifests directory was made')
  const named = dna(['gen-manifest', 'home'], root)
  expect(named.code === 1 && /unknown screen 'home' \(no screens configured in manifest\.config\.json\)/.test(named.err) && noStack(named), `a named screen with no screens configured: exit 1, named (got ${JSON.stringify(named.err)})`)
}
for (const [label, cfg, want] of [
  ['screens is a list', '{"screens":[{"figma":"x"}]}', /✗ manifest\.config\.json — "screens" must be an object mapping each screen name to \{ "figma": …, "page": … \} \(got a list\) — gen-manifest did not run; no manifest was written/],
  ['screens is a string', '{"screens":"home"}', /"screens" must be an object .*\(got a string\)/],
  ['screens is null', '{"screens":null}', /"screens" must be an object .*\(got null\)/],
  ['a screen is null', '{"screens":{"home":null}}', /✗ manifest\.config\.json — screen "home" must be an object of the form \{ "figma": …, "page": … \} \(got null\) — gen-manifest did not run; no manifest was written/],
  ['top level is null', 'null', /✗ manifest\.config\.json is not a JSON object \(its top level is null\) — gen-manifest did not run; no manifest was written/],
]) {
  const root = tmp('gen-bad')
  put(root, 'manifest.config.json', cfg)
  put(root, '.dna/figma/home.figma.json', JSON.stringify([{ name: 'Sec-Hero', y: 0 }]))
  const r = dna(['gen-manifest'], root)
  expect(r.code === 1 && want.test(r.err) && r.out === '' && noStack(r), `${label}: exit 1, one named line (got ${r.code} ${JSON.stringify(r.err)})`)
  expect(!fs.existsSync(path.join(root, 'manifests')), `${label}: nothing was written`)
}
{
  const root = tmp('gen-json')
  put(root, 'manifest.config.json', BAD)
  const r = dna(['gen-manifest'], root)
  expect(r.code === 1 && noStack(r) && r.out === '', `invalid JSON: exit 1, no stack (got ${r.code})`, () => r.err)
  expect(/^✗ manifest\.config\.json is not valid JSON \(line 1, column 18: .+\) — gen-manifest did not run; no manifest was written\n$/.test(r.err), `…the file, line, column, reason and what did not run (got ${JSON.stringify(r.err)})`)
  expect(detailOf(r.err) === dsDetail, `…the same wording as ds-lint.config.json (${detailOf(r.err)} vs ${dsDetail})`)
  put(root, 'manifest.config.json', '﻿{ "screens": {} }')
  const bom = dna(['gen-manifest'], root)
  expect(bom.code === 0 && /0 manifest\(s\) generated/.test(bom.out), `a BOM file still reads (got ${bom.code} ${JSON.stringify(bom.out)})`)
}
{
  // a valid config: output unchanged
  const root = tmp('gen-valid')
  put(root, 'manifest.config.json', JSON.stringify({ screens: { home: { figma: 'abc', page: 'pages/Home.tsx' } } }))
  put(root, '.dna/figma/home.figma.json', JSON.stringify([{ name: 'Sec-Hero', y: 0 }, { name: 'Sec-Footer Bar', y: 9 }]))
  const r = dna(['gen-manifest'], root)
  expect(r.code === 0 && r.out === `✓ home: [hero · footer-bar] → ${path.join('manifests', 'home.json')}\n\n1 manifest(s) generated.\n` && r.err === '', `valid config: output unchanged (got ${JSON.stringify(r.out)})`)
  expect(JSON.parse(fs.readFileSync(path.join(root, 'manifests/home.json'), 'utf8')).sections.join() === 'hero,footer-bar', 'valid config: the manifest is written')
  const unknown = dna(['gen-manifest', 'nope'], root)
  expect(unknown.code === 1 && unknown.err === "unknown screen 'nope'\n", `an unknown screen keeps its message (got ${JSON.stringify(unknown.err)})`)
  put(root, 'manifest.config.json', JSON.stringify({ screens: {} }))
  const empty = dna(['gen-manifest'], root)
  expect(empty.code === 0 && empty.out === '\n0 manifest(s) generated.\n', `"screens": {} keeps its output (got ${JSON.stringify(empty.out)})`)
}

// ── 2. check:manifest, figma diff, shapes read the same file ─────────────────────────
console.log('\ncheck:manifest, figma diff, shapes')
{
  // the manifest step needs an identity, so give the project one
  const proj = project('manifest-json')
  put(proj, 'manifest.config.json', BAD)
  const r = dna(['check', '--only=manifest'], proj)
  expect(r.code === 1 && noStack(r), `check --only=manifest with invalid JSON: exit 1, no stack (got ${r.code})`, () => r.err + r.out)
  expect(/^✗ check:manifest — manifest\.config\.json is not valid JSON \(line 1, column 18: .+\) — the manifest check did not run\n$/.test(r.err), `…one named line (got ${JSON.stringify(r.err)})`)
  expect(detailOf(r.err) === dsDetail, '…the same wording as ds-lint.config.json')
  put(proj, 'manifest.config.json', '[]')
  const l = dna(['check', '--only=manifest'], proj)
  expect(l.code === 1 && /manifest\.config\.json is not a JSON object \(its top level is a list\) — the manifest check did not run/.test(l.err), `a top level that is a list: named, exit 1 (got ${JSON.stringify(l.err)})`)
  put(proj, 'manifest.config.json', JSON.stringify({ manifestDir: 'manifests' }))
  const ok = dna(['check', '--only=manifest'], proj)
  expect(ok.code === 2 && /manifest was asked for with --only and checked nothing \(no-manifest-dir\)/.test(ok.out) && /nothing to check \(no manifests generated yet/.test(ok.out) && ok.err === '', `a valid config is unchanged, exit 2 since #500 — nothing checked (got ${ok.code} ${JSON.stringify(ok.out)})`)

  // a corrupt generated manifests/<screen>.json: named, that screen not checked, the others are
  put(proj, 'pages/Home.tsx', 'export const Home = () => <main><section data-section="hero" /></main>\n')
  put(proj, 'manifests/home.json', JSON.stringify({ screen: 'home', figma: 'k', page: 'pages/Home.tsx', sections: ['hero'] }))
  const CORRUPT = '{"screen":"about",}'
  put(proj, 'manifests/about.json', CORRUPT)
  const cor = dna(['check', '--only=manifest'], proj)
  let want
  try { JSON.parse(CORRUPT) } catch (e) { const dj = describeJsonError(e, CORRUPT); want = `line ${dj.line}, column ${dj.column}: ${dj.reason}` }
  expect(cor.code === 1 && noStack(cor), `a corrupt manifests/about.json: exit 1, no stack (got ${cor.code})`, () => cor.err + cor.out)
  expect(cor.out.split('\n').includes(`✗ manifests/about.json is not valid JSON (${want}) — this screen was not checked; fix the file or re-run gen-manifest`), `…one line: the file, line, column, reason and what did not run (got ${JSON.stringify(cor.out)})`)
  expect(/✓ home: \[hero\] matches frame \[hero\]/.test(cor.out) && cor.out.includes('✗ check:manifest — 1 screen(s) checked, 1 manifest(s) not read: 0 error(s), 0 warning(s) — structural'), `…the other screen was still checked, and the headline reconciles: one checked, one not read, no error charged to the checked screen (got ${JSON.stringify(cor.out)})`)
  put(proj, 'manifests/about.json', '[]')
  const corl = dna(['check', '--only=manifest'], proj)
  expect(corl.code === 1 && corl.out.includes('✗ manifests/about.json is not a JSON object (its top level is a list) — this screen was not checked'), `a manifest whose top level is a list: named (got ${JSON.stringify(corl.out)})`)
  fs.rmSync(path.join(proj, 'manifests/about.json'))
  const good = dna(['check', '--only=manifest'], proj)
  expect(good.code === 0 && good.out.includes('✓ home: [hero] matches frame [hero]') && good.out.includes('✓ check:manifest — 1 screen(s) checked: 0 error(s), 0 warning(s) — structural'), `valid manifests: unchanged (got ${JSON.stringify(good.out)})`)

  // a manifest that is valid JSON but cannot be checked: named, not a TypeError; counted as not read
  for (const [label, body, line] of [
    ['no page', { screen: 'x', sections: ['hero'] }, '✗ manifests/x.json: "page" is missing — this screen was not checked; add "page" to the screen in manifest.config.json and re-run gen-manifest'],
    ['page a number', { screen: 'x', page: 5, sections: [] }, '✗ manifests/x.json: "page" must be a path string (got a number) — this screen was not checked; fix the file or re-run gen-manifest'],
    ['no sections', { screen: 'x', page: 'pages/Home.tsx' }, '✗ manifests/x.json: "sections" is missing — this screen was not checked; fix the file or re-run gen-manifest'],
    ['sections a string', { screen: 'x', page: 'pages/Home.tsx', sections: 'hero' }, '✗ manifests/x.json: "sections" must be a list of strings (got a string) — this screen was not checked; fix the file or re-run gen-manifest'],
    ['a section a number', { screen: 'x', page: 'pages/Home.tsx', sections: ['hero', 2] }, '✗ manifests/x.json: "sections[1]" must be a string (got a number) — this screen was not checked; fix the file or re-run gen-manifest'],
  ]) {
    put(proj, 'manifests/x.json', JSON.stringify(body))
    const r2 = dna(['check', '--only=manifest'], proj)
    expect(r2.code === 1 && noStack(r2) && r2.out.split('\n').includes(line), `manifest with ${label}: named, exit 1, no stack (got ${r2.code} ${JSON.stringify(r2.out)})`)
    expect(r2.out.includes('✗ check:manifest — 1 screen(s) checked, 1 manifest(s) not read: 0 error(s), 0 warning(s)'), '…and counted as not read')
  }
  fs.rmSync(path.join(proj, 'manifests/x.json'))

  // gen-manifest writes a manifest for a screen with no page, and says check:manifest cannot check it
  const gen = tmp('gen-nopage')
  put(gen, 'manifest.config.json', JSON.stringify({ screens: { home: { figma: 'k', page: 'pages/Home.tsx' }, about: { figma: 'k2' } } }))
  put(gen, '.dna/figma/home.figma.json', JSON.stringify([{ name: 'Sec-Hero', y: 0 }]))
  put(gen, '.dna/figma/about.figma.json', JSON.stringify([{ name: 'Sec-Hero', y: 0 }]))
  const g = dna(['gen-manifest'], gen)
  const NOPAGE = '⚠ about: ' + path.join('manifests', 'about.json') + ' written without a page — check:manifest cannot check it until you add "page" in manifest.config.json'
  expect(g.code === 0 && g.out.split('\n').filter((l) => l === NOPAGE).length === 1 && g.out.includes('2 manifest(s) generated.') && g.err === '', `gen-manifest, a screen with no page: still written, exit 0, one ⚠ line naming it (got ${g.code} ${JSON.stringify(g.out)})`)
  expect(!g.out.split('\n').some((l) => l.startsWith('⚠ home')), '…and none for the screen that has one')
  expect(!('page' in JSON.parse(fs.readFileSync(path.join(gen, 'manifests/about.json'), 'utf8'))), '…the manifest is written as before')

  // figma diff reads `screens` with the same check as gen-manifest
  for (const [label, screens, want2] of [['a string', 'home', 'a string'], ['a number', 3, 'a number'], ['null', null, 'null'], ['a list', ['home'], 'a list']]) {
    const dd = tmp('diff-screens')
    put(dd, 'manifest.config.json', JSON.stringify({ screens }))
    const rd = dna(['figma', 'diff', '--fresh=x'], dd)
    expect(rd.code === 1 && noStack(rd) && rd.out === '' && rd.err === `✗ manifest.config.json — "screens" must be an object mapping each screen name to { "figma": …, "page": … } (got ${want2}) — figma diff did not run; nothing was compared\n`, `figma diff, screens ${label}: named, exit 1 (got ${rd.code} ${JSON.stringify(rd.err)})`)
  }
  const dn = tmp('diff-screens-none')
  put(dn, 'manifest.config.json', '{}')
  const rn = dna(['figma', 'diff', '--fresh=x'], dn)
  expect(rn.code === 2 && /nothing to diff \(no screens configured\)/.test(rn.out), `figma diff, no screens: unchanged, exit 2 since #500 (got ${rn.code} ${JSON.stringify(rn.out)})`)

  const root = tmp('manifest-json')
  put(root, 'manifest.config.json', BAD)
  const d = dna(['figma', 'diff', '--fresh=x'], root)
  expect(d.code === 1 && noStack(d) && /^✗ manifest\.config\.json is not valid JSON \(line 1, column 18: .+\) — figma diff did not run; nothing was compared\n$/.test(d.err), `figma diff: named, exit 1 (got ${d.code} ${JSON.stringify(d.err)})`)
  const s = dna(['shapes'], root)
  expect(s.code === 1 && noStack(s) && /^✗ manifest\.config\.json is not valid JSON \(line 1, column 18: .+\) — shapes did not run\n$/.test(s.err), `shapes: named, exit 1 (got ${s.code} ${JSON.stringify(s.err)})`)
}

// ── 3. check:rendered ────────────────────────────────────────────────────────────────
console.log('\ncheck:rendered')
{
  const root = project('render')
  const cfgFile = 'check-rendered.config.json'
  const wr = (obj) => { put(root, cfgFile, typeof obj === 'string' ? obj : JSON.stringify(obj)); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'cfg') }
  const SCOPE_LINE = '⚠ check:rendered — no "scopePaths" in check-rendered.config.json, read as an empty list: this run starts only when a token source or check-rendered.config.json changed vs HEAD (--audit does not read it).'

  // 3a. invalid JSON
  wr('{"routes":[{"path":"/"}],}')
  const j = dna(['check', '--only=render'], root)
  expect(j.code === 1 && noStack(j), `invalid JSON: exit 1, no stack (got ${j.code})`, () => j.err + j.out)
  expect(/^✗ check:rendered — check-rendered\.config\.json is not valid JSON \(line 1, column 26: .+\) — the render check did not run\n$/.test(j.err), `…the file, line, column, reason and what did not run (got ${JSON.stringify(j.err)})`)
  const ds = project('render-ds')
  put(ds, 'ds-lint.config.json', '{"routes":[{"path":"/"}],}')
  const dsr = dna(['check'], ds)
  expect(detailOf(j.err) === detailOf(dsr.err + dsr.out), `…the same wording as ds-lint.config.json for the same text (${detailOf(j.err)} vs ${detailOf(dsr.err + dsr.out)})`)
  const plain = dna(['check'], root)
  expect(plain.code === 1 && /check:rendered — check-rendered\.config\.json is not valid JSON/.test(plain.err) && noStack(plain), `a plain dna check fails the same way (got ${plain.code})`)

  // 3b. top level that is not an object
  wr('[]')
  const arr = dna(['check', '--only=render'], root)
  expect(arr.code === 1 && /^✗ check:rendered — check-rendered\.config\.json is not a JSON object \(its top level is a list\) — the render check did not run\n$/.test(arr.err), `top level a list: named, exit 1 (got ${arr.code} ${JSON.stringify(arr.err)})`)

  // 3c. scopePaths present but not a list
  for (const [label, v, got] of [['a string', 'app', 'a string'], ['null', null, 'null'], ['an object', { a: 1 }, 'an object'], ['a number', 3, 'a number']]) {
    wr({ scopePaths: v, routes: [] })
    const r = dna(['check', '--only=render'], root)
    expect(r.code === 1 && noStack(r) && r.err === `✗ check:rendered — invalid "scopePaths" in check-rendered.config.json — it must be a list of paths or globs (got ${got}); the render check did not run.\n`, `scopePaths ${label}: named, exit 1 (got ${r.code} ${JSON.stringify(r.err)})`)
  }
  wr({ scopePaths: 'app', routes: [] })
  const aud = dna(['check', '--only=render', '--audit'], root)
  expect(!/scopePaths/.test(aud.err + aud.out) && noStack(aud), `…--audit does not read scopePaths, so it is unchanged (got ${aud.code} ${JSON.stringify(aud.err + aud.out)})`)

  // 3d. scopePaths absent: an empty list, one line says so
  wr({ routes: [] })
  const none = dna(['check', '--only=render'], root)
  expect(none.code === 0 && noStack(none), `no scopePaths: exit 0 (#500: no render code changed is an answer), no stack (got ${none.code})`, () => none.err + none.out)
  expect(none.out.split('\n').filter((l) => l === SCOPE_LINE).length === 1, `…one line says it is read as an empty list and what then starts the run (got ${JSON.stringify(none.out)})`)
  expect(/check:rendered — nothing to check \(no render code changed vs HEAD/.test(none.out), '…and the run goes on to its usual answer')
  put(root, 'app/app.tsx', 'export const A = () => <div className="a" />\n')
  const app = dna(['check', '--only=render'], root)
  expect(app.out.includes(SCOPE_LINE) && /no render code changed vs HEAD/.test(app.out), `…an app file changing starts nothing, which is what the line says (got ${JSON.stringify(app.out)})`)
  put(root, 'styles/a.css', ':root { --space: 12px; }\n.a { padding: var(--space); }\n')
  const tok = dna(['check', '--only=render'], root)
  expect(tok.out.includes(SCOPE_LINE) && !/no render code changed/.test(tok.out), `…a changed token source does start the run (got ${JSON.stringify(tok.out)})`)
  expect(noStack(tok), '…without a stack trace', () => tok.err)
  const audit = dna(['check', '--only=render', '--audit'], root)
  expect(!(audit.out + audit.err).includes('scopePaths') && noStack(audit), `--audit never reads scopePaths, so it prints no such line (got ${JSON.stringify(audit.out)})`)
  git(root, 'checkout', '--', 'styles/a.css')

  // 3e. configs that were fine are unchanged: no extra line
  wr({ scopePaths: ['app'], routes: [] })
  const ok = dna(['check', '--only=render'], root)
  expect(ok.code === 0 && !ok.out.includes('scopePaths') && /nothing to check \(no render code changed vs HEAD/.test(ok.out), `scopePaths listed: no extra line (got ${JSON.stringify(ok.out)})`)
  wr({ scopePaths: [], routes: [] })
  const emptyList = dna(['check', '--only=render'], root)
  expect(emptyList.code === 0 && !emptyList.out.includes('scopePaths'), `scopePaths: [] is the author's choice, so no line (got ${JSON.stringify(emptyList.out)})`)

  // 3f. an entry that is not a path string is named, never dropped without a word
  wr({ scopePaths: ['app', 3, null, ''], routes: [] })
  const IGN = '⚠ check:rendered — 3 "scopePaths" entries in check-rendered.config.json are not a non-empty path string and were ignored: [1] 3, [2] null, [3] "".'
  const quiet = dna(['check', '--only=render'], root)
  expect(quiet.out.split('\n').filter((l) => l === IGN).length === 1 && /no render code changed vs HEAD/.test(quiet.out), `three ignored entries: one ⚠ line naming each by index and value (got ${JSON.stringify(quiet.out)})`)
  put(root, 'app/app.tsx', 'export const C = () => <div className="c" />\n')
  const started = dna(['check', '--only=render'], root)
  expect(started.out.includes(IGN) && !/no render code changed/.test(started.out) && noStack(started), `…and the valid entry ("app") still starts the run when its file changed (got ${JSON.stringify(started.out)})`)
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'app')
  // the lines are in the result's `notices` (what dna_check carries as steps.render.notices); nothing changed, so no browser is reached
  wr({ scopePaths: ['app', 3], routes: [] })
  const res = await runRendered({ root, audit: false })
  expect(res.reason === 'no-changes' && res.notices.length === 1 && res.notices[0].includes('1 "scopePaths" entry') && res.notices[0].includes('[1] 3'), `the ignored-entry line is in the result's notices (got ${JSON.stringify(res.notices)})`)
  wr({ routes: [] })
  const res2 = await runRendered({ root, audit: false })
  expect(res2.notices.length === 1 && res2.notices[0].startsWith('⚠ check:rendered — no "scopePaths"'), `…and so is the empty-list line (got ${JSON.stringify(res2.notices)})`)
  wr({ scopePaths: ['app', { a: 1 }], routes: [] })
  const one = dna(['check', '--only=render'], root)
  expect(one.out.includes('⚠ check:rendered — 1 "scopePaths" entry in check-rendered.config.json is not a non-empty path string and was ignored: [1] {"a":1}.'), `one ignored entry: singular wording (got ${JSON.stringify(one.out)})`)
  wr({ scopePaths: Array.from({ length: 12 }, (_, i) => i), routes: [] })
  const many = dna(['check', '--only=render'], root)
  expect(/12 "scopePaths" entries .* \[9\] 9, and 2 more\./.test(many.out), `twelve ignored entries: ten shown, the rest counted (got ${JSON.stringify(many.out)})`)
  const aud2 = dna(['check', '--only=render', '--audit'], root)
  expect(!(aud2.out + aud2.err).includes('ignored'), '--audit never reads scopePaths, so it names nothing')
  wr({ scopePaths: ['app'], routes: [] })
  expect(!dna(['check', '--only=render'], root).out.includes('ignored'), 'a valid list names nothing')
}

// ── 4. dna_check: a structured step error, the server keeps answering ────────────────
console.log('\ndna_check')
{
  const root = tmp('mcp')
  put(root, 'styles/app.css', ':root { --ink: #14141a; }\n.a { color: var(--ink); }\n')
  await runStart({ yes: true, root })
  const server = { tools: {}, tool(name, _d, _s, handler) { this.tools[name] = handler } }
  checkToolGroup.register(server, async () => ({ root }))
  const call = async () => JSON.parse((await server.tools.dna_check({ audit: true, cwd: root })).content[0].text)

  put(root, 'check-rendered.config.json', '{"routes":[{"path":"/"}],}')
  put(root, 'manifest.config.json', BAD)
  const p = await call()
  expect(p.steps?.render?.status === 'fail' && p.steps.render.reason === 'config-invalid', `render step: fail / config-invalid (got ${JSON.stringify(p.steps?.render)})`)
  expect(/^check-rendered\.config\.json is not valid JSON \(line 1, column 26: .+\) — the render check did not run$/.test(p.steps?.render?.message ?? ''), `…with the file, position, reason and what did not run (got ${JSON.stringify(p.steps?.render?.message)})`)
  expect(p.steps?.manifest?.status === 'fail' && p.steps.manifest.reason === 'config-invalid', `manifest step: fail / config-invalid (got ${JSON.stringify(p.steps?.manifest)})`)
  expect(/^manifest\.config\.json is not valid JSON \(line 1, column 18: .+\) — the manifest check did not run$/.test(p.steps?.manifest?.message ?? ''), `…with the file, position, reason and what did not run (got ${JSON.stringify(p.steps?.manifest?.message)})`)
  expect(p.status === 'fail', `the overall status is fail, never pass (got ${p.status})`)
  expect(p.steps.lint?.status && p.steps.cn?.status, 'lint and cn still ran and are reported')
  expect(!/SyntaxError|\n\s+at /.test(JSON.stringify(p)), 'no stack trace anywhere in the payload')

  put(root, 'check-rendered.config.json', '[1]')
  put(root, 'manifest.config.json', 'null')
  const q = await call() // the same server answers again
  expect(/is not a JSON object \(its top level is a list\)/.test(q.steps?.render?.message ?? '') && /is not a JSON object \(its top level is null\)/.test(q.steps?.manifest?.message ?? ''), `the server answers again, naming the new problem in each (got ${JSON.stringify([q.steps?.render?.message, q.steps?.manifest?.message])})`)

  fs.rmSync(path.join(root, 'check-rendered.config.json')); fs.rmSync(path.join(root, 'manifest.config.json'))
  const ok = await call()
  expect(ok.steps?.render?.reason === 'no-config' && ok.steps?.manifest?.reason === 'no-config' && !('message' in ok.steps.render) && !('message' in ok.steps.manifest), `without the files both steps are no-op / no-config and carry no message (got ${JSON.stringify([ok.steps?.render, ok.steps?.manifest])})`)

  // a corrupt generated manifest reaches the step too
  put(root, 'manifest.config.json', JSON.stringify({ manifestDir: 'manifests' }))
  put(root, 'pages/Home.tsx', 'export const Home = () => <main><section data-section="hero" /></main>\n')
  put(root, 'manifests/home.json', JSON.stringify({ screen: 'home', figma: 'k', page: 'pages/Home.tsx', sections: ['hero'] }))
  put(root, 'manifests/about.json', '{"screen":"about",}')
  const cm = await call()
  expect(cm.steps?.manifest?.status === 'fail' && cm.steps.manifest.reason === 'manifest-invalid' && /^manifests\/about\.json is not valid JSON \(line 1, column 19: .+\) — this screen was not checked$/.test(cm.steps.manifest.message ?? ''), `a corrupt manifests/about.json: steps.manifest is fail / manifest-invalid with the line (got ${JSON.stringify(cm.steps?.manifest)})`)
  expect(cm.status === 'fail' && !/SyntaxError|\n\s+at /.test(JSON.stringify(cm)), 'the overall status is fail and there is no stack trace in the payload')
  expect(cm.steps.manifest.checked === 1 && cm.steps.manifest.notRead === 1 && cm.steps.manifest.errors === 0 && cm.steps.manifest.warnings === 0, `…and carries the same counts as the headline (got ${JSON.stringify(cm.steps.manifest)})`)
  // valid JSON that cannot be checked: the other steps' results survive (it used to reject the whole call)
  put(root, 'manifests/about.json', JSON.stringify({ screen: 'about', figma: 'k' }))
  let nopage = null, threw = null
  try { nopage = await call() } catch (e) { threw = e }
  expect(threw === null && nopage?.steps?.manifest?.status === 'fail' && nopage.steps.manifest.reason === 'manifest-invalid' && nopage.steps.manifest.message === 'manifests/about.json: "page" is missing — this screen was not checked' && nopage.steps.manifest.notRead === 1, `a manifest with no page: dna_check answers, steps.manifest names it (got ${threw?.message ?? JSON.stringify(nopage?.steps?.manifest)})`)
  expect(nopage?.steps?.lint?.status && nopage.steps.cn?.status && nopage.steps.render?.status && Array.isArray(nopage.findings) && nopage.summary, '…and the lint, cn and render results are still in the payload')
  put(root, 'manifests/about.json', JSON.stringify({ screen: 'about', figma: 'k', page: 'pages/Home.tsx', sections: 'hero' }))
  const badSections = await call()
  expect(badSections.steps.manifest.message === 'manifests/about.json: "sections" must be a list of strings (got a string) — this screen was not checked' && badSections.steps.lint?.status, `a manifest whose sections is not a list: the same (got ${JSON.stringify(badSections.steps.manifest.message)})`)

  // the pure mapping, for the scopePaths failure (audit mode never reaches it)
  const step = renderStep({ code: 1, status: 'fail', reason: 'invalid-scope-paths', message: 'invalid "scopePaths" in x', notices: [] })
  expect(step.status === 'fail' && step.reason === 'invalid-scope-paths' && step.message === 'invalid "scopePaths" in x', `invalid scopePaths: renderStep keeps the reason and the message (got ${JSON.stringify(step)})`)
  expect(!('message' in stepFrom({ code: 1, status: 'fail', reason: 'other', message: 'm' })), 'stepFrom itself is unchanged')
}

console.log(failures ? `\n✗ manifest-render-configs: ${failures} failure(s)\n` : '\n✓ manifest-render-configs: all checks passed\n')
process.exit(failures ? 1 : 0)
