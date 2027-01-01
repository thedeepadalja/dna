#!/usr/bin/env node
/**
 * Issue #639 (ADR-0006 "Render targets (#639)") — learned engine: a file that renders video frames or
 * images (imports remotion / @remotion/*, imports ImageResponse from next/og or @vercel/og, is a Next.js
 * metadata image route, or is named by the config's `renderTargets` globs) is not the web UI. Its
 * findings are library-like values (listed, never blocking); its uses still count. In a diff, hook or
 * `--base` run it must have been a render target at the base too.
 *
 *   [unit]    the route names, the glob matcher (and its bounds)
 *   [audit]   each signal; the controls that stay judged (email template, a non-app icon.tsx, another
 *             next/og symbol, a type-only import, a mention in a string or a comment)
 *   [usage]   facts of a render target still count as usage
 *   [diff]    a target at the base stays one; a file the change turns into one (import added, new file,
 *             rename into a route name, a glob added or widened) is judged normally and named
 *   [hook]    the same, staged
 *   [base]    `--base <branch>`: a signal committed earlier on the branch is not believed
 *   [lines]   the closing line and `--json`, escaped names, config problems
 *   [old]     the old engine reads nothing of this
 *   [source]  the matcher reads the base by blob only and builds no regex from a config entry
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runLint } from '../core/index.mjs'
import { routeSignal, globNames, readRenderTargetsConfig } from '../core/render-targets.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(HERE, '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nrender targets: video frames and images are not the web UI (issue #639)')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const git = (root, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' })
const commit = (root, msg) => { git(root, 'add', '-A'); return git(root, 'commit', '-qm', msg) }
const dna = (root, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8' })
async function lint(opts) {
  const log = console.log, err = console.error
  const out = []
  console.log = (...a) => out.push(a.join(' ')); console.error = () => {}
  try { const r = await runLint(opts); r.printed = out.join('\n'); return r } finally { console.log = log; console.error = err }
}
const show = (r) => JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.file}:${f.line} ${f.value}`), renderTargets: r.renderTargets })
const errIn = (r, file) => r.errors.some((e) => e.file === file)
const rtIn = (r, file) => !!r.renderTargets?.library?.some((e) => e.file === file)
const fileIn = (r, file) => r.renderTargets?.files?.find((e) => e.file === file)
const becameIn = (r, file) => r.renderTargets?.becameInChange?.find((e) => e.file === file)

const CONFIG = ['ds-lint', 'config', 'json'].join('.')
// #643 — the fixtures repeat one near miss across many files as their judged signal: pinned to "block": "all" (a frequent near miss blocks), as #658 pinned other suites
const pre643 = (c) => (!c.rules?.['off-system-near-miss'] ? { ...c, rules: { ...(c.rules ?? {}), 'off-system-near-miss': { block: 'all' } } } : c)
const TW = ['tailwind', 'config', 'js'].join('.')
const THEME = "module.exports = { content: ['app/**/*.tsx'], theme: { spacing: { 0: '0px', 1: '4px', 2: '8px', 3: '12px', 4: '16px', 8: '32px' }, fontSize: { xs: '12px', sm: '14px', base: '16px' } } }\n"
const DRIFT = 'export const M = () => (\n  <div>\n    <div className="p-[13px] mt-[7px]">a</div>\n    <div className="gap-[11px] pt-[19px]">b</div>\n  </div>\n)\n'
const REMOTION = "import { AbsoluteFill } from 'remotion'\n"
const OG = "import { ImageResponse } from 'next/og'\n"
const FILL = Array.from({ length: 24 }, (_, i) => `export const filler${i} = ${i}\n`).join('')
const PATHS = ['app', 'scenes', 'lib', 'ui']
async function project({ config = {}, files = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-639-'))
  w(root, TW, THEME)
  if (!('package.json' in files)) w(root, 'package.json', JSON.stringify({ name: 'p', dependencies: { next: '14.0.0' } }))
  for (let i = 0; i < 6; i++) w(root, `app/p${i}.tsx`, `export const P${i} = () => <div className="p-4 px-2 py-1 text-sm gap-2">x</div>\n`)
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  w(root, CONFIG, JSON.stringify(pre643({ engine: 'learned', includePaths: PATHS, tokenSources: [TW], ...config })))
  git(root, 'init', '-q', '-b', 'main')
  dna(root, 'start', '--yes')
  commit(root, 'init')
  return root
}
const setConfig = (root, patch) => { const c = JSON.parse(fs.readFileSync(path.join(root, CONFIG), 'utf8')); w(root, CONFIG, JSON.stringify({ ...c, ...patch })) }

// ── unit ─────────────────────────────────────────────────────────────────────────────────────
{
  const r = (f) => routeSignal(f, () => true) // a project that depends on next
  expect(['app/opengraph-image.tsx', 'app/twitter-image.tsx', 'app/icon.tsx', 'app/apple-icon.tsx', 'src/app/blog/opengraph-image.jpg', 'apps/web/app/[slug]/opengraph-image.tsx', 'app/(g)/icon1.tsx', 'app/a/apple-icon.png'].every((f) => r(f) === 'metadata image route'), '[unit] the four route names, any folder below app/, src/app, apps/x/app, a number after the name, any extension') // generic-ok: fixture paths of Next.js route names and a glob example, not a consumer path
  expect(r('lib/icon.tsx') === null && r('components/icon.tsx') === null && r('icon.tsx') === null && r('app') === null, '[unit] a file named icon outside an app/ folder is not a route')
  expect(r('app/_components/icon.tsx') === null && r('app/a/_private/opengraph-image.tsx') === null, '[unit] a private folder (_x) below app/ is not a route')
  expect(r('app/ui/public/icon.tsx') === null && r('app/components/opengraph-image.tsx') === null && r('src/app/lib/icon.tsx') === null && r('app/blog/hooks/icon.tsx') === null, '[unit] a non-route folder (components, ui, lib, utils, hooks, helpers, public) below app/ holds components, not routes') // generic-ok: fixture paths of Next.js route names and a glob example, not a consumer path
  expect(routeSignal('app/icon.tsx') === null && routeSignal('app/icon.tsx', () => false) === null, '[unit] without a next project there is no route')
  expect(r('app/icons.tsx') === null && r('app/icon-button.tsx') === null && r('app/my-icon.tsx') === null && r('app/page.tsx') === null && r('app/icon') === null && r('app/.icon.tsx') === null, '[unit] other names are not routes')
  const g = (p, f) => globNames(p, f)
  expect(g('registry/remocn*/**', 'registry/remocn-ui/a/b.tsx') && g('registry/remocn*/**', 'registry/remocn/x.tsx') && !g('registry/remocn*/**', 'registry/other/x.tsx') && !g('registry/remocn*/**', 'src/registry/remocn/x.tsx'), '[unit] a folder wildcard and **') // generic-ok: fixture paths of Next.js route names and a glob example, not a consumer path
  expect(g('scenes', 'scenes/a/b.tsx') && g('scenes/a.tsx', 'scenes/a.tsx') && !g('scenes/a.tsx', 'scenes/b.tsx') && g('**/video/*.tsx', 'x/y/video/a.tsx') && !g('**/video/*.tsx', 'x/y/video/z/a.tsx') && g('s?enes/**', 'scenes/a.ts') && !g('scenes/*.tsx', 'scenes/a/b.tsx'), '[unit] a folder names everything below it; ?; * stays in one folder')
  const bad = readRenderTargetsConfig({ renderTargets: ['ok/**', '', 7, '../x', '/abs', 'a/{b,c}', '!n', 'a/[b]'] })
  expect(bad.globs.join() === 'ok/**' && bad.problems.length === 7, '[unit] entries that are not globs are named and ignored', bad.problems.join('\n'))
  expect(readRenderTargetsConfig({ renderTargets: 'scenes' }).problems.length === 1 && readRenderTargetsConfig({}).problems.length === 0 && readRenderTargetsConfig({ renderTargets: ['./a\\b/'] }).globs[0] === 'a/b', '[unit] not a list is named; none is none; ./ and \\ are normalised')
  const t0 = Date.now()
  const long = Array.from({ length: 60 }, () => 'a').join('/')
  expect(!g(`${'**/'.repeat(30)}z`, long) && !g(`${'*a*'.repeat(200)}b`, 'a'.repeat(5000)) && Date.now() - t0 < 1000, '[unit] a pile of ** and * over a long path does not blow up', `${Date.now() - t0} ms`)
}

// ── audit: each signal, each control ──────────────────────────────────────────────────────────
{
  const files = {
    'app/video/Comp.tsx': REMOTION + DRIFT,
    'app/video/Player.tsx': "import { Player } from '@remotion/player'\n" + DRIFT,
    'app/video/Sub.tsx': "import { x } from 'remotion/no-react'\n" + DRIFT,
    'app/social/card.tsx': OG + DRIFT,
    'app/social/alias.tsx': "import { ImageResponse as IR, other } from 'next/og'\n" + DRIFT,
    'app/social/vercel.tsx': "import { ImageResponse } from '@vercel/og'\n" + DRIFT,
    'app/opengraph-image.tsx': DRIFT,
    'app/twitter-image.tsx': DRIFT,
    'app/icon.tsx': DRIFT,
    'app/apple-icon.tsx': DRIFT,
    'scenes/glob.tsx': DRIFT,
    // controls: judged as before
    'app/email/Template.tsx': "import { Html } from '@react-email/components'\n" + DRIFT,
    'lib/icon.tsx': DRIFT,
    'app/_parts/icon.tsx': DRIFT,
    'app/social/other.tsx': "import { somethingElse } from 'next/og'\n" + DRIFT,
    'app/social/typeonly.tsx': "import type { ImageResponse } from 'next/og'\n" + DRIFT,
    'app/social/typeonly2.tsx': "import { type ImageResponse } from 'next/og'\n" + DRIFT,
    'app/social/ns.tsx': "import * as og from 'next/og'\n" + DRIFT,
    'app/social/string.tsx': "export const n = 'remotion'\nexport const m = \"import { ImageResponse } from 'next/og'\"\n" + DRIFT,
    'app/social/comment.tsx': "// import { AbsoluteFill } from 'remotion'\n" + DRIFT,
    'app/social/similar.tsx': "import { x } from 'remotion-extras'\nimport { y } from '@remotionx/y'\n" + DRIFT,
    'app/plain.tsx': DRIFT,
    'app/ui/public/icon.tsx': DRIFT, // the Remix control: a component under app/, in a folder that is no route
  }
  const root = await project({ config: { renderTargets: ['scenes/**'] }, files })
  const a = await lint({ root, audit: true })
  const should = ['app/video/Comp.tsx', 'app/video/Player.tsx', 'app/video/Sub.tsx', 'app/social/card.tsx', 'app/social/alias.tsx', 'app/social/vercel.tsx', 'app/opengraph-image.tsx', 'app/twitter-image.tsx', 'app/icon.tsx', 'app/apple-icon.tsx', 'scenes/glob.tsx']
  const control = ['app/email/Template.tsx', 'lib/icon.tsx', 'app/_parts/icon.tsx', 'app/social/other.tsx', 'app/social/typeonly.tsx', 'app/social/typeonly2.tsx', 'app/social/ns.tsx', 'app/social/string.tsx', 'app/social/comment.tsx', 'app/social/similar.tsx', 'app/plain.tsx', 'app/ui/public/icon.tsx']
  for (const f of should) expect(rtIn(a, f) && !errIn(a, f) && fileIn(a, f)?.findings > 0, `[audit] ${f}: a render target, its findings are library values`, show(a).slice(0, 400))
  for (const f of control) expect(!fileIn(a, f) && errIn(a, f), `[audit] ${f}: still judged`)
  expect(fileIn(a, 'app/video/Comp.tsx').why.join() === 'imports remotion' && fileIn(a, 'app/social/card.tsx').why.join() === 'imports ImageResponse from next/og' && fileIn(a, 'app/icon.tsx').why.join() === 'metadata image route' && /glob "scenes\/\*\*"/.test(fileIn(a, 'scenes/glob.tsx').why.join()), '[audit] each file says why')
  expect(a.renderTargets.files.length === should.length && a.renderTargets.findings === a.renderTargets.library.length && a.renderTargets.becameInChange.length === 0, '[audit] file count, finding count, nothing "became" in an audit')
  expect(/\d+ library value\(s\) \(render targets: 11 file\(s\)\)/.test(a.printed) && /render targets \(#639\): 11 file\(s\)/.test(a.printed) && /finding\(s\) not judged, never blocking/.test(a.printed), '[lines] headline and ℹ line name the file count and the finding count', a.printed.split('\n').slice(-8).join('\n'))
  const j = dna(root, 'check', '--only=lint', '--audit', '--json')
  let jd = null
  try { jd = JSON.parse(j.stdout) } catch { /* named below */ }
  expect(jd?.renderTargets?.files?.length === 11 && jd.renderTargets.findings > 0 && Array.isArray(jd.renderTargets.becameInChange), '[lines] `dna check --json` carries `renderTargets: { files, findings, becameInChange }`', j.stdout.slice(0, 300))
  // the findings are not in the summary
  expect(!jd.findings.some((f) => should.includes(f.file)), '[audit] a render target\'s findings are not in the findings list or summary', JSON.stringify(jd.summary))
}

// ── next only: a Remix or Vite project has an app/ folder and no metadata routes ───────────────────
{
  const files = { 'app/icon.tsx': DRIFT, 'app/opengraph-image.tsx': DRIFT, 'app/ui/icon.tsx': DRIFT, 'app/video/Comp.tsx': REMOTION + DRIFT }
  const remix = await project({ files: { ...files, 'package.json': JSON.stringify({ name: 'r', dependencies: { '@remix-run/react': '2.0.0' } }) } })
  const a = await lint({ root: remix, audit: true })
  expect(errIn(a, 'app/icon.tsx') && errIn(a, 'app/opengraph-image.tsx') && errIn(a, 'app/ui/icon.tsx') && !fileIn(a, 'app/icon.tsx') && rtIn(a, 'app/video/Comp.tsx'), '[next] without `next` in package.json an app/icon.tsx is a component, judged normally; the remotion import still counts', show(a).slice(0, 400))
  const dev = await project({ files: { ...files, 'package.json': JSON.stringify({ name: 'n', devDependencies: { next: '14.0.0' } }) } })
  const b = await lint({ root: dev, audit: true })
  expect(rtIn(b, 'app/icon.tsx') && rtIn(b, 'app/opengraph-image.tsx') && errIn(b, 'app/ui/icon.tsx'), '[next] `next` in devDependencies is a next project; app/ui/icon.tsx is still no route', show(b).slice(0, 400))
  const mono = await project({ files: { 'package.json': JSON.stringify({ name: 'root' }), 'apps/web/package.json': JSON.stringify({ dependencies: { next: '14.0.0' } }), 'apps/web/app/icon.tsx': DRIFT, 'apps/site/package.json': JSON.stringify({ dependencies: {} }), 'apps/site/app/icon.tsx': DRIFT }, config: { includePaths: [...PATHS, 'apps'] } })
  const c = await lint({ root: mono, audit: true })
  expect(rtIn(c, 'apps/web/app/icon.tsx') && errIn(c, 'apps/site/app/icon.tsx'), '[next] in a monorepo the nearest package.json of the file with `next` decides', show(c).slice(0, 400))
}

// ── the nearest package.json decides alone; type-only remotion imports ──────────────────────────
{
  const files = { 'package.json': JSON.stringify({ name: 'root', devDependencies: { next: '14.0.0' } }), 'apps/remix/package.json': JSON.stringify({ name: 'remix', dependencies: { '@remix-run/react': '2.0.0' } }), 'apps/remix/app/icon.tsx': DRIFT, 'apps/web/app/icon.tsx': DRIFT }
  const root = await project({ files, config: { includePaths: [...PATHS, 'apps'] } })
  const a = await lint({ root, audit: true })
  expect(errIn(a, 'apps/remix/app/icon.tsx') && !fileIn(a, 'apps/remix/app/icon.tsx') && rtIn(a, 'apps/web/app/icon.tsx'), '[next] the root lists next, the nested app\'s own package.json does not: its app/icon.tsx is no route (the nearest package.json decides alone); a folder without one takes the root\'s', show(a).slice(0, 400))
}
{
  const files = {
    'app/video/TypeNamed.tsx': "import { type AbsoluteFill } from 'remotion'\n" + DRIFT,
    'app/video/TypeNamed2.tsx': "import { type A, type B } from '@remotion/player'\n" + DRIFT,
    'app/video/TypeAll.tsx': "import type { AbsoluteFill } from 'remotion'\n" + DRIFT,
    'app/video/TypeExport.tsx': "export { type X } from 'remotion'\n" + DRIFT,
    'app/video/TypeExport2.tsx': "export type { X } from 'remotion'\n" + DRIFT,
    'app/video/Mixed.tsx': "import { type A, AbsoluteFill } from 'remotion'\n" + DRIFT,
    'app/video/MixedExport.tsx': "export { type X, Y } from 'remotion'\n" + DRIFT,
    'app/video/DefaultAndType.tsx': "import R, { type A } from 'remotion'\n" + DRIFT,
  }
  const root = await project({ files })
  const a = await lint({ root, audit: true })
  for (const f of ['app/video/TypeNamed.tsx', 'app/video/TypeNamed2.tsx', 'app/video/TypeAll.tsx', 'app/video/TypeExport.tsx', 'app/video/TypeExport2.tsx']) expect(!fileIn(a, f) && errIn(a, f), `[audit] ${f}: a remotion import or re-export whose every name is type-only is no import — still judged`, show(a).slice(0, 300))
  for (const f of ['app/video/Mixed.tsx', 'app/video/MixedExport.tsx', 'app/video/DefaultAndType.tsx']) expect(rtIn(a, f) && !errIn(a, f), `[audit] ${f}: a mixed list (a value name beside a type) still counts`, show(a).slice(0, 300))
}

// ── diff and hook: `next` added by the change does not make an existing file a route ─────────────
{
  const remixPkg = JSON.stringify({ name: 'r', dependencies: { '@remix-run/react': '2.0.0' } })
  const root = await project({ files: { 'package.json': remixPkg, 'app/dashboard/icon.tsx': 'export const I = 1\n' + FILL } })
  const withDrift = () => w(root, 'app/dashboard/icon.tsx', 'export const I = 1\n' + FILL + DRIFT)
  // control: drift alone, no next anywhere: judged
  withDrift()
  const c0 = await lint({ root, base: 'HEAD' })
  expect(c0.code === 1 && errIn(c0, 'app/dashboard/icon.tsx') && !c0.renderTargets, '[diff] control: an existing app/dashboard/icon.tsx in a Remix project, drift added: judged', show(c0))
  // 1. the change adds next to the root package.json
  w(root, 'package.json', JSON.stringify({ name: 'r', dependencies: { '@remix-run/react': '2.0.0', next: '14.0.0' } }))
  const d1 = await lint({ root, base: 'HEAD' })
  expect(d1.code === 1 && errIn(d1, 'app/dashboard/icon.tsx') && !rtIn(d1, 'app/dashboard/icon.tsx') && /did not depend on next at the base/.test(becameIn(d1, 'app/dashboard/icon.tsx')?.reason ?? ''), '[diff] `next` added to the root package.json by the change: the existing route file is judged from the base (not next), and named', show(d1))
  expect(/became a render target in this change — judged normally until it is committed: app\/dashboard\/icon\.tsx \(metadata image route; the project did not depend on next at the base\)/.test(d1.printed), '[lines] the ℹ line names it like the other became-in-change files', d1.printed.split('\n').slice(-6).join('\n'))
  git(root, 'add', '-A')
  const h1 = await lint({ root, base: 'HEAD', staged: true })
  expect(h1.code === 1 && errIn(h1, 'app/dashboard/icon.tsx') && becameIn(h1, 'app/dashboard/icon.tsx'), '[hook] the same, staged', show(h1))
  git(root, 'reset', '-q', '--hard'); git(root, 'clean', '-fdq')
  // 2. the change adds a nested package.json with next (devDependencies)
  withDrift()
  w(root, 'app/dashboard/package.json', JSON.stringify({ name: 'd', devDependencies: { next: '14.0.0' } }))
  const d2 = await lint({ root, base: 'HEAD' })
  expect(d2.code === 1 && errIn(d2, 'app/dashboard/icon.tsx') && becameIn(d2, 'app/dashboard/icon.tsx'), '[diff] a new nested package.json with next: the existing route file is judged from the base, and named', show(d2))
  git(root, 'add', '-A')
  const h2 = await lint({ root, base: 'HEAD', staged: true })
  expect(h2.code === 1 && errIn(h2, 'app/dashboard/icon.tsx') && becameIn(h2, 'app/dashboard/icon.tsx'), '[hook] the same, staged', show(h2))
  git(root, 'reset', '-q', '--hard'); git(root, 'clean', '-fdq')
  // 3. an ADDED route file keeps its head status (founder decision): next added with it, the new file is a route
  w(root, 'package.json', JSON.stringify({ name: 'r', dependencies: { next: '14.0.0' } }))
  w(root, 'app/fresh/opengraph-image.tsx', DRIFT)
  const d3 = await lint({ root, base: 'HEAD' })
  expect(rtIn(d3, 'app/fresh/opengraph-image.tsx') && !errIn(d3, 'app/fresh/opengraph-image.tsx'), '[diff] a file the change ADDS keeps its head status (next in the head package.json)', show(d3))
  git(root, 'reset', '-q', '--hard'); git(root, 'clean', '-fdq')
  // 3b. the base's nearest package.json decides alone too: the root listed next at the base, the nested app's own did not; the change adds it
  const mroot = await project({ files: { 'package.json': JSON.stringify({ name: 'root', devDependencies: { next: '14.0.0' } }), 'apps/remix/package.json': remixPkg, 'apps/remix/app/icon.tsx': 'export const I = 1\n' + FILL }, config: { includePaths: [...PATHS, 'apps'] } })
  w(mroot, 'apps/remix/package.json', JSON.stringify({ name: 'r', dependencies: { '@remix-run/react': '2.0.0', next: '14.0.0' } }))
  w(mroot, 'apps/remix/app/icon.tsx', 'export const I = 1\n' + FILL + DRIFT)
  const d3m = await lint({ root: mroot, base: 'HEAD' })
  expect(d3m.code === 1 && errIn(d3m, 'apps/remix/app/icon.tsx') && becameIn(d3m, 'apps/remix/app/icon.tsx'), '[diff] at the base the nested app\'s own package.json (no next) decided, not the root\'s: next added to it by the change is judged normally', show(d3m))
  git(mroot, 'add', '-A')
  const h3m = await lint({ root: mroot, base: 'HEAD', staged: true })
  expect(h3m.code === 1 && errIn(h3m, 'apps/remix/app/icon.tsx') && becameIn(h3m, 'apps/remix/app/icon.tsx'), '[hook] the same, staged', show(h3m))
  // 4. next at the base in the nearest package.json: the existing route stays a target
  const nroot = await project({ files: { 'app/dashboard/icon.tsx': 'export const I = 1\n' + FILL } })
  w(nroot, 'app/dashboard/icon.tsx', 'export const I = 1\n' + FILL + DRIFT)
  const d4 = await lint({ root: nroot, base: 'HEAD' })
  expect(d4.code === 0 && rtIn(d4, 'app/dashboard/icon.tsx') && !d4.renderTargets.becameInChange.length, '[diff] next at the base: the existing route file stays a render target', show(d4))
}

// ── usage: the facts of a render target still count ───────────────────────────────────────────
{
  const lone = { 'app/plain.tsx': 'export const A = () => <div className="p-[22px]">a</div>\n' }
  const rootA = await project({ files: lone })
  const alone = await lint({ root: rootA, audit: true })
  const many = {}
  for (let i = 0; i < 12; i++) many[`scenes/s${i}.tsx`] = REMOTION + 'export const S = () => <div className="p-[22px] mt-2 gap-2 px-2 py-1">s</div>\n'
  const rootB = await project({ config: { renderTargets: ['scenes/**'] }, files: { ...lone, ...many } })
  const withRt = await lint({ root: rootB, audit: true })
  const manyPlain = {}
  for (let i = 0; i < 12; i++) manyPlain[`scenes/s${i}.tsx`] = 'export const S = () => <div className="p-[22px] mt-2 gap-2 px-2 py-1">s</div>\n'
  const rootC = await project({ files: { ...lone, ...manyPlain } })
  const asPlain = await lint({ root: rootC, audit: true })
  // the same 12 scenes, once as render targets (not judged), once as plain files (judged): the plain file's verdict is the same
  expect(withRt.renderTargets?.files?.length === 12 && withRt.renderTargets.findings > 0 && !asPlain.renderTargets && asPlain.errors.some((f) => f.file === 'scenes/s0.tsx') || asPlain.warnings.some((f) => f.file === 'scenes/s0.tsx'), '[usage] 12 render targets in a run (control: the same files without the import are judged)', show(withRt).slice(0, 300))
  expect(errIn(alone, 'app/plain.tsx') || alone.warnings.some((f) => f.file === 'app/plain.tsx'), '[usage] control: a lone off-system value is a finding', show(alone))
  const plainSev = (r) => [...r.errors, ...r.warnings].filter((f) => f.file === 'app/plain.tsx').map((f) => `${f.rule}:${f.value}`).join('|')
  expect(plainSev(withRt) === plainSev(asPlain) && plainSev(withRt) !== plainSev(alone), '[usage] the plain file is judged exactly as when the same files are judged normally (the render targets\' facts count as usage)', `${plainSev(withRt)}\n${plainSev(asPlain)}\n${plainSev(alone)}`)
}

// ── diff and hook: a target at the base stays one; the change cannot make one ──────────────────
{
  const root = await project({ files: { 'app/video/Comp.tsx': REMOTION + 'export const C = 1\n' + FILL, 'app/ui/Plain.tsx': 'export const P = 1\n', 'app/ui/Other.tsx': 'export const O = 1\n' + FILL, 'app/ui/Gone.tsx': REMOTION + 'export const G = 1\n' } })
  // 1. the import is at the base: the values the change adds are library
  w(root, 'app/video/Comp.tsx', REMOTION + 'export const C = 1\n' + FILL + DRIFT)
  const d1 = await lint({ root, base: 'HEAD' })
  expect(d1.code === 0 && rtIn(d1, 'app/video/Comp.tsx') && !errIn(d1, 'app/video/Comp.tsx') && d1.renderTargets.becameInChange.length === 0, '[diff] an import already at the base: the values the change adds are library', show(d1))
  git(root, 'add', '-A')
  const h1 = await lint({ root, base: 'HEAD', staged: true })
  expect(h1.code === 0 && rtIn(h1, 'app/video/Comp.tsx'), '[hook] the same, staged', show(h1))
  commit(root, 'regen')
  // 2. the change adds the import to a file that had none: judged normally, and named
  w(root, 'app/ui/Plain.tsx', REMOTION + DRIFT)
  const d2 = await lint({ root, base: 'HEAD' })
  expect(d2.code === 1 && errIn(d2, 'app/ui/Plain.tsx') && !d2.renderTargets.files.length && /not a render target/.test(becameIn(d2, 'app/ui/Plain.tsx')?.reason ?? ''), '[diff] an import added in the change: judged normally, named with why', show(d2))
  expect(/became a render target in this change — judged normally until it is committed: app\/ui\/Plain\.tsx \(imports remotion; the base version was not a render target\)/.test(d2.printed), '[lines] the ℹ line says "became a render target in this change — judged normally until it is committed"', d2.printed.split('\n').slice(-6).join('\n'))
  git(root, 'add', '-A')
  const h2 = await lint({ root, base: 'HEAD', staged: true })
  expect(h2.code === 1 && errIn(h2, 'app/ui/Plain.tsx') && becameIn(h2, 'app/ui/Plain.tsx'), '[hook] an import added in the staged change: judged normally', show(h2))
  git(root, 'reset', '-q', '--hard')
  // 3. a new file
  w(root, 'app/ui/New.tsx', OG + DRIFT)
  const d3 = await lint({ root, base: 'HEAD' })
  expect(d3.code === 0 && rtIn(d3, 'app/ui/New.tsx') && !errIn(d3, 'app/ui/New.tsx') && !d3.renderTargets.becameInChange.length, '[diff] a file the change ADDS with an import: it was never web UI, the import decides (library)', show(d3))
  git(root, 'reset', '-q', '--hard'); git(root, 'clean', '-fdq')
  w(root, 'app/new-og/opengraph-image.tsx', DRIFT)
  const d3b = await lint({ root, base: 'HEAD' })
  expect(d3b.code === 0 && rtIn(d3b, 'app/new-og/opengraph-image.tsx') && !errIn(d3b, 'app/new-og/opengraph-image.tsx'), '[diff] a file the change ADDS at a route name: library', show(d3b))
  w(root, 'app/ui/New.tsx', OG + DRIFT)
  git(root, 'add', '-A')
  const h3 = await lint({ root, base: 'HEAD', staged: true })
  expect(h3.code === 0 && rtIn(h3, 'app/ui/New.tsx') && rtIn(h3, 'app/new-og/opengraph-image.tsx'), '[hook] new staged files with a signal: library', show(h3))
  git(root, 'reset', '-q', '--hard'); git(root, 'clean', '-fdq')
  // 4. a rename into a route name
  fs.mkdirSync(path.join(root, 'app/ogcard'), { recursive: true })
  git(root, 'mv', 'app/ui/Other.tsx', 'app/ogcard/opengraph-image.tsx')
  w(root, 'app/ogcard/opengraph-image.tsx', 'export const O = 1\n' + FILL + DRIFT)
  git(root, 'add', '-A')
  const h4 = await lint({ root, base: 'HEAD', staged: true })
  expect(h4.code === 1 && errIn(h4, 'app/ogcard/opengraph-image.tsx') && becameIn(h4, 'app/ogcard/opengraph-image.tsx'), '[hook] a rename into a route name: judged normally (its base path was no route)', show(h4))
  git(root, 'reset', '-q', '--hard')
  // 5. a rename of a render target keeps its status (the base path is read)
  git(root, 'mv', 'app/video/Comp.tsx', 'app/video/Comp2.tsx')
  w(root, 'app/video/Comp2.tsx', REMOTION + 'export const C = 1\n' + FILL + DRIFT + DRIFT.replace(/13px/g, '23px').replace('const M', 'const M2'))
  git(root, 'add', '-A')
  const h5 = await lint({ root, base: 'HEAD', staged: true })
  expect(h5.code === 0 && rtIn(h5, 'app/video/Comp2.tsx') && !h5.renderTargets.becameInChange.length, '[hook] a renamed render target keeps its status', show(h5))
  git(root, 'reset', '-q', '--hard')
  // 6. the change removes the import: judged normally, not named
  w(root, 'app/ui/Gone.tsx', 'export const G = 1\n' + DRIFT)
  const d6 = await lint({ root, base: 'HEAD' })
  expect(d6.code === 1 && errIn(d6, 'app/ui/Gone.tsx') && !d6.renderTargets, '[diff] an import the change removes: the file is judged normally', show(d6))
  git(root, 'reset', '-q', '--hard')
  // 7. the first commit has no base: everything staged is judged
  const first = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-639-first-'))
  w(first, TW, THEME)
  for (let i = 0; i < 6; i++) w(first, `app/p${i}.tsx`, `export const P${i} = () => <div className="p-4 px-2 py-1 text-sm gap-2">x</div>\n`)
  w(first, 'app/video/Comp.tsx', REMOTION + DRIFT)
  w(first, CONFIG, JSON.stringify({ engine: 'learned', includePaths: PATHS, tokenSources: [TW] }))
  git(first, 'init', '-q', '-b', 'main')
  dna(first, 'start', '--yes')
  git(first, 'add', '-A')
  const h7 = await lint({ root: first, base: 'HEAD', staged: true })
  expect(h7.code === 0 && rtIn(h7, 'app/video/Comp.tsx') && !errIn(h7, 'app/video/Comp.tsx'), '[hook] the first commit (every file is new): the import decides', show(h7))
}

// ── the config glob: added or widened by the change ───────────────────────────────────────────
{
  const root = await project({ config: { renderTargets: ['scenes/a/**'] }, files: { 'scenes/a/x.tsx': 'export const X = 1\n', 'scenes/b/y.tsx': 'export const Y = 1\n', 'ui/z.tsx': 'export const Z = 1\n' } })
  // base glob: a change in a file it names is library
  w(root, 'scenes/a/x.tsx', 'export const X = 1\n' + DRIFT)
  const d1 = await lint({ root, base: 'HEAD' })
  expect(d1.code === 0 && rtIn(d1, 'scenes/a/x.tsx') && /glob "scenes\/a\/\*\*"/.test(fileIn(d1, 'scenes/a/x.tsx').why.join()), '[diff] a glob already in the base config: the file is a render target', show(d1))
  commit(root, 'x')
  // the change widens the glob and adds drift in the newly named file: judged normally
  setConfig(root, { renderTargets: ['scenes/**'] })
  w(root, 'scenes/b/y.tsx', 'export const Y = 1\n' + DRIFT)
  w(root, 'scenes/a/x.tsx', 'export const X = 1\n' + DRIFT.replace(/13px/g, '14px'))
  const d2 = await lint({ root, base: 'HEAD' })
  expect(d2.code === 1 && errIn(d2, 'scenes/b/y.tsx') && becameIn(d2, 'scenes/b/y.tsx') && rtIn(d2, 'scenes/a/x.tsx') && !errIn(d2, 'scenes/a/x.tsx'), '[diff] a widened glob: the newly named file is judged normally and named; the old one stays a target', show(d2))
  git(root, 'add', '-A')
  const h2 = await lint({ root, base: 'HEAD', staged: true })
  expect(h2.code === 1 && errIn(h2, 'scenes/b/y.tsx') && rtIn(h2, 'scenes/a/x.tsx'), '[hook] the same, staged', show(h2))
  git(root, 'reset', '-q', '--hard')
  // the change adds a glob to a config that had none of that path
  setConfig(root, { renderTargets: ['scenes/a/**', 'ui/**'] })
  w(root, 'ui/z.tsx', 'export const Z = 1\n' + DRIFT)
  const d3 = await lint({ root, base: 'HEAD' })
  expect(d3.code === 1 && errIn(d3, 'ui/z.tsx') && becameIn(d3, 'ui/z.tsx'), '[diff] a glob the change adds: the file it names is judged normally', show(d3))
  const a3 = await lint({ root, audit: true })
  expect(a3.code === 0 && rtIn(a3, 'ui/z.tsx') && !errIn(a3, 'ui/z.tsx'), '[audit] the same glob in an audit (no base): a render target', show(a3))
  git(root, 'reset', '-q', '--hard')
  // a NEW file that only a glob the change adds names: judged normally; one the base glob names: library
  setConfig(root, { renderTargets: ['scenes/a/**', 'ui/**'] })
  w(root, 'ui/brand-new.tsx', DRIFT)
  w(root, 'scenes/a/brand-new.tsx', DRIFT)
  const d3n = await lint({ root, base: 'HEAD' })
  expect(errIn(d3n, 'ui/brand-new.tsx') && becameIn(d3n, 'ui/brand-new.tsx') && rtIn(d3n, 'scenes/a/brand-new.tsx'), '[diff] a new file named only by a glob the change adds is judged normally; one a base glob names is library', show(d3n))
  git(root, 'reset', '-q', '--hard'); git(root, 'clean', '-fdq')
  // a config the base did not have at all
  const root2 = await project({ files: { 'scenes/a/x.tsx': 'export const X = 1\n' } })
  setConfig(root2, { renderTargets: ['scenes/**'] })
  w(root2, 'scenes/a/x.tsx', 'export const X = 1\n' + DRIFT)
  const d4 = await lint({ root: root2, base: 'HEAD' })
  expect(d4.code === 1 && errIn(d4, 'scenes/a/x.tsx') && becameIn(d4, 'scenes/a/x.tsx'), '[diff] the base config had no renderTargets: the glob is new in this change', show(d4))
  // a base config that is not JSON is never run: the glob is believed nowhere
  const root3 = await project({ config: { renderTargets: ['scenes/**'] }, files: { 'scenes/a/x.tsx': 'export const X = 1\n' } })
  w(root3, CONFIG, '{ not json')
  commit(root3, 'break config')
  w(root3, CONFIG, JSON.stringify({ engine: 'learned', includePaths: PATHS, tokenSources: [TW], renderTargets: ['scenes/**'] }))
  w(root3, 'scenes/a/x.tsx', 'export const X = 1\n' + DRIFT)
  const d5 = await lint({ root: root3, base: 'HEAD' })
  expect(d5.code === 1 && errIn(d5, 'scenes/a/x.tsx') && /could not be read/.test(becameIn(d5, 'scenes/a/x.tsx')?.reason ?? ''), '[diff] a base config that is not JSON: the glob is not believed, and the line says why', show(d5))
}

// ── --base: a signal committed earlier on the branch is not believed ───────────────────────────
{
  const root = await project({ files: { 'app/ui/Plain.tsx': 'export const P = 1\n' } })
  git(root, 'checkout', '-q', '-b', 'feature')
  w(root, 'app/ui/Plain.tsx', REMOTION + 'export const P = 1\n')
  commit(root, 'add import')
  w(root, 'app/ui/Plain.tsx', REMOTION + 'export const P = 1\n' + DRIFT)
  const vsHead = await lint({ root, base: 'HEAD' })
  const vsMain = await lint({ root, base: 'main' })
  expect(vsMain.code === 1 && errIn(vsMain, 'app/ui/Plain.tsx') && becameIn(vsMain, 'app/ui/Plain.tsx'), '[base] `--base main`: the import the branch added is judged normally', show(vsMain))
  expect(vsHead.code === 0 && rtIn(vsHead, 'app/ui/Plain.tsx'), '[base] against HEAD the import is already committed: the accepted route, run the PR gate with --base', show(vsHead))
}

// ── ignore comments, escaping, config problems, the old engine ─────────────────────────────────
{
  const root = await project({ files: { 'app/video/Comp.tsx': REMOTION + 'export const C = 1\n' } })
  w(root, 'app/video/Comp.tsx', REMOTION + 'export const C = 1\n' + DRIFT.replace('    <div className="p-[13px] mt-[7px]">a</div>', '    {/* ds-lint-ignore-next-line off-system-near-miss -- kept */}\n    <div className="p-[13px] mt-[7px]">a</div>'))
  const d = await lint({ root, base: 'HEAD' })
  let log = []
  try { log = fs.readFileSync(path.join(root, '.dna/log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) } catch { /* no log: the checks below fail */ }
  expect(d.code === 0 && log.some((e) => e.type === 'ignored' && e.file === 'app/video/Comp.tsx') && log.some((e) => e.type === 'library' && e.renderTarget && e.file === 'app/video/Comp.tsx'), '[diff] an ignore comment still logs "ignored"; the other lines are library, logged with renderTarget: true', show(d))
}
{
  const name = 'app/video/we\u001b[31mird‮.tsx'
  const root = await project({ files: { [name]: REMOTION + DRIFT, 'app/video/new\u001b[0m\u202e.tsx': 'export const N = 1\n' } })
  const a = await lint({ root, audit: true })
  const out = a.printed
  expect(a.renderTargets?.files?.some((f) => f.file === name) && !out.includes('\u001b[31m') && !out.includes('‮') && /we\\u001b\[31mird/.test(out), '[lines] a file name with an escape and a bidi character is escaped on the line, raw in --json', out.split('\n').slice(-4).join('\n'))
  w(root, 'app/video/new\u001b[0m\u202e.tsx', REMOTION + 'x\n')
  const d = await lint({ root, base: 'HEAD' })
  const line = d.printed.split('\n').find((l) => /became a render target/.test(l)) ?? ''
  expect(becameIn(d, 'app/video/new\u001b[0m\u202e.tsx') && line && !line.includes('\u001b') && !line.includes('\u202e') && /new\\u001b\[0m/.test(line), '[lines] the "became" part is escaped too', line)
}
{
  const root = await project({ config: { renderTargets: ['scenes/**', 7, '../x', 'a/{b,c}'] }, files: { 'scenes/a.tsx': DRIFT } })
  const a = await lint({ root, audit: true })
  expect(a.renderTargets?.problems?.length === 3 && rtIn(a, 'scenes/a.tsx') && /⚠ config "renderTargets" holds 7/.test(a.printed), '[lines] a wrong entry is named (closing line, `problems`) and ignored; the good one works', a.printed.split('\n').slice(-6).join('\n'))
  const root2 = await project({ config: { renderTargets: 'scenes' }, files: { 'scenes/a.tsx': DRIFT } })
  const a2 = await lint({ root: root2, audit: true })
  expect(a2.renderTargets?.problems?.length === 1 && errIn(a2, 'scenes/a.tsx'), '[lines] a renderTargets that is not a list is named and ignored', show(a2))
}
{
  const root = await project({ config: { engine: 'old', renderTargets: ['scenes/**'] }, files: { 'app/video/Comp.tsx': REMOTION + DRIFT, 'scenes/a.tsx': DRIFT, 'app/opengraph-image.tsx': DRIFT } })
  const a = await lint({ root, audit: true })
  expect(!('renderTargets' in a) && !/render targets \(#639\)|\(render targets:/.test(a.printed) && [...a.errors, ...a.warnings].some((e) => e.file === 'app/video/Comp.tsx') && [...a.errors, ...a.warnings].some((e) => e.file === 'scenes/a.tsx') && [...a.errors, ...a.warnings].some((e) => e.file === 'app/opengraph-image.tsx'), '[old] the old engine reads no signal: the files are judged, no `renderTargets` key', show(a))
}

// ── source ─────────────────────────────────────────────────────────────────────────────────────
{
  const src = fs.readFileSync(path.join(HERE, '..', 'core', 'render-targets.mjs'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  expect(!/readFileSync|openSync|readSync|execFile|spawn|eval\(|import\(|require\(/.test(src) && /baseBlobs/.test(src) && /blobTexts/.test(src), '[source] the base (text and config) is read by git blob only; nothing is run, imported or loaded')
  expect(!/new RegExp|RegExp\(/.test(src), '[source] no regex is built from a config entry')
}

if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1) }
console.log('\nall render-target checks passed')
