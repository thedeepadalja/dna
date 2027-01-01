#!/usr/bin/env node
/**
 * Issue #641 (ADR-0006 "Test files and stories (#641)") — learned engine: a test file is not
 * judged and its values are not usage; a story file is judged at warn only and still counts.
 *
 *   [unit]     every pattern; the routing-folder exception; the `testFiles` config
 *   [source]   no regex, no file read in the matching code
 *   [audit]    which files are judged, which skipped, which warn; the closing line and --json
 *   [override] the `testFiles` config (off, include, a wrong value); includePaths naming a test folder is NOT an opt-in
 *              (`dna start` writes it); excludePaths
 *   [story]    a story is warn at most, an ignore comment still works, a rule set to warn or off is kept
 *   [usage]    a value written only in test files is not a convention; a story's use counts; start and check agree
 *   [diff]     a changed test file is named as such, in a diff and in the hook
 *   [old]      the old engine reads none of this
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runLint } from '../core/index.mjs'
import { testFilePattern, testFileKind, readTestFilesConfig } from '../core/test-files.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(HERE, '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ntest files and stories (issue #641)')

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
const errIn = (r, file) => r.errors.some((e) => e.file === file)
const warnIn = (r, file) => r.warnings.some((e) => e.file === file)
const seen = (r, file) => errIn(r, file) || warnIn(r, file)
const show = (r) => JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.file}:${f.line}`), warnings: r.warnings.map((f) => `${f.file}:${f.line}`), testFiles: r.testFiles })

// ── unit ─────────────────────────────────────────────────────────────────────────────────────
{
  const k = (f, inc) => { const p = testFileKind(f, inc); return p ? `${p.kind}:${p.why}` : null }
  expect(k('web/a.test.tsx') === 'test:*.test.*' && k('web/a.spec.ts') === 'test:*.spec.*' && k('web/a.test.module.css') === 'test:*.test.*' && k('web/A.Test.TSX') === 'test:*.test.*' && k('a.spec.js') === 'test:*.spec.*', '[unit] *.test.* and *.spec.*, in any depth and case')
  expect(k('web/test.tsx') === null && k('web/spec.tsx') === null && k('web/latest.tsx') === null && k('web/a.tests.tsx') === null && k('web/contest.css') === null && k('web/testing/Foo.tsx') === null && k('web/attests/Foo.tsx') === null, '[unit] a name that only contains the word is not a test file')
  expect(k('web/__tests__/a.tsx') === 'test:__tests__/' && k('pkg/web/__tests__/deep/a.css') === 'test:__tests__/', '[unit] a __tests__ folder, anywhere')
  expect(k('tests/unit/a.ts') === 'test:tests/' && k('test/a.ts') === 'test:test/' && k('packages/x/test/a.ts') === 'test:test/' && k('web/Tests/a.ts') === 'test:tests/', '[unit] a tests/ or test/ folder, anywhere under the checked root')
  expect(k('web/a.stories.tsx') === 'story:*.stories.*' && k('web/a.story.mdx') === 'story:*.story.*' && k('web/stories/a.tsx') === null && k('web/a.stories.test.tsx') === 'test:*.test.*' && k('tests/a.stories.tsx') === 'test:tests/', '[unit] *.stories.* and *.story.* are stories; a folder named stories is not; a test beats a story')
  // the routing exception: a test or tests folder under app/ or pages/ is a route that ships
  expect(k('app/test/page.tsx') === null && k('web/app/test/page.tsx') === null && k('pages/tests/index.tsx') === null && k('web/pages/tests/index.tsx') === null && k('apps/web/app/tests/page.tsx') === null && k('web/app/dashboard/test/page.tsx') === null, '[unit] the directory patterns do not apply under app/ or pages/')
  expect(k('app/__tests__/x.tsx') === 'test:__tests__/' && k('app/test/page.test.tsx') === 'test:*.test.*' && k('pages/tests/a.spec.tsx') === 'test:*.spec.*', '[unit] under a routing folder __tests__/ and the name patterns still apply')
  expect(k('test/app/page.tsx') === 'test:test/' && k('tests/pages/a.tsx') === 'test:tests/', '[unit] a routing folder BELOW a test folder does not make it a route')
  expect(k('web/app.test/page.tsx') === null && k('web/application/test/a.tsx') === 'test:test/', '[unit] only folders named exactly app or pages count as routing')
  // the `testFiles` config
  const cf = (v) => readTestFilesConfig({ testFiles: v })
  expect(k('tests/a.ts', cf({ include: ['tests'] })) === null && k('web/__tests__/a.tsx', cf({ include: ['web/__tests__/'] })) === null && k('web/a.test.tsx', cf({ include: ['./web/a.test.tsx'] })) === null && k('web/a.test.tsx', cf({ include: ['web'] })) === null && k('web/a.test.tsx', cf({ include: ['we'] })) === 'test:*.test.*' && k('tests/a.ts', cf({ include: ['tests/e2e'] })) === 'test:tests/', '[unit] testFiles.include opts in the files at or under a path (a folder or a file), by whole segments')
  expect(k('tests/a.ts', cf(false)) === null && k('web/a.stories.tsx', cf(false)) === null && k('web/a.test.tsx', cf(true)) === 'test:*.test.*' && k('web/a.test.tsx', readTestFilesConfig({})) === 'test:*.test.*', '[unit] "testFiles": false switches both rules off (a story is then judged as any file); true and absent are the default')
  expect(k('web/a.stories.tsx', cf({ include: ['web/a.stories.tsx'] })) === 'story:*.stories.*', '[unit] a story is a story whatever the include')
  const bad = [cf('yes'), cf(['a']), cf({ include: 'a' }), cf({ include: [1, '', '.', '/'] }), cf({ other: 1 }), cf(null)]
  expect(bad.every((c) => c.on && c.problems.length >= 1 && c.include.length === 0) && bad[3].problems.length === 4, '[unit] a wrong "testFiles" value is named in problems and the default is kept', JSON.stringify(bad))
  expect(testFilePattern('') === null && testFilePattern('a') === null && testFilePattern('/') === null, '[unit] an empty or odd path is nothing')
  const t0 = Date.now()
  const long = `${'a/'.repeat(200_000)}x.tsx`
  expect(testFilePattern(long) === null && testFilePattern(`${'tests/'.repeat(100_000)}x.tsx`)?.why === 'tests/' && Date.now() - t0 < 1500, '[unit] a very long path is linear', `${Date.now() - t0} ms`)
}

// ── source ───────────────────────────────────────────────────────────────────────────────────
{
  const src = fs.readFileSync(path.join(HERE, '..', 'core', 'test-files.mjs'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const regexes = src.match(/\/(?![/*])(?:\\.|\[[^\]]*\]|[^/\n\\])+\/[a-z]*/g) ?? []
  expect(!/readFileSync|openSync|readSync|child_process|gitRun/.test(src) && regexes.length === 0, '[source] path segments only: no regex, no file read, no git', regexes.join('  '))
}

// ── fixtures ─────────────────────────────────────────────────────────────────────────────────
const CONFIG = ['ds-lint', 'config', 'json'].join('.')
// #643 — the fixtures repeat one near miss across many files as their judged signal: pinned to "block": "all" (a frequent near miss blocks), as #658 pinned other suites
const pre643 = (c) => (!c.rules?.['off-system-near-miss'] ? { ...c, rules: { ...(c.rules ?? {}), 'off-system-near-miss': { block: 'all' } } } : c)
const TW = ['tailwind', 'config', 'js'].join('.')
const THEME = "module.exports = { content: ['web/**/*.tsx'], theme: { spacing: { 0: '0px', 1: '4px', 2: '8px', 3: '12px', 4: '16px', 8: '32px' }, fontSize: { xs: '12px', sm: '14px', base: '16px' } } }\n"
const DRIFT = 'export const M = () => (\n  <div>\n    <div className="p-[13px] mt-[7px]">a</div>\n    <div className="gap-[11px] pt-[19px]">b</div>\n  </div>\n)\n'
const TREE = [
  'web/plain.tsx', 'web/a.test.tsx', 'web/b.spec.tsx', 'web/__tests__/c.tsx', 'web/test/d.tsx', 'web/tests/e.tsx',
  'web/f.stories.tsx', 'web/g.story.tsx', 'web/app/test/page.tsx', 'web/pages/tests/index.tsx', 'tests/h.tsx',
]
async function project({ config = { engine: 'learned' }, include = ['web'], files = Object.fromEntries(TREE.map((f) => [f, DRIFT])), commitIt = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-641-'))
  w(root, TW, THEME)
  for (let i = 0; i < 6; i++) w(root, `web/p${i}.tsx`, `export const P${i} = () => <div className="p-4 px-2 py-1 text-sm gap-2">x</div>\n`)
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  w(root, CONFIG, JSON.stringify(pre643({ includePaths: include, tokenSources: [TW], ...config })))
  git(root, 'init', '-q', '-b', 'main')
  dna(root, 'start', '--yes')
  if (commitIt) commit(root, 'init')
  return root
}

// ── audit: which files are judged ────────────────────────────────────────────────────────────
{
  const root = await project({ include: ['web', 'tests'].slice(0, 1) })
  const a = await lint({ root, audit: true })
  const skipped = new Set(a.testFiles?.skipped?.files?.map((f) => f.file))
  expect(errIn(a, 'web/plain.tsx') && errIn(a, 'web/app/test/page.tsx') && errIn(a, 'web/pages/tests/index.tsx'), '[audit] a plain file and the two routes under app/ and pages/ are judged and block', show(a))
  expect(['web/a.test.tsx', 'web/b.spec.tsx', 'web/__tests__/c.tsx', 'web/test/d.tsx', 'web/tests/e.tsx'].every((f) => skipped.has(f) && !seen(a, f)) && skipped.size === 5, '[audit] the five test files are skipped and have no finding', show(a))
  expect(!errIn(a, 'web/f.stories.tsx') && !errIn(a, 'web/g.story.tsx') && warnIn(a, 'web/f.stories.tsx') && warnIn(a, 'web/g.story.tsx'), '[story] both story files have findings, at warn only, though the rule is an error', show(a))
  expect(a.testFiles.stories.count === 2 && a.testFiles.stories.warned >= 4 && a.testFiles.stories.downgraded > 0 && a.testFiles.stories.downgraded < a.testFiles.stories.warned, '[story] --json counts the story findings and those that would have been errors (a finding that is a warning anyway is kept)', JSON.stringify(a.testFiles.stories))
  expect(!skipped.has('tests/h.tsx') && !seen(a, 'tests/h.tsx'), '[audit] tests/ outside includePaths is not scanned, so it is not named either')
  expect(/ · 5 test file\(s\) not judged/.test(a.printed) && /story finding\(s\) at warn/.test(a.printed), '[lines] the headline counts the skipped test files and the story findings', a.printed.split('\n').filter((l) => /ds-lint/.test(l)).join('\n'))
  expect(/test files \(#641\): 5 file\(s\) not judged, and not counted as usage \(.*1 by \*\.test\.\*.*\)/.test(a.printed) && /1 by __tests__\//.test(a.printed) && /1 by test\//.test(a.printed) && /1 by tests\//.test(a.printed) && /1 by \*\.spec\.\*/.test(a.printed) && /story files \(#641\): 2 file\(s\) judged at warn only/.test(a.printed) && /"testFiles": \{ "include"/.test(a.printed), '[lines] the ℹ line says how many were skipped and by which pattern, and the story line', a.printed.split('\n').filter((l) => /#641/.test(l)).join('\n'))
  const j = dna(root, 'check', '--only=lint', '--audit', '--json')
  let jd = null
  try { jd = JSON.parse(j.stdout) } catch { /* named below */ }
  expect(jd?.testFiles?.skipped?.count === 5 && jd.testFiles.skipped.files.every((f) => f.file && f.why) && jd.testFiles.stories.count === 2 && !('changed' in jd.testFiles.skipped), '[audit] `dna check --json` carries `testFiles` (skipped: count and files with why; stories)', j.stdout.slice(0, 400))
  // an exit-code view: only the plain file and the routes block
  expect(a.code === 1 && a.errors.every((e) => ['web/plain.tsx', 'web/app/test/page.tsx', 'web/pages/tests/index.tsx'].includes(e.file)), '[audit] only the shipped files block', show(a))
}

// ── override: the testFiles config; includePaths is not an opt-in; excludePaths ──────────────
{
  const root = await project({ include: ['web', 'tests'] })
  const a = await lint({ root, audit: true })
  expect(!errIn(a, 'tests/h.tsx') && a.testFiles.skipped.files.some((f) => f.file === 'tests/h.tsx') && a.testFiles.skipped.count === 6, '[override] includePaths naming tests/ is NOT an opt-in (dna start writes every top-level folder there): it is judged only as a test file is', show(a))
}
{
  // a config written by `dna start` itself: tests/ is in includePaths and still skipped
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-641-start-'))
  w(root, TW, THEME)
  for (let i = 0; i < 6; i++) w(root, `web/p${i}.tsx`, `export const P${i} = () => <div className="p-4 px-2 py-1 text-sm gap-2">x</div>\n`)
  w(root, 'tests/unit/h.tsx', DRIFT)
  w(root, 'web/q.tsx', DRIFT)
  git(root, 'init', '-q', '-b', 'main')
  dna(root, 'start', '--yes', '--engine=learned')
  let cfgText = ''
  try { cfgText = fs.readFileSync(path.join(root, CONFIG), 'utf8') } catch { /* named below */ }
  w(root, CONFIG, JSON.stringify({ ...JSON.parse(cfgText || '{}'), engine: 'learned' }))
  const cfg = JSON.parse(fs.readFileSync(path.join(root, CONFIG), 'utf8'))
  commit(root, 'init')
  const a = await lint({ root, audit: true })
  expect(cfg.includePaths?.includes('tests') && !errIn(a, 'tests/unit/h.tsx') && a.testFiles?.skipped?.files?.some((f) => f.file === 'tests/unit/h.tsx') && errIn(a, 'web/q.tsx'), '[override] a starter config lists tests/ in includePaths, and its files are still skipped', JSON.stringify(cfg.includePaths) + ' ' + show(a))
}
{
  const root = await project({ config: { engine: 'learned', testFiles: { include: ['web/__tests__', 'web/a.test.tsx'] } } })
  const a = await lint({ root, audit: true })
  const skipped = new Set(a.testFiles.skipped.files.map((f) => f.file))
  expect(errIn(a, 'web/__tests__/c.tsx') && errIn(a, 'web/a.test.tsx') && !skipped.has('web/__tests__/c.tsx') && !skipped.has('web/a.test.tsx'), '[override] testFiles.include naming a __tests__ folder or a test file judges it', show(a))
  expect(skipped.size === 3 && skipped.has('web/b.spec.tsx') && skipped.has('web/test/d.tsx') && skipped.has('web/tests/e.tsx'), '[override] the others stay skipped, and are named', [...skipped].join(', '))
}
{
  const root = await project({ config: { engine: 'learned', testFiles: false } })
  const a = await lint({ root, audit: true })
  expect(!('testFiles' in a) && errIn(a, 'web/a.test.tsx') && errIn(a, 'web/f.stories.tsx') && errIn(a, 'web/test/d.tsx') && !/#641|test file\(s\) not judged/.test(a.printed), '[override] "testFiles": false: test files and stories are judged as any file, an error stays an error, nothing is named', show(a))
  const u = JSON.parse(fs.readFileSync(path.join(root, '.dna', 'usage.json'), 'utf8'))
  const u0 = JSON.parse(fs.readFileSync(path.join(await project({ config: { engine: 'learned' } }), '.dna', 'usage.json'), 'utf8'))
  expect(u.styleBearingFiles > u0.styleBearingFiles, '[override] and their values count as usage again', `${u.styleBearingFiles} vs ${u0.styleBearingFiles}`)
}
{
  const root = await project({ config: { engine: 'learned', testFiles: 'yes' } })
  const a = await lint({ root, audit: true })
  expect(a.testFiles?.problems?.length === 1 && /config "testFiles" is "yes"/.test(a.printed) && a.testFiles.skipped.count === 5, '[override] a wrong "testFiles" value is named on the closing lines and in --json, and the default applies', a.printed.split('\n').filter((l) => /testFiles/.test(l)).join('\n'))
}
{
  const root = await project({ include: ['web'], config: { engine: 'learned', excludePaths: ['web/test', 'web/f.stories.tsx'] } })
  const a = await lint({ root, audit: true })
  expect(!a.testFiles.skipped.files.some((f) => f.file === 'web/test/d.tsx') && a.testFiles.skipped.count === 4 && !seen(a, 'web/f.stories.tsx') && a.testFiles.stories.count === 1, '[override] an excluded path is out of the run: neither judged nor named as a skipped test file', show(a))
}

// ── story: warn at most, ignore comments, rule severities ────────────────────────────────────
{
  const IGN = '// ds-lint-ignore-next-line arbitrary-values — story layout\n'
  const files = {
    'web/ok.stories.tsx': `export const S = () => (\n  <div>\n    ${IGN.trim()}\n    <div className="p-[13px]">a</div>\n    <div className="mt-[7px]">b</div>\n  </div>\n)\n`,
    'web/plain.tsx': DRIFT,
  }
  const root = await project({ files })
  const a = await lint({ root, audit: true })
  const inStory = [...a.errors, ...a.warnings].filter((e) => e.file === 'web/ok.stories.tsx')
  expect(inStory.length >= 1 && !errIn(a, 'web/ok.stories.tsx') && inStory.every((e) => !/13px/.test(e.value)) && inStory.some((e) => /7px/.test(e.value)), '[story] an ignore comment still suppresses in a story; the other value is a warning', show(a))
  expect(errIn(a, 'web/plain.tsx'), '[story] the same code in a plain file is an error', show(a))
}

// ── usage: test files are not counted, stories are ───────────────────────────────────────────
{
  const usageOf = (root) => JSON.parse(fs.readFileSync(path.join(root, '.dna', 'usage.json'), 'utf8'))
  const has = (u, v) => JSON.stringify(u).includes(v)
  const V = (n) => `export const T${n} = () => <div className="p-[13px] mt-[7px]">a</div>\n`
  const inTests = Object.fromEntries([0, 1, 2, 3].map((i) => [`web/t${i}.test.tsx`, V(i)]))
  const inStories = Object.fromEntries([0, 1, 2, 3].map((i) => [`web/t${i}.stories.tsx`, V(i)]))
  const inPlain = Object.fromEntries([0, 1, 2, 3].map((i) => [`web/t${i}.tsx`, V(i)]))
  const r1 = await project({ files: inTests }), r2 = await project({ files: inStories }), r3 = await project({ files: inPlain })
  const u1 = usageOf(r1), u2 = usageOf(r2), u3 = usageOf(r3)
  expect(!has(u1, '13px') && !has(u1, '"7px"') && has(u2, '13px') && has(u3, '13px'), '[usage] `dna start`: a value written only in test files is not counted; in story files, or in plain files, it is', JSON.stringify([has(u1, '13px'), has(u2, '13px'), has(u3, '13px')]))
  expect(u1.styleBearingFiles === u3.styleBearingFiles - 4 && u2.styleBearingFiles === u3.styleBearingFiles, '[usage] test files are not style-bearing files either; stories are', JSON.stringify([u1.styleBearingFiles, u2.styleBearingFiles, u3.styleBearingFiles]))
  // start and check agree: an audit writes the same usage
  const before = fs.readFileSync(path.join(r1, '.dna', 'usage.json'), 'utf8')
  await lint({ root: r1, audit: true })
  expect(fs.readFileSync(path.join(r1, '.dna', 'usage.json'), 'utf8') === before, '[usage] `dna check --audit` writes the usage `dna start` wrote (start and check agree)')
  // a plain file using the value: with test usage ignored it is not a convention
  w(r1, 'web/z.tsx', V(9)); commit(r1, 'z')
  const a1 = await lint({ root: r1, audit: true })
  expect(errIn(a1, 'web/z.tsx'), '[usage] a plain file with a value that only tests use is judged on its own', show(a1))
}

// ── diff and hook: a changed test file is named ──────────────────────────────────────────────
{
  const root = await project({ files: { 'web/plain.tsx': 'export const plain = 1\n' } })
  w(root, 'web/test/NewScreen.tsx', DRIFT)
  w(root, 'web/Widget.test.tsx', DRIFT)
  w(root, 'web/Real.tsx', DRIFT)
  const d = await lint({ root, base: 'HEAD' })
  expect(errIn(d, 'web/Real.tsx') && !seen(d, 'web/test/NewScreen.tsx') && !seen(d, 'web/Widget.test.tsx'), '[diff] new UI in test/ or *.test.tsx is not judged, the plain file is', show(d))
  expect(JSON.stringify(d.testFiles.skipped.changed) === JSON.stringify(['web/Widget.test.tsx', 'web/test/NewScreen.tsx']), '[diff] --json names the test files this change touches', JSON.stringify(d.testFiles.skipped))
  expect(/2 of them in this change: web\/Widget\.test\.tsx, web\/test\/NewScreen\.tsx/.test(d.printed), '[diff] the closing line names them', d.printed.split('\n').filter((l) => /#641/.test(l)).join('\n'))
  git(root, 'add', '-A')
  const h = await lint({ root, base: 'HEAD', staged: true })
  expect(h.testFiles?.skipped?.changed?.length === 2 && !seen(h, 'web/Widget.test.tsx') && errIn(h, 'web/Real.tsx'), '[hook] the same, staged', show(h))
  // a clean change with only test files
  git(root, 'reset', '-q', '--hard'); git(root, 'clean', '-fdq')
  w(root, 'web/Only.test.tsx', DRIFT)
  const o = await lint({ root, base: 'HEAD' })
  expect(o.code === 0 && o.testFiles?.skipped?.changed?.[0] === 'web/Only.test.tsx', '[diff] a change of one test file passes, and the line names it', show(o))
  // an unchanged audit has no `changed`
  const au = await lint({ root, audit: true })
  expect(!('changed' in au.testFiles.skipped), '[audit] no `changed` list in an audit', JSON.stringify(au.testFiles.skipped))
}

// ── diff: a value moved out of a test file, a rename out of a test path, story noise ─────────
{
  const root = await project({ files: { 'web/__tests__/f.tsx': DRIFT, 'web/test/Fixture.tsx': DRIFT, 'web/plain.tsx': 'export const plain = 1\n' } })
  fs.rmSync(path.join(root, 'web/__tests__/f.tsx'))
  w(root, 'web/Real.tsx', DRIFT)
  const m = await lint({ root, base: 'HEAD' })
  expect(m.code === 1 && errIn(m, 'web/Real.tsx') && m.errors.length >= 3 && !(m.existing ?? []).some((e) => e.file === 'web/Real.tsx'), '[diff] values moved out of a test file into shipped code are judged, not passed as existing', show(m))
  git(root, 'reset', '-q', '--hard'); git(root, 'clean', '-fdq')
  git(root, 'mv', 'web/test/Fixture.tsx', 'web/Fixture.tsx')
  git(root, 'add', '-A')
  const r = await lint({ root, base: 'HEAD', staged: true })
  expect(JSON.stringify(r.testFiles?.skipped?.renamedOut) === JSON.stringify([{ from: 'web/test/Fixture.tsx', to: 'web/Fixture.tsx' }]) && /renamed out of a test path .*web\/test\/Fixture\.tsx → web\/Fixture\.tsx/.test(r.printed), '[diff] a pure rename out of a test folder is named on the ℹ line and in --json (and judged)', r.printed.split('\n').filter((l) => /#641|renamed/.test(l)).join('\n'))
  git(root, 'reset', '-q', '--hard')
  const ov = await project({ config: { engine: 'learned', testFiles: false }, files: { 'web/__tests__/f.tsx': DRIFT } })
  fs.rmSync(path.join(ov, 'web/__tests__/f.tsx')); w(ov, 'web/Real.tsx', DRIFT)
  const o = await lint({ root: ov, base: 'HEAD' })
  expect((o.existing ?? []).length >= 1 || o.errors.length < m.errors.length, '[diff] under "testFiles": false the test file stays a move source', show(o))
}
// a rename out of a test path is a NEW file, judged in full (diff and hook), as out of an excluded folder
{
  const fresh = () => project({ files: { 'web/__tests__/f.tsx': DRIFT, 'web/test/X.tsx': DRIFT, 'web/plain.tsx': 'export const plain = 1\n' } })
  const root = await fresh()
  git(root, 'rm', '-q', 'web/__tests__/f.tsx'); w(root, 'web/Real.tsx', DRIFT); git(root, 'add', '-A')
  const a = await lint({ root, base: 'HEAD' }), h = await lint({ root, base: 'HEAD', staged: true })
  expect(a.code === 1 && a.errors.length === 3 && errIn(a, 'web/Real.tsx') && h.code === 1 && h.errors.length === 3, '[diff] [hook] git rm of a test file plus the same content in shipped code (a rename to git): 3 errors', show(a) + show(h))
  git(root, 'reset', '-q', '--hard'); git(root, 'clean', '-fdq')
  git(root, 'mv', 'web/test/X.tsx', 'web/X.tsx')
  const a2 = await lint({ root, base: 'HEAD' })
  git(root, 'add', '-A')
  const h2 = await lint({ root, base: 'HEAD', staged: true })
  expect(a2.code === 1 && a2.errors.length === 3 && h2.code === 1 && h2.errors.length === 3 && h2.testFiles?.skipped?.renamedOut?.[0]?.to === 'web/X.tsx' && /renamed out of a test path judged as new files/.test(h2.printed), '[diff] [hook] git mv out of a test folder: 3 errors, and the line says it was judged as new', show(a2) + show(h2))
  git(root, 'reset', '-q', '--hard'); git(root, 'clean', '-fdq')
  git(root, 'mv', 'web/test/X.tsx', 'web/X.tsx'); fs.appendFileSync(path.join(root, 'web/X.tsx'), 'export const Z = () => <i className="mb-[17px]" />\n'); git(root, 'add', '-A')
  const a3 = await lint({ root, base: 'HEAD', staged: true })
  expect(a3.errors.length === 4, '[hook] a rename out of a test folder plus one added line: 4 errors', show(a3))
  const ov = await project({ config: { engine: 'learned', testFiles: false }, files: { 'web/test/X.tsx': DRIFT } })
  git(ov, 'mv', 'web/test/X.tsx', 'web/X.tsx')
  const o = await lint({ root: ov, base: 'HEAD' })
  expect(o.code === 0 && !o.testFiles?.skipped?.renamedOut, '[diff] under "testFiles": false a rename is as any rename: nothing new', show(o))
}
{
  const root = await project({ files: { 'web/f.stories.tsx': 'export const S = 1\n' } })
  w(root, 'web/Real.tsx', 'export const R = 2\n')
  const d = await lint({ root, base: 'HEAD' })
  expect(!/story files \(#641\)/.test(d.printed) && d.testFiles?.stories?.count === 1, '[diff] no story line when no story is in the change (--json keeps the full object)', d.printed.split('\n').filter((l) => /#641/.test(l)).join('\n'))
  w(root, 'web/f.stories.tsx', 'export const S = 1\nexport const T = 2\n')
  const d2 = await lint({ root, base: 'HEAD' })
  expect(/story files \(#641\)/.test(d2.printed) && d2.testFiles.stories.changed?.[0] === 'web/f.stories.tsx', '[diff] a story in the change is named', d2.printed.split('\n').filter((l) => /#641/.test(l)).join('\n'))
  const bad = readTestFilesConfig({ testFiles: { include: ['/abs', '../x', 'a/../b', 'C:\\x', '..', 'ok/dir'] } })
  expect(bad.include.length === 1 && bad.include[0] === 'ok/dir' && bad.problems.length === 5 && readTestFilesConfig({ testFiles: { include: ['ab:y/z'] } }).include.length === 1 , '[unit] absolute, drive, and .. entries of testFiles.include are named and ignored', JSON.stringify(bad))
}

// ── the old engine ───────────────────────────────────────────────────────────────────────────
{
  const root = await project({ config: { engine: 'old' } })
  const a = await lint({ root, audit: true })
  const inTest = [...a.errors, ...a.warnings].filter((e) => /a\.test|b\.spec|__tests__|\/test\/|\/tests\//.test(e.file))
  expect(!('testFiles' in a) && !/#641|test file\(s\) not judged|story finding/.test(a.printed) && inTest.length > 0 && ['web/f.stories.tsx', 'web/a.test.tsx', 'web/test/d.tsx'].every((f) => a.warnings.filter((e) => e.file === f).length === a.warnings.filter((e) => e.file === 'web/plain.tsx').length), '[old] the old engine judges test files and stories exactly as a plain file: no `testFiles` key, no line', show(a))
  const u = fs.existsSync(path.join(root, '.dna', 'usage.json'))
  expect(!u, '[old] and writes no usage counts')
}

if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1) }
console.log('\nall test-file checks passed')
