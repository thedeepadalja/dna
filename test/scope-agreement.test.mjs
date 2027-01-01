#!/usr/bin/env node
/**
 * Issue #299 — `dna start` and `dna check` agree on which files are sources.
 *
 * One function decides (core/scope.mjs). Pinned here, through the real commands:
 *   1. the issue's reproduction: nothing under `excludePaths` reaches the identity — no
 *      observed colour, spacing, type, radius, class usage, composition or `var()`
 *      consumption;
 *   2. a token source under an excluded path is still read for its definitions, and its
 *      usage is not;
 *   3. THE AGREEMENT: over one fixture with nested excludes, odd spellings, overlapping
 *      entries, a file entry, tool directories and every file type, the files `dna start`
 *      reads for usage are exactly the files `dna check --audit` lints;
 *   4. entries are normalised (`lib/`, `./lib`, `lib//`, `lib\x`) for both tools, and for
 *      `dna doctor`'s backlog pass;
 *   5. an entry that names a file is that file — no ENOTDIR in start, check or doctor;
 *   6. an entry that does not exist, or holds a glob character, or sits in `node_modules`,
 *      is a named `dna doctor` warning (`scan-paths`) and the same ⚠ line in `dna check`;
 *   7. `node_modules` is never a source, for the ghost-token usage walk either;
 *   8. overlapping entries read each file once, in start and in check's coverage count.
 *   9. an absolute entry inside the project is its root-relative path; an entry that
 *      resolves outside the project reads nothing, for the usage walk too, and is named.
 *  10. a degenerate entry never changes the scope in silence: an empty or non-string entry
 *      is ignored, an include entry under an exclude entry and an exclude entry that is
 *      the project root are honoured — and each is named, by `dna start` too;
 *  11. `dna doctor`'s backlog pass honours `excludePaths`.
 * Issue #301:
 *  12. `dna similar` reads the same scope, in `--audit` and in diff mode: `excludePaths`,
 *      normalised entries, `node_modules` never, each file once; `dna start`'s
 *      inventory-dir discovery reads the entries normalised too;
 *  13. `includePaths` / `excludePaths` / `tokenSources` that is not a list is named, and a
 *      bare string is a one-entry list.
 *
 * Every file of a fixture carries a spacing value of its own (an odd px, so never on the
 * 4px grid): `spacing-N` in the identity means start read that file, and a finding on the
 * file means check linted it.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runStart, runLint, runDoctor, runSimilar, formatDoctor, resolverFor, loadConfig } from '../core/index.mjs'
import { scanScope, inScanPaths, scanFiles, scopeProblems } from '../core/scope.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { oldEngine } from './fixtures/old-engine.mjs'
// #330 — the readers this file calls directly (outside a command) use the typescript found from here
await loadDefaultTypescript()

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
async function capture(fn) {
  const orig = [console.log, console.error]
  let out = ''
  console.log = console.error = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { [console.log, console.error] = orig }
  return { out, ret }
}
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = (v) => JSON.stringify(v)
console.log('\nscope-agreement (issue #299) — dna start and dna check read the same files')

const tmps = []
function project(name, files, config) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-scope-${name}-`)))
  tmps.push(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), J(config))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true })
    fs.writeFileSync(path.join(root, f), c)
  }
  return root
}
const start = async (root) => { const r = await capture(() => runStart({ yes: true, root, force: true })); return { ...r, text: fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8') } }
const audit = (root) => capture(() => runLint({ root, audit: true }))
const hasKey = (text, key) => new RegExp(`^\\s+${key}:`, 'm').test(text)
const lineOf = (text, key) => new RegExp(`^\\s+${key}:.*$`, 'm').exec(text)?.[0] ?? null
const hasColor = (text, hex) => text.includes(`value: "${hex}"`)
const seenCount = (text, hex) => { const l = text.split('\n').find((x) => x.includes(`value: "${hex}"`)); return l ? Number(/seen (\d+)×/.exec(l)?.[1] ?? 1) : null }
const linted = (ret) => [...new Set([...ret.errors, ...ret.warnings].map((e) => e.file).filter(Boolean))].sort()
const HAS_TS = resolverFor('x.tsx', { resolvers: 'auto' }) != null
const TOKENS = { 'tokens/t.css': ':root { --ink: #111111; }\n' }
// A source file whose only value is `n`px of spacing, written for its type.
// (#397: a `.ts` / `.mts` / `.cts` file is read as TypeScript, where JSX is a syntax error — it carries its value as a style object.)
const src = (file, n) => (/\.(?:css|scss|less|pcss)$/.test(file) ? `.a { padding: ${n}px; }\n` : /\.[mc]?ts$/.test(file) ? `export const C = { padding: '${n}px' }\n` : `export const C = () => <div className="p-[${n}px]" />\n`)

// ── 1. the issue's reproduction (its `src` written `app` here), and every axis ───────────────────────────────────────
{
  const root = project('repro', {
    'app/tokens.css': ':root { --ink: #111111; --brand-kept: 220 90% 50%; --brand-legacy: 10 90% 50%; --surface-kept: #010203; --surface-legacy: #040506; }\n',
    'app/a.css': '.a { color: var(--ink); padding: 8px; background: hsl(var(--brand-kept)); border-color: var(--surface-kept); }\n',
    'app/legacy/panel.css': '.p { color: #abcdef; padding: 37px; border-radius: 13px; font-size: 19px; background: hsl(var(--brand-legacy)); border-color: var(--surface-legacy); }\n',
    'app/legacy/panel2.css': '.p { color: #abcdef; padding: 37px; border-radius: 13px; font-size: 19px; }\n',
    'app/legacy/card.tsx': 'export const C = () => <div className="p-[41px] text-[23px] rounded-[17px] bg-[#fedcba] bg-violet-500" style={{ color: "var(--surface-legacy)" }} />\n',
  }, { includePaths: ['app'], excludePaths: ['app/legacy'], tokenSources: ['app/tokens.css'], scale: 4 })
  const { text, ret } = await start(root)
  expect(!hasColor(text, '#abcdef') && !hasKey(text, 'step-19') && !hasKey(text, 'spacing-37') && !hasKey(text, 'radius-13'), '[repro] the issue\'s config records nothing from app/legacy: no #abcdef, step-19, spacing-37 or radius-13')
  expect(!/abcdef|fedcba/.test(text), '[exclude] no observed colour from an excluded stylesheet or component')
  expect(!hasKey(text, 'spacing-41') && !/\b23\b/.test(text.replace(/\d{4}-\d\d-\d\d/g, '')) && !hasKey(text, 'radius-17'), '[exclude] no spacing, type or radius from an excluded component')
  expect(!/violet/.test(text), '[exclude] no class usage (a palette family) from an excluded component')
  expect(hasKey(text, 'brand-kept') && !hasKey(text, 'brand-legacy') && ret.skipped?.byReason?.['unclassified-value'] === 1, `[exclude] an hsl(var()) composition in an excluded file corroborates nothing (skipped: ${J(ret.skipped?.byReason)})`)
  const tier = (n) => /tier: (\w+)/.exec(lineOf(text, n) ?? '')?.[1] ?? null
  expect(tier('surface-kept') === 'semantic' && tier('surface-legacy') === null, `[exclude] var() consumption in an excluded file is not consumption (kept ${tier('surface-kept')}, legacy ${tier('surface-legacy')})`)
  expect(hasKey(text, 'spacing-8') || /\b8\b/.test(text), '[control] the file beside the excluded directory is read')
}

// ── 2. a token source under an excluded path: definitions read, usage not ─────────────
{
  const root = project('tokensource', {
    'app/a.css': '.a { color: var(--ink); padding: 8px; }\n',
    'app/legacy/tokens.css': ':root { --ink: #111111; --legacy-ink: #123456; }\n.t { padding: 43px; color: #654321; }\n',
  }, { includePaths: ['app'], excludePaths: ['app/legacy'], tokenSources: ['app/legacy/tokens.css'], scale: 4 })
  const { text } = await start(root)
  expect(hasKey(text, 'legacy-ink') && hasColor(text, '#123456'), '[tokenSources] a token source under excludePaths is still read: its custom properties are in the palette')
  expect(!hasKey(text, 'spacing-43') && !hasColor(text, '#654321'), '[tokenSources] ...and the usage in that file is not scanned')
  const { ret } = await audit(root)
  expect(!linted(ret).includes('app/legacy/tokens.css'), '[tokenSources] dna check does not lint it either')
}

// ── 3. the agreement ──────────────────────────────────────────────────────────────────
{
  // [file, read by both?] — the px value is the index, made odd.
  const FILES = [
    // every file type, directly under an entry
    ['app/a.css', true], ['app/c.scss', true], ['app/d.less', true], ['app/e.pcss', true],
    ['app/b.tsx', HAS_TS], ['app/f.js', HAS_TS], ['app/g.jsx', HAS_TS], ['app/h.ts', HAS_TS], ['app/i.mjs', HAS_TS], ['app/j.cjs', HAS_TS], ['app/k.mts', HAS_TS], ['app/l.cts', HAS_TS],
    ['app/m.html', false], ['app/n.vue', false], ['app/o.json', false], ['app/p.md', false],
    // excludes: a directory, a nested one written oddly, one under an overlapping entry, a single file
    ['app/legacy/x.css', false], ['app/legacy/deep/y.tsx', false],
    ['app/deep/keep.css', true], ['app/deep/skip/z.css', false],
    ['app/sub/s.css', true], ['app/sub/inner/t.css', false],
    ['lib/vendor/x.css', false], ['lib/vendor/y.css', true],
    // tool directories inside an entry: read by both, except node_modules
    ['app/.hidden/h.css', true], ['app/dist/d.css', true], ['app/build/b.tsx', HAS_TS],
    ['app/node_modules/pkg/n.css', false], ['lib/node_modules/m.tsx', false], ['app/deep/node_modules/q.css', false],
    // odd spellings of an entry
    ['lib/l.css', true], ['pkg/ui/u.tsx', HAS_TS], ['pkg/other/o.css', false], ['tools/gen/g.css', true],
    // a file entry, and its neighbour
    ['single/one.css', true], ['single/two.css', false],
    // under no entry
    ['outside/q.css', false], ['root.css', false],
  ]
  const px = (i) => 101 + 2 * i
  const files = { ...TOKENS }
  FILES.forEach(([f], i) => { files[f] = src(f, px(i)) })
  const config = {
    includePaths: ['app', './lib/', 'pkg//ui', 'app/sub', 'app', 'single/one.css', 'tools\\gen', 'app/', 'nowhere'],
    excludePaths: ['app/legacy', './app/deep/skip/', 'app/sub/inner', 'lib/vendor/x.css'],
    tokenSources: ['tokens/t.css'],
    scale: 4,
  }
  const root = project('agreement', files, config)
  const { text } = await start(root)
  const { ret } = await audit(root)
  const want = FILES.filter(([, both]) => both).map(([f]) => f).sort()
  const startRead = FILES.filter(([, ], i) => hasKey(text, `spacing-${px(i)}`)).map(([f]) => f).sort()
  const checkLinted = linted(ret).filter((f) => FILES.some(([x]) => x === f))
  expect(J(startRead) === J(checkLinted), `[agreement] the files dna start reads for usage are the files dna check lints (only start: ${J(startRead.filter((f) => !checkLinted.includes(f)))}; only check: ${J(checkLinted.filter((f) => !startRead.includes(f)))})`)
  expect(J(startRead) === J(want), `[agreement] ...and they are the files in scope (missing ${J(want.filter((f) => !startRead.includes(f)))}, extra ${J(startRead.filter((f) => !want.includes(f)))})`)
  expect(J(checkLinted) === J(want), `[agreement] ...for dna check too (missing ${J(want.filter((f) => !checkLinted.includes(f)))}, extra ${J(checkLinted.filter((f) => !want.includes(f)))})`)
  // the one definition says the same, file by file
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'ds-lint.config.json'), 'utf8'))
  const walked = [...scanFiles(root, cfg)].sort()
  expect(J(walked.filter((f) => resolverFor(f, { resolvers: 'auto' }))) === J(want), '[agreement] scanFiles yields exactly those files (of the types dna reads)')
  expect(walked.length === new Set(walked).size && FILES.every(([f]) => walked.includes(f) === inScanPaths(f, cfg)), '[agreement] ...each once, and inScanPaths answers the same for every file')
  expect(ret.coverage.matched === walked.length && ret.coverage.examined === want.length, `[once] dna check's coverage counts each file once (matched ${ret.coverage.matched} of ${walked.length} walked, examined ${ret.coverage.examined} of ${want.length})`)
  expect(want.every((f) => (text.match(new RegExp(`spacing-${px(FILES.findIndex(([x]) => x === f))}:.*seen once`)) || []).length === 1), '[once] dna start counts each file once, however many entries reach it')
  expect(J(scanScope(cfg)) === J({ include: ['app', 'lib', 'pkg/ui', 'app/sub', 'single/one.css', 'tools/gen', 'nowhere'], exclude: ['app/legacy', 'app/deep/skip', 'app/sub/inner', 'lib/vendor/x.css'] }), `[normalise] the entries, normalised, each once (got ${J(scanScope(cfg))})`)
}

// ── 4. spellings: one meaning for both tools, and for doctor's backlog pass ───────────
for (const spelling of ['lib', 'lib/', './lib', 'lib//', './/lib/./', 'lib\\']) {
  const root = project('spelling', { ...TOKENS, 'lib/l.css': src('l.css', 37), 'lib/x/c.tsx': src('c.tsx', 41), 'other/o.css': src('o.css', 43) }, { includePaths: [spelling], tokenSources: ['tokens/t.css'], scale: 4 })
  const { text } = await start(root)
  const { ret } = await audit(root)
  const want = ['lib/l.css', ...(HAS_TS ? ['lib/x/c.tsx'] : [])]
  expect(hasKey(text, 'spacing-37') && !hasKey(text, 'spacing-43') && J(linted(ret)) === J(want) && ret.pathWarnings.length === 0, `[normalise] includePaths ${J([spelling])} means lib for start and for check (linted ${J(linted(ret))})`)
  if (spelling === './lib') {
    const backlog = (await runDoctor({ root })).checks.find((c) => c.id === 'unreviewed-values')?.unreviewedValues.values.find((v) => v.value === 37)
    expect(backlog?.sites === 1 && backlog.firstUse.file === 'lib/l.css', `[normalise] dna doctor's backlog pass finds the usage there too (got ${J(backlog?.firstUse)})`)
  }
}
{
  // `.` is the project root: everything but node_modules
  const root = project('dot', { ...TOKENS, 'a.css': src('a.css', 37), 'deep/b.css': src('b.css', 41), 'node_modules/p/c.css': src('c.css', 43) }, { includePaths: ['.'], tokenSources: ['tokens/t.css'], scale: 4 })
  const { text } = await start(root)
  const { ret } = await audit(root)
  expect(hasKey(text, 'spacing-37') && hasKey(text, 'spacing-41') && !hasKey(text, 'spacing-43') && ['a.css', 'deep/b.css'].every((f) => linted(ret).includes(f)) && !linted(ret).some((f) => f.includes('node_modules')), `[normalise] includePaths ["."] is the project root for both, node_modules left out (linted ${J(linted(ret))})`)
  expect(inScanPaths('deep/b.css', { includePaths: ['.'] }) && inScanPaths('a.css', { includePaths: ['./'] }) && !inScanPaths('node_modules/p/c.css', { includePaths: ['.'] }) && !inScanPaths('deep/b.css', { includePaths: ['.'], excludePaths: ['deep'] }), '[normalise] ...and inScanPaths says so for a single file (the diff-mode test)')
  // an excluded entry, spelled oddly
  const ex = project('exclude-spelling', { ...TOKENS, 'app/a.css': src('a.css', 37), 'app/old/b.css': src('b.css', 41) }, { includePaths: ['app'], excludePaths: ['./app//old/'], tokenSources: ['tokens/t.css'], scale: 4 })
  const s = await start(ex)
  const a = await audit(ex)
  expect(!hasKey(s.text, 'spacing-41') && J(linted(a.ret)) === J(['app/a.css']), '[normalise] an excludePaths entry is normalised the same way, for both')
}
{
  // diff mode (no --audit) asks the same scope of the files git names
  const root = project('diff', { ...TOKENS, 'lib/l.css': src('l.css', 8), 'keep.txt': 'x\n' }, { includePaths: ['./lib/', 'pkg\\ui'], excludePaths: ['lib//old/'], tokenSources: ['tokens/t.css'], scale: 4 })
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), J({ includePaths: ['./lib/', 'pkg\\ui', path.join(root, 'abs')], excludePaths: ['lib//old/'], tokenSources: ['tokens/t.css'], scale: 4 }))
  await start(root)
  const git = (...args) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: root, encoding: 'utf8' })
  git('init', '-q'); git('config', 'maintenance.auto', 'false'); git('config', 'gc.auto', '0'); git('add', '-A'); git('commit', '-qm', 'init')
  for (const [f, n] of [['lib/new.css', 37], ['pkg/ui/n.css', 53], ['abs/n.css', 59], ['lib/old/x.css', 41], ['lib/node_modules/p/y.css', 43], ['other/z.css', 47]]) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), src(f, n)) }
  fs.appendFileSync(path.join(root, 'lib/l.css'), src('l.css', 49))
  const { ret } = await capture(() => runLint({ root }))
  expect(J(linted(ret)) === J(['abs/n.css', 'lib/l.css', 'lib/new.css', 'pkg/ui/n.css']), `[diff mode] a changed and a new file under "./lib/", "pkg\\ui" and an absolute entry are linted; an excluded one, one in node_modules and one outside are not (linted ${J(linted(ret))})`)
}

// ── 5. a file entry ───────────────────────────────────────────────────────────────────
{
  const root = project('file-entry', { ...TOKENS, 'app/one.css': src('one.css', 37), 'app/two.css': src('two.css', 41), 'main.css': src('main.css', 43), 'parts/Part.tsx': 'export const Part = () => <div />\n' }, { includePaths: ['app/one.css', './main.css'], tokenSources: ['tokens/t.css'], scale: 4, inventory: { dirs: ['parts'] } })
  const run = (...args) => spawnSync(process.execPath, [DNA_BIN, ...oldEngine(args)], { cwd: root, encoding: 'utf8' })
  const s = run('start', '--yes'), c = run('check', '--audit'), d = run('doctor'), sim = run('similar', '--audit')
  const all = [s, c, d, sim].map((r) => r.stdout + r.stderr).join('\n')
  expect(!/ENOTDIR|not a directory|\n\s+at .*\(node:/.test(all), '[file entry] start, check --audit, doctor and similar --audit do not crash on an entry that names a file')
  expect(s.status === 0 && c.status === 1 && d.status === 0 && sim.status === 0, `[file entry] ...each ran to its end (start ${s.status}, check ${c.status}, doctor ${d.status}, similar ${sim.status})`)
  const text = fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8')
  expect(hasKey(text, 'spacing-37') && hasKey(text, 'spacing-43') && !hasKey(text, 'spacing-41'), '[file entry] dna start reads that file and not its neighbour')
  expect(/app\/one\.css:1/.test(c.stdout) && /main\.css:1/.test(c.stdout) && !/two\.css/.test(c.stdout), '[file entry] dna check lints that file and not its neighbour')
  expect(!/scan-paths/.test(d.stdout), '[file entry] ...and doctor has nothing to say about a file entry that exists')
}

// ── 6. entries that cannot work are named ─────────────────────────────────────────────
{
  const root = project('problems', { ...TOKENS, 'app/a.css': src('a.css', 37), 'app/[id]/b.css': src('b.css', 41), 'app/x/ui/c.css': src('c.css', 43), 'node_modules/pkg/d.css': src('d.css', 47) }, {
    includePaths: ['app', 'app/[id]', 'srcc', 'app/*/ui', 'node_modules/pkg'], excludePaths: ['app/gone', '**/*.test.css'], tokenSources: ['tokens/t.css'], scale: 4,
  })
  const WANT = [
    "include path 'srcc' does not exist",
    "include path 'app/*/ui' does not exist — entries are literal paths, not patterns: a glob is not expanded",
    "include path 'node_modules/pkg' is inside node_modules — node_modules is never a source, so it reads nothing",
    "exclude path 'app/gone' does not exist",
    "exclude path '**/*.test.css' does not exist — entries are literal paths, not patterns: a glob is not expanded",
  ]
  const { text } = await start(root)
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'ds-lint.config.json'), 'utf8'))
  expect(J(scopeProblems(root, cfg)) === J(WANT), `[doctor] each entry that cannot work is one sentence; a directory whose name holds [ ] is not one (got ${J(scopeProblems(root, cfg))})`)
  const result = await runDoctor({ root })
  const c = result.checks.find((x) => x.id === 'scan-paths')
  expect(c?.status === 'warn' && c.detail === WANT.join('; ') && J(c.scanPathProblems) === J(WANT) && /includePaths/.test(c.fix), `[doctor] dna doctor carries them on a scan-paths line, warn, with a fix (got ${J(c)})`)
  expect(formatDoctor(result).includes(`  ⚠ scan-paths: ${WANT.join('; ')}`), '[doctor] ...printed in the text')
  const a = await audit(root)
  expect(J(a.ret.pathWarnings) === J(WANT) && WANT.every((w) => a.out.includes(`  ⚠ ${w}`)), '[check] dna check prints the same sentences as ⚠ lines, and returns them')
  expect(!hasKey(text, 'spacing-47') && !linted(a.ret).some((f) => f.includes('node_modules')) && hasKey(text, 'spacing-41') && linted(a.ret).includes('app/[id]/b.css'), '[node_modules] an include entry inside node_modules reads nothing, for either tool')
  // a sound config: no line
  const ok = project('sound', { ...TOKENS, 'app/a.css': src('a.css', 37) }, { includePaths: ['app/'], excludePaths: [], tokenSources: ['tokens/t.css'], scale: 4 })
  await start(ok)
  expect(!(await runDoctor({ root: ok })).checks.some((x) => x.id === 'scan-paths') && (await audit(ok)).ret.pathWarnings.length === 0, '[doctor] with every entry sound there is no scan-paths line and no ⚠')
}

// ── 7. node_modules is never a source for the ghost-token usage walk either ───────────
{
  const use = (n) => `.a { color: var(--${n}); }\n`
  const root = project('usage-roots', {
    'tokens/t.css': ':root { --ink: #111111; --used: #222222; --inmodules: #333333; --elsewhere: #444444; --excluded: #555555; }\n',
    'app/ui/a.css': use('ink'),
    'app/lib/a.css': use('used'),
    'app/node_modules/pkg/b.css': use('inmodules'),
    'other/c.css': use('elsewhere'),
    'app/old/d.css': use('excluded'),
  }, { includePaths: ['./app/ui'], excludePaths: ['app/old'], tokenSources: ['tokens/t.css'], scale: 4 })
  await start(root)
  const { ret } = await audit(root)
  const ghosts = ret.warnings.filter((w) => w.rule === 'ghost-tokens').map((w) => w.value)
  const ghost = (n) => ghosts.some((g) => new RegExp(`\\b${n}\\b`).test(g))
  expect(!ghost('ink') && !ghost('used'), `[usage walk] a token used anywhere under the entry's top-level directory is used (ghosts: ${J(ghosts)})`)
  expect(ghost('inmodules'), '[usage walk] a token used only inside node_modules is not')
  expect(ghost('elsewhere'), '[usage walk] the top-level directory of "./app/ui" is app, not the project root: a token used only in other/ is not used')
  expect(!ghost('excluded'), '[usage walk] excludePaths is not applied to the usage walk: a token an excluded file uses is a used token')
}

// ── 8. overlapping entries: each file once ────────────────────────────────────────────
{
  const files = { ...TOKENS, 'app/top.css': '.a { color: #aa0001; }\n', 'app/sub/in.css': '.a { color: #aa0002; }\n' }
  for (const includePaths of [['app', 'app/sub'], ['app/sub', 'app'], ['app', './app', 'app/', 'app/sub/in.css']]) {
    const root = project('overlap', files, { includePaths, tokenSources: ['tokens/t.css'], scale: 4 })
    const { text } = await start(root)
    const { ret } = await audit(root)
    expect(seenCount(text, '#aa0001') === 1 && seenCount(text, '#aa0002') === 1 && ret.coverage.matched === 2, `[once] includePaths ${J(includePaths)}: each file is read once by start and counted once by check (top ${seenCount(text, '#aa0001')}, sub ${seenCount(text, '#aa0002')}, matched ${ret.coverage.matched})`)
  }
}

// ── 9. absolute entries, and entries that leave the project ───────────────────────────
{
  const FILES = { ...TOKENS, 'app/a.css': src('a.css', 37), 'app/old/b.css': src('b.css', 41), 'lib/l.css': src('l.css', 43), 'other/o.css': src('o.css', 47), 'app/page.html': '<b style="top:1px">x</b>\n', 'app/old/page.html': '<b style="top:1px">x</b>\n' }
  const run = async (root, at, includePaths, excludePaths) => {
    fs.writeFileSync(path.join(root, 'ds-lint.config.json'), J({ includePaths, excludePaths, tokenSources: ['tokens/t.css'], scale: 4 }))
    const s = await capture(() => runStart({ yes: true, root: at, force: true }))
    const a = await capture(() => runLint({ root: at, audit: true }))
    return { text: fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8'), linted: linted(a.ret), warnings: a.ret.pathWarnings, ret: s.ret }
  }
  const root = project('absolute', FILES, {})
  // the same directory through the system temp dir as written: on macOS a symlinked spelling of `root`
  const alias = path.join(os.tmpdir(), path.basename(root))
  const rel = await run(root, root, ['app', 'lib'], ['app/old'])
  expect(J(rel.linted) === J(['app/a.css', 'lib/l.css']) && hasKey(rel.text, 'spacing-37') && hasKey(rel.text, 'spacing-43') && !hasKey(rel.text, 'spacing-41') && !hasKey(rel.text, 'spacing-47'), `[control] the relative spelling: app and lib read, app/old excluded (linted ${J(rel.linted)})`)
  for (const [name, at, base] of [['absolute', root, root], ['absolute, the root written through a symlink', root, alias], ['absolute, the project opened through a symlink', alias, root]]) {
    const abs = await run(root, at, [path.join(base, 'app'), `${base}/lib/`], [path.join(base, 'app', 'old') + path.sep])
    expect(abs.text === rel.text && J(abs.linted) === J(rel.linted) && abs.warnings.length === 0, `[${name}] include and exclude entries inside the project behave as the relative ones: same identity, same files linted, no warning (linted ${J(abs.linted)}, warnings ${J(abs.warnings)})`)
    const why = Object.fromEntries((await runDoctor({ root: at })).checks.find((c) => c.id === 'unscanned-styles').unscannedStyles.files.map((f) => [f.path, f.reasons]))
    expect(J(why['app/page.html']) === J(['no resolver for .html']) && J(why['app/old/page.html']) === J(['excluded by excludePaths', 'no resolver for .html']), `[${name}] ...and dna doctor's unscanned-styles reads the entries the same way (got ${J(why)})`)
  }
  const dot = await run(root, root, ['.'], [])
  for (const base of [root, root + path.sep, alias]) {
    const whole = await run(root, root, [base], [])
    expect(whole.text === dot.text && J(whole.linted) === J(dot.linted) && whole.linted.includes('other/o.css') && whole.warnings.length === 0, `[absolute] the project root itself (${base === root ? 'as is' : base === alias ? 'through a symlink' : 'with a trailing separator'}) is "."`)
  }
  const cfgOf = (includePaths, excludePaths = []) => ({ includePaths, excludePaths })
  expect(J(scanScope(cfgOf([path.join(root, 'app'), 'app', root, 'app/../lib', 'lib/x/..', './app/old/../../lib/']), root)) === J({ include: ['app', '.', 'lib'], exclude: [] }), `[normalise] an absolute entry, the root, and a/../b are one entry each with their relative spelling (got ${J(scanScope(cfgOf([path.join(root, 'app'), 'app', root, 'app/../lib', 'lib/x/..', './app/old/../../lib/']), root))})`)
  const viaParent = await run(root, root, ['other/../app', 'lib/nothing/..'], ['app/x/../old'])
  expect(viaParent.text === rel.text && J(viaParent.linted) === J(rel.linted) && viaParent.warnings.length === 0, '[normalise] "other/../app" is app for start and for check, and an exclude entry likewise')
  const missing = await run(root, root, ['app', path.join(root, 'nope'), 'C:\\nope'], [])
  const aliased = await run(root, root, ['app', path.join(alias, 'nope', 'deeper')], [])
  expect(J(aliased.warnings) === J([`include path '${path.join(alias, 'nope', 'deeper')}' does not exist`]), `[absolute] ...also when it is written through a symlink of the root: missing, not outside (got ${J(aliased.warnings)})`)
  if (process.platform !== 'win32') expect(J(missing.warnings) === J([`include path '${path.join(root, 'nope')}' does not exist`, "include path 'C:\\nope' does not exist"]), `[absolute] an absolute entry inside the project that does not exist is "does not exist"; so is a Windows-style one, which is a relative path here (got ${J(missing.warnings)})`)
}
{
  // parent/proj is the project; parent/sibling and parent/loose.css are outside it
  const parent = project('outside', { 'sibling/s.css': src('s.css', 53) + '.u { color: var(--elsewhere); }\n', 'loose.css': src('loose.css', 59) + '.u { color: var(--loose); }\n' }, {})
  const root = path.join(parent, 'proj')
  const files = { 'tokens/t.css': ':root { --ink: #111111; --elsewhere: #222222; --loose: #333333; }\n', 'app/a.css': src('a.css', 37) + '.u { color: var(--ink); }\n', 'app/old/b.css': src('b.css', 41) }
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  const OUT = ['..', '../sibling', 'app/../../sibling', './app/../..', path.join(parent, 'sibling'), parent, path.join(os.tmpdir(), 'dna-scope-no-such-dir', 'x')]
  const EXC = ['../sibling', path.join(parent, 'proj-other')]
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), J({ includePaths: ['app', ...OUT], excludePaths: EXC, tokenSources: ['tokens/t.css'], scale: 4 }))
  const { text } = await start(root)
  const { ret, out } = await audit(root)
  expect(hasKey(text, 'spacing-37') && hasKey(text, 'spacing-41') && !hasKey(text, 'spacing-53') && !hasKey(text, 'spacing-59'), '[outside] dna start reads nothing through an entry that leaves the project (.., ../x, a/../../x, an absolute path elsewhere)')
  expect(J(linted(ret).filter((f) => !f.startsWith('app/'))) === J([]) && linted(ret).includes('app/a.css') && ret.coverage.matched === 2, `[outside] dna check lints nothing there, and counts only the project's files (linted ${J(linted(ret))}, matched ${ret.coverage.matched})`)
  const WANT = [...OUT.map((p) => `include path '${p}' is outside the project — only paths inside the project root are read, so it reads nothing`), ...EXC.map((p) => `exclude path '${p}' is outside the project — only paths inside the project root are read, so it excludes nothing`)]
  const doctor = (await runDoctor({ root })).checks.find((x) => x.id === 'scan-paths')
  expect(J(ret.pathWarnings) === J(WANT) && WANT.every((w) => out.includes(`  ⚠ ${w}`)) && J(doctor?.scanPathProblems) === J(WANT) && !/does not exist/.test(J(WANT)), `[outside] each is named by dna check and dna doctor as outside the project, not as missing (got ${J(ret.pathWarnings)})`)
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'ds-lint.config.json'), 'utf8'))
  expect(J(scanScope(cfg, root)) === J({ include: ['app'], exclude: [] }) && J([...scanFiles(root, cfg)].sort()) === J(['app/a.css', 'app/old/b.css']) && !inScanPaths('../sibling/s.css', cfg, scanScope(cfg, root)), '[outside] such an entry is not in the scope at all')
  const ghosts = ret.warnings.filter((w) => w.rule === 'ghost-tokens').map((w) => w.value)
  expect(J(ghosts) === J(['--elsewhere', '--loose']), `[outside] the ghost-token usage walk does not leave the project: a token used only beside or above it is not used (ghosts: ${J(ghosts)})`)
}

// ── 10. degenerate entries: ignored or honoured, and always named ─────────────────────
{
  const FILES = { ...TOKENS, 'app/a.css': src('a.css', 37), 'app/old/x.css': src('x.css', 41), 'app/old/deep/y.css': src('y.css', 43), 'root.css': src('root.css', 47), '42/n.css': src('n.css', 53), 'null/n.css': src('n.css', 59), 'parts/Part.tsx': 'export const Part = () => <div />\n' }
  const root = project('degenerate', FILES, {
    includePaths: ['app', 42, null, { a: 1 }, '', '  ', 'app/old/deep', 'app/old/x.css'], excludePaths: ['', 7, 'app/old'], tokenSources: ['tokens/t.css'], scale: 4, inventory: { dirs: ['parts'] },
  })
  const WANT = [
    'include path 42 is not a string — entry ignored',
    'include path null is not a string — entry ignored',
    'include path {"a":1} is not a string — entry ignored',
    "include path '' is empty — empty entry ignored",
    "include path '  ' is empty — empty entry ignored",
    "include path 'app/old/deep' is under exclude path 'app/old' — it reads nothing",
    "include path 'app/old/x.css' is under exclude path 'app/old' — it reads nothing",
    "exclude path '' is empty — empty entry ignored",
    'exclude path 7 is not a string — entry ignored',
  ]
  const s = await start(root)
  const a = await audit(root)
  const doctor = (await runDoctor({ root })).checks.find((x) => x.id === 'scan-paths')
  expect(J(a.ret.pathWarnings) === J(WANT) && J(doctor?.scanPathProblems) === J(WANT), `[degenerate] each entry that is ignored or reads nothing is one sentence, in dna check and dna doctor (got ${J(a.ret.pathWarnings)})`)
  expect(J(s.ret.pathWarnings) === J(WANT) && J(s.out.split('\n').filter((l) => /^ {2}⚠ (?:include|exclude) path /.test(l))) === J(WANT.map((w) => `  ⚠ ${w}`)), `[start] dna start prints the same sentences, and returns them (got ${J(s.ret.pathWarnings)})`)
  expect(hasKey(s.text, 'spacing-37') && !hasKey(s.text, 'spacing-47') && J(linted(a.ret)) === J(['app/a.css']), `[degenerate] an empty or non-string entry is ignored: "" is not the project root, as an include or as an exclude (linted ${J(linted(a.ret))})`)
  expect(!hasKey(s.text, 'spacing-53') && !hasKey(s.text, 'spacing-59'), '[degenerate] ...and 42 or null is not read as the directory of that name')
  expect(!hasKey(s.text, 'spacing-41') && !hasKey(s.text, 'spacing-43'), '[degenerate] an include entry under an exclude entry — a directory, or a single file — reads nothing')
  const cli = ['start --force', 'check --audit', 'doctor', 'similar --audit'].map((c) => spawnSync(process.execPath, [DNA_BIN, ...oldEngine(c.split(' '))], { cwd: root, encoding: 'utf8' }))
  expect(!cli.some((r) => /TypeError|ERR_INVALID_ARG_TYPE|\n\s+at .*\(node:/.test(r.stdout + r.stderr)) && J(cli.map((r) => r.status)) === J([0, 1, 0, 0]), `[degenerate] start, check, doctor and similar do not crash on an entry that is not a string (exit ${J(cli.map((r) => r.status))})`)
  expect(WANT.every((w) => cli[0].stdout.includes(`  ⚠ ${w}\n`)) && WANT.every((w) => cli[1].stdout.includes(`  ⚠ ${w}\n`)), '[start] ...and the CLI prints the lines for start as for check')
  // origin/dev: excludePaths [""] excluded nothing. It still excludes nothing.
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), J({ includePaths: ['app'], excludePaths: [''], tokenSources: ['tokens/t.css'], scale: 4 }))
  const e = await start(root)
  const ea = await audit(root)
  expect(hasKey(e.text, 'spacing-37') && hasKey(e.text, 'spacing-41') && J(linted(ea.ret)) === J(['app/a.css', 'app/old/deep/y.css', 'app/old/x.css']) && J(ea.ret.pathWarnings) === J(["exclude path '' is empty — empty entry ignored"]), `[degenerate] excludePaths [""] excludes nothing, and says the entry is ignored (linted ${J(linted(ea.ret))})`)
  // an exclude entry that is the project root is honoured, and named once
  for (const ex of ['.', './', root, root + path.sep]) {
    fs.writeFileSync(path.join(root, 'ds-lint.config.json'), J({ includePaths: ['app', 'root.css'], excludePaths: [ex], tokenSources: ['tokens/t.css'], scale: 4 }))
    const r = await start(root)
    const ra = await audit(root)
    const sentence = `exclude path '${ex}' is the project root — it excludes every file, so nothing is read`
    expect(!hasKey(r.text, 'spacing-37') && !hasKey(r.text, 'spacing-47') && J(linted(ra.ret)) === J([]) && ra.ret.coverage.matched === 0, `[degenerate] excludePaths ${J([ex === '.' || ex === './' ? ex : ex === root ? '<the absolute root>' : '<the absolute root>/'])} is honoured: nothing is read by start or check`)
    expect(J(ra.ret.pathWarnings) === J([sentence]) && J(r.ret.pathWarnings) === J([sentence]) && r.out.includes(`  ⚠ ${sentence}\n`), `[degenerate] ...and it is named once, by check and by start (got ${J(ra.ret.pathWarnings)})`)
  }
  // a sound config: dna start says nothing about paths
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), J({ includePaths: ['app'], excludePaths: ['app/old'], tokenSources: ['tokens/t.css'], scale: 4 }))
  const ok = await start(root)
  expect(!('pathWarnings' in ok.ret) && !/ path '/.test(ok.out), '[start] with every entry sound dna start prints no such line and returns no pathWarnings')
}

// ── 11. dna doctor's backlog pass honours excludePaths ────────────────────────────────
{
  const root = project('backlog-exclude', { ...TOKENS, 'app/a.css': src('a.css', 37), 'app/old/b.css': src('b.css', 41) }, { includePaths: ['app'], excludePaths: [], tokenSources: ['tokens/t.css'], scale: 4 })
  await start(root) // recorded while nothing was excluded: the identity holds 37 and 41
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), J({ includePaths: ['app'], excludePaths: ['app/old'], tokenSources: ['tokens/t.css'], scale: 4 }))
  const values = (await runDoctor({ root })).checks.find((c) => c.id === 'unreviewed-values')?.unreviewedValues.values ?? []
  const sites = (n) => values.find((v) => v.value === n)?.sites
  expect(sites(37) === 1 && sites(41) === 0, `[backlog] a value used only under excludePaths is "not found in the scanned files" for dna doctor (37: ${sites(37)} place(s), 41: ${sites(41)})`)
}

// ── 12. #301 — dna similar reads the shared scope ─────────────────────────────────────
if (HAS_TS) {
  const jsx = (n) => `export const C${n} = () => <div className="p-[${n}px]"><span>x</span></div>\n`
  const files = { ...TOKENS, 'lib/Card.jsx': 'export function Card() { return <div className="rounded p-4"><h2>t</h2><p>b</p></div> }\n', 'app/a.jsx': jsx(37), 'app/old/b.jsx': jsx(41), 'app/node_modules/pkg/c.jsx': jsx(43), 'app/deep/d.jsx': jsx(47) }
  const conf = (includePaths, excludePaths) => ({ includePaths, excludePaths, tokenSources: ['tokens/t.css'], inventory: { dirs: ['lib'] }, scale: 4 })
  const root = project('similar', files, conf(['app'], []))
  await start(root)
  const scannedBy = async (includePaths, excludePaths) => {
    fs.writeFileSync(path.join(root, 'ds-lint.config.json'), J(conf(includePaths, excludePaths)))
    const { out } = await capture(() => runSimilar({ root, audit: true }))
    return { n: JSON.parse(fs.readFileSync(path.join(root, '.dna/state.json'), 'utf8')).lastAudit?.similar?.filesScanned, out }
  }
  const plain = await scannedBy(['app'], [])
  expect(plain.n === 3, `[similar] --audit over includePaths ["app"] reads its three files, and nothing in node_modules (${plain.n}: ${plain.out.trim()})`)
  const excluded = await scannedBy(['app'], ['app/old'])
  expect(excluded.n === 2, `[similar] --audit leaves out a file under excludePaths (${excluded.n})`)
  const spelled = await scannedBy(['./app/', 'app', 'app//deep', 'app/a.jsx', path.join(root, 'app')], ['./app/old/'])
  expect(spelled.n === 2, `[similar] --audit reads each file once however the entries are spelled or overlap (${spelled.n})`)
  // diff mode: the same filter over git's changed files
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), J(conf(['app'], ['app/old'])))
  git('init', '-q', '-b', 'main'); git('config', 'maintenance.auto', 'false'); git('config', 'gc.auto', '0'); git('add', '-A', '-f'); git('commit', '-q', '-m', 'init')
  for (const f of ['app/a.jsx', 'app/old/b.jsx', 'app/node_modules/pkg/c.jsx']) fs.appendFileSync(path.join(root, f), '// changed\n')
  fs.writeFileSync(path.join(root, 'app/old/new.jsx'), jsx(53)) // untracked, excluded
  const diff = await capture(() => runSimilar({ root, audit: false, base: 'HEAD' }))
  expect(/in 1 scanned file\(s\)|across 1 file\(s\)/.test(diff.out), `[similar] diff mode examines the changed file in scope and not the ones under excludePaths or node_modules (${diff.out.trim().split('\n')[0]})`)
}
{
  // dna start's inventory-dir discovery reads the entries normalised
  const root = project('inventory-dirs', { ...TOKENS, 'app/components/Button.jsx': 'export const Button = () => <button className="p-[37px]">b</button>\n', 'app/a.css': src('a.css', 41) }, {})
  const outside = path.join(path.dirname(root), path.basename(root) + '-outside')
  tmps.push(outside)
  fs.mkdirSync(path.join(outside, 'components'), { recursive: true })
  fs.writeFileSync(path.join(outside, 'components/X.jsx'), 'export const X = () => <i />\n')
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), J({ includePaths: [path.join(root, 'app'), '../' + path.basename(outside)], tokenSources: ['tokens/t.css'], scale: 4 }))
  await start(root)
  const dirs = JSON.parse(fs.readFileSync(path.join(root, 'ds-lint.config.json'), 'utf8')).inventory?.dirs
  expect(J(dirs) === J(HAS_TS ? ['app/components'] : undefined), `[inventory dirs] an absolute include entry inside the project is searched as its root-relative path, and one outside the project is not searched (${J(dirs)})`)
}

// ── 13. #301 — a list key that is not a list ──────────────────────────────────────────
{
  const root = project('not-a-list', { ...TOKENS, 'app/a.css': src('a.css', 37), 'app/old/b.css': src('b.css', 41), 'lib/c.css': src('c.css', 43) }, { includePaths: 'app', excludePaths: 'app/old', tokenSources: 'tokens/t.css', scale: 4 })
  const sentences = ['"includePaths" is "app", not a list — read as ["app"]', '"excludePaths" is "app/old", not a list — read as ["app/old"]', '"tokenSources" is "tokens/t.css", not a list — read as ["tokens/t.css"]']
  const s = await start(root)
  const a = await audit(root)
  expect(hasKey(s.text, 'spacing-37') && !hasKey(s.text, 'spacing-41') && !hasKey(s.text, 'spacing-43') && hasKey(s.text, 'ink'), '[not a list] a bare string is a one-entry list for dna start: the include entry is read, the exclude entry is honoured, the token source is read')
  expect(J(linted(a.ret)) === J(['app/a.css']), `[not a list] ...and for dna check (linted ${J(linted(a.ret))})`)
  expect(J(a.ret.pathWarnings) === J(sentences) && J(s.ret.pathWarnings) === J(sentences) && sentences.every((x) => a.out.includes(`  ⚠ ${x}\n`) && s.out.includes(`  ⚠ ${x}\n`)), `[not a list] each is named, by check and by start (got ${J(a.ret.pathWarnings)})`)
  const doc = (await runDoctor({ root })).checks.find((c) => c.id === 'scan-paths')
  expect(doc?.status === 'warn' && J(doc.scanPathProblems) === J(sentences) && /"tokenSources" is a list/.test(doc.fix), `[not a list] dna doctor's scan-paths line carries the same sentences (${J(doc?.scanPathProblems)})`)
  expect(J(scopeProblems(root, { includePaths: 5, excludePaths: { a: 1 }, tokenSources: null })) === J(['"includePaths" is 5, not a list — ignored, so no file is read', '"excludePaths" is {"a":1}, not a list — ignored, so nothing is excluded', '"tokenSources" is null, not a list — ignored, so no token source is read']), `[not a list] a number, an object and null are named and ignored (${J(scopeProblems(root, { includePaths: 5, excludePaths: { a: 1 }, tokenSources: null }))})`)
  expect(J(scanScope({ includePaths: 5, excludePaths: { a: 1 } }, root)) === J({ include: [], exclude: [] }) && J(scanScope({ includePaths: './app/' }, root)) === J({ include: ['app'], exclude: [] }), '[not a list] scanScope: a bare string is one entry, anything else that is not a list is none')
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), J({ includePaths: 5, excludePaths: { a: 1 }, tokenSources: 7, scale: 4 }))
  const cfg = loadConfig(root)
  expect(J([cfg.includePaths, cfg.excludePaths, cfg.tokenSources]) === J([[], [], []]), '[not a list] the loaded config holds lists, so no reader meets anything else')
  const cli = ['start --force', 'check --audit', 'doctor', 'similar --audit'].map((c) => spawnSync(process.execPath, [DNA_BIN, ...oldEngine(c.split(' '))], { cwd: root, encoding: 'utf8' }))
  expect(!cli.some((r) => /TypeError|is not iterable|\n\s+at .*\(node:/.test(r.stdout + r.stderr)), `[not a list] start, check, doctor and similar do not crash on a number or an object (exit ${J(cli.map((r) => r.status))})`)
  expect(cli[1].stdout.includes('  ⚠ "includePaths" is 5, not a list — ignored, so no file is read'), '[not a list] ...and dna check names it')
  // a config key named like the tool's own record is just an unknown key
  for (const own of [5, ['x'], [['includePaths', 'zzz']]]) {
    fs.writeFileSync(path.join(root, 'ds-lint.config.json'), J({ includePaths: ['app'], tokenSources: ['tokens/t.css'], scale: 4, notLists: own }))
    const r = spawnSync(process.execPath, [DNA_BIN, ...oldEngine(['check', '--audit'])], { cwd: root, encoding: 'utf8' })
    expect(!/TypeError|not a list|\n\s+at .*\(node:/.test(r.stdout + r.stderr) && r.status === 1 && J(scopeProblems(root, loadConfig(root))) === J([]), `[not a list] a config holding "notLists": ${J(own)} changes nothing and crashes nothing (exit ${r.status})`)
  }
  // a sound config carries no trace of this
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), J({ includePaths: ['app'], tokenSources: ['tokens/t.css'], scale: 4 }))
  expect(Object.getOwnPropertySymbols(loadConfig(root)).length === 0 && J(scopeProblems(root, loadConfig(root))) === J([]), '[not a list] a config whose keys are lists is loaded as it was, with no problem')
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `\n✗ scope-agreement: ${failures} failure(s)\n` : '\n✓ scope-agreement: all checks passed\n')
process.exit(failures ? 1 : 0)
