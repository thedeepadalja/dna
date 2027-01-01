#!/usr/bin/env node
/**
 * Issue #618 (ADR-0006 "Declared in this change") — learned engine, diff, hook and `--base` mode:
 * a value legal only through a declaration the change itself adds is a WARNING naming the
 * declaration, never silently legal and never an error; a change that removes declared values is
 * judged against the base's declared axis.
 *
 *   [sources]   every declaration source, each in diff, hook (staged) and `--base` mode: an SCSS
 *               `$var`, a Less `@var`, a TS theme key, a token-source custom property, an `@theme`
 *               entry, a DTCG token, a Tailwind config step, an identity entry (`dna allow`; #720: its
 *               line says the allow is recorded but not committed, and offers no second `dna allow`)
 *   [control]   the same use with no declaration is an error; a change touching no declaration file
 *               prints no #618 line and has no `countRose.declarations`
 *   [legal]     a value already declared at the base, declared again in the change: no warning
 *   [removed]   deleting a step (4 → 3, the axis stays dense) keeps the near miss an error, named
 *               against the base; the hook and `--base` alike
 *   [edited]    a declaration changed in place (12px → 13px) and the new value used: a warning
 *   [moved]     a declaration moved between files: nothing added, nothing removed, legal
 *   [test-gen]  a declaration in a test file (#641) or a generated file (#640) still declares: a
 *               use of it in real code warns
 *   [tailwind]  a Tailwind config step that is not a literal is named as not compared
 *   [json]      `check --json`: `countRose.declarations`, `declaredInChange` on the finding
 *   [escape]    a declaring file named with control and format characters is shown escaped
 *   [audit]     `--audit` is unchanged: the declaration is part of the system, no warning
 *   [old]       the old engine is unchanged
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { runLint } from '../core/index.mjs'
import { NEAR_MISS } from '../core/judge.mjs'
import { combineVerdicts, declaredKeys, IN_CHANGE, AGAINST_BASE } from '../core/declared-in-change.mjs'
// #658 — this file tests another mechanism on near misses that block: the pre-0.2.40 block policy ("block": "all")
const pre658 = (c) => (c?.engine === 'learned' && !c.rules?.['off-system-near-miss'] ? { ...c, rules: { ...(c.rules ?? {}), 'off-system-near-miss': { block: 'all' } } } : c)

let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ndeclared in this change: a value legal only through a declaration the change adds warns (issue #618)')

const J = JSON.stringify
const CONFIG = ['ds-lint', 'config', 'json'].join('.')
const TW = ['tailwind', 'config', 'js'].join('.')
const BIN = new URL('../bin/dna.mjs', import.meta.url).pathname
const tmps = []
const w = (root, f, c) => { const p = path.join(root, f); if (c === null) { fs.rmSync(p, { force: true }); return } fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c) }
const git = (root, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' })
async function lint(opts) {
  const log = console.log, err = console.error, write = process.stderr.write
  const out = []
  console.log = (...a) => out.push(a.join(' ')); console.error = (...a) => out.push(a.join(' '))
  process.stderr.write = (s) => { out.push(String(s)); return true }
  try { const r = await runLint(opts); r.printed = out.join('\n'); return r } finally { console.log = log; console.error = err; process.stderr.write = write }
}
const shown = (r) => `code ${r.code}\n${r.printed}`

const VARS = '$spacing-s: 12px;\n$spacing-m: 16px;\n$spacing-l: 24px;\n'
const BASE = { 'sass/_vars.scss': VARS, 'ui/app.ts': 'export const x = 1\n' }
for (let i = 0; i < 12; i++) BASE[`sass/_p${i}.scss`] = `.p${i} { padding: 12px; margin: 24px; gap: 16px; }\n`
const USE = { 'sass/_new.scss': '.n { padding: 22px; }\n' }

/** A committed base project (usage recorded by an audit), then `change` written (null deletes) and
 *  judged in `mode`: `diff` (working tree vs HEAD), `hook` (staged vs HEAD), `base` (a branch's
 *  commit vs main). */
async function scenario({ files = {}, config = {}, change, mode = 'diff', start = false, untrackedDna = false, beforeBase, after }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-618-'))
  tmps.push(root)
  for (const [f, c] of Object.entries({ ...BASE, ...files })) w(root, f, c)
  w(root, CONFIG, JSON.stringify(pre658({ engine: 'learned', includePaths: ['sass', 'ui'], tokenSources: [], ...config })))
  git(root, 'init', '-q', '-b', 'main')
  if (start) { const st = spawnSync(process.execPath, [BIN, 'start', '--yes'], { cwd: root, encoding: 'utf8' }); if (st.status !== 0) throw new Error(st.stderr) }
  if (beforeBase) beforeBase(root)
  // the base's audit in a process of its own: Node imports a Tailwind config once per process, so
  // the change's edit of it is read by the run below as a fresh CLI run reads it
  const au = spawnSync(process.execPath, [BIN, 'check', '--audit', '--only=lint'], { cwd: root, encoding: 'utf8' })
  if (au.status > 1) throw new Error(au.stderr + au.stdout)
  git(root, 'add', '-A')
  if (untrackedDna) git(root, 'rm', '-r', '-q', '--cached', '.dna')
  git(root, 'commit', '-qm', 'base')
  if (mode === 'base') git(root, 'checkout', '-q', '-b', 'feat')
  for (const [f, c] of Object.entries(change)) w(root, f, c)
  if (after) after(root)
  if (mode === 'hook') { git(root, 'add', '-A'); return { root, r: await lint({ root, base: 'HEAD', staged: true }) } }
  if (mode === 'base') { git(root, 'add', '-A'); if (untrackedDna) git(root, 'rm', '-r', '-q', '--cached', '.dna'); git(root, 'commit', '-qm', 'change'); return { root, r: await lint({ root, base: 'main' }) } }
  return { root, r: await lint({ root }) }
}
const useOf = (r, file = 'sass/_new.scss') => [...r.errors, ...r.warnings].filter((f) => f.file === file && f.rule !== 'ds-lint-ignore-syntax')
/** the use is one warning, held, naming `at` */
function held(r, at, file) {
  const u = useOf(r, file)
  return r.code === 0 && !r.errors.length && u.length === 1 && u[0].declaredInChange?.at?.[0]?.file === at && /declared in this change \(#618\)/.test(r.printed) && /(?:declared in this change|already allowed) at /.test(r.printed)
}

// ── [control] ────────────────────────────────────────────────────────────────────────────────
for (const mode of ['diff', 'hook', 'base']) {
  const { r } = await scenario({ change: USE, mode })
  const u = useOf(r)
  expect(r.code === 1 && u.length === 1 && u[0].rule === NEAR_MISS && r.errors.includes(u[0]), `[control] ${mode}: a new 22px use is a near-miss error of the declared 24px`, shown(r))
  expect(!/#618/.test(r.printed) && r.countRose && r.countRose.declarations === undefined, `[control] ${mode}: a change touching no declaration file prints no #618 line and has no countRose.declarations`, J(r.countRose))
}

// ── [sources] ────────────────────────────────────────────────────────────────────────────────
const SOURCES = [
  { name: 'SCSS $var', change: { 'sass/_new.scss': '$spacing-x: 22px;\n.n { padding: 22px; }\n' }, at: 'sass/_new.scss', line: 1 },
  { name: 'Less @var', change: { ...USE, 'sass/_v.less': '@spacing-x: 22px;\n' }, at: 'sass/_v.less', line: 1 },
  { name: 'TS theme key', change: { ...USE, 'ui/theme.ts': "export const theme = {\n  spacing: { x: '22px' },\n}\n" }, at: 'ui/theme.ts', line: 2 },
  { name: 'token-source custom property', files: { 'tokens.css': ':root { --brand: #e11d4a; }\n' }, config: { tokenSources: ['tokens.css'] }, change: { ...USE, 'tokens.css': ':root {\n  --brand: #e11d4a;\n  --spacing-x: 22px;\n}\n' }, at: 'tokens.css', line: 3 },
  { name: '@theme entry', files: { 'tokens.css': '@theme {\n  --color-ink: #111111;\n}\n' }, config: { tokenSources: ['tokens.css'] }, change: { ...USE, 'tokens.css': '@theme {\n  --color-ink: #111111;\n  --spacing-x: 22px;\n}\n' }, at: 'tokens.css', line: 3 },
  { name: 'DTCG token', files: { 'tokens.json': J({ spacing: { s: { $type: 'dimension', $value: '12px' } } }) }, config: { tokenSources: ['tokens.json'] }, change: { ...USE, 'tokens.json': J({ spacing: { s: { $type: 'dimension', $value: '12px' }, x: { $type: 'dimension', $value: '22px' } } }) }, at: 'tokens.json' },
  { name: 'Tailwind config step', files: { [TW]: "module.exports = { content: [], theme: { extend: { spacing: { s: '12px' } } } }\n" }, config: { tokenSources: [TW] }, change: { ...USE, [TW]: "module.exports = { content: [], theme: { extend: { spacing: { s: '12px', gutter: '22px' } } } }\n" }, at: TW },
]
for (const s of SOURCES) {
  for (const mode of ['diff', 'hook', 'base']) {
    const { r } = await scenario({ files: s.files, config: s.config, change: s.change, mode })
    const u = useOf(r)[0]
    expect(held(r, s.at) && (s.line == null || u.declaredInChange.at[0].line === s.line) && u.rule === NEAR_MISS && J(r.countRose?.declarations?.added?.map((a) => [a.axis, a.value])) === J([['spacing', '22px']]) && r.countRose.declarations.held === 1, `[sources] ${s.name}, ${mode}: the 22px use is a warning naming ${s.at}${s.line ? `:${s.line}` : ''}, not an error, and the ℹ line counts 1 value declared`, shown(r))
  }
}
// identity: `dna allow spacing 22` written in the change
for (const mode of ['diff', 'hook', 'base']) {
  const { r } = await scenario({
    start: true, mode, change: USE,
    after: (root) => { const a = spawnSync(process.execPath, [BIN, 'allow', '--everywhere', 'spacing', '22', '--why', 'agent'], { cwd: root, encoding: 'utf8' }); if (a.status !== 0) throw new Error(a.stderr + a.stdout) },
  })
  expect(held(r, '.dna/identity.yaml'), `[sources] identity entry (dna allow spacing 22 in the change), ${mode}: a warning naming .dna/identity.yaml`, shown(r))
  // #720 — the allow is already made: the line says it is not in the base yet, and offers no second `dna allow`
  const line = r.printed.split('\n').find((l) => l.includes('sass/_new.scss:1')) ?? ''
  const why = mode === 'base' ? /spacing 22px already allowed at \.dna\/identity\.yaml, but the allow is not in the base yet/ : /spacing 22px already allowed at \.dna\/identity\.yaml, but the allow is recorded, not committed yet: commit \.dna\/identity\.yaml/
  expect(why.test(line) && !/to keep it: dna allow/.test(line), `[sources] identity entry, ${mode}: the line says the allow is ${mode === 'base' ? 'not in the base yet' : 'recorded but not committed'}, with no "to keep it: dna allow" (#720)`, line)
}

// an untracked identity (dna start, `.dna` kept out of git — the corpus replay's shape) is this
// checkout's own: not part of the change, so nothing it declares is "declared in this change"
for (const mode of ['diff', 'base']) {
  const allowed = (root) => { const a = spawnSync(process.execPath, [BIN, 'allow', '--everywhere', 'spacing', '22', '--why', 'kept'], { cwd: root, encoding: 'utf8' }); if (a.status !== 0) throw new Error(a.stderr + a.stdout) }
  const { r } = await scenario({ start: true, untrackedDna: true, mode, change: USE, beforeBase: allowed })
  expect(r.code === 0 && useOf(r).length === 0 && !/#618/.test(r.printed) && r.countRose.declarations === undefined, `[sources] an untracked .dna/identity.yaml is not part of the change, ${mode}: 22px adopted there before the change stays legal, no #618 line`, shown(r))
}

// ── [legal] decision 3: already legal at the base by another declaration ──────────────────────
{
  const { r } = await scenario({ files: { 'sass/_vars.scss': VARS + '$spacing-gutter: 22px;\n' }, change: { 'sass/_new.scss': '$spacing-y: 22px;\n.n { padding: 22px; }\n' } })
  expect(r.code === 0 && useOf(r).length === 0 && !/#618/.test(r.printed) && r.countRose.declarations === undefined, '[legal] a value the base already declares, declared again in the change, is legal: no warning, nothing added', shown(r))
}

// ── [removed] deleting a step of a dense axis keeps its near miss an error ────────────────────
for (const mode of ['diff', 'hook', 'base']) {
  const FOUR = '$spacing-s: 12px;\n$spacing-m: 16px;\n$spacing-l: 24px;\n$spacing-xl: 32px;\n'
  const { r } = await scenario({ mode, files: { 'sass/_vars.scss': FOUR }, change: { 'sass/_vars.scss': '$spacing-s: 12px;\n$spacing-l: 24px;\n$spacing-xl: 32px;\n', 'sass/_new.scss': '.n { padding: 15px; }\n' } })
  const u = useOf(r)
  expect(r.code === 1 && u.length === 1 && u[0].rule === NEAR_MISS && r.errors.includes(u[0]) && J(u[0].judgedAgainstBase) === J({ removed: [{ value: '16px', at: { file: 'sass/_vars.scss', line: 2 } }] }) && /judged against the base's declared spacing: this change removes 16px \(sass\/_vars\.scss:2\)/.test(r.printed), `[removed] ${mode}: 15px after deleting 16px is still "did you mean 16px", an error, judged against the base`, shown(r))
  expect(J(r.countRose?.declarations?.removed) === J([{ axis: 'spacing', value: '16px', at: [{ file: 'sass/_vars.scss', line: 2 }] }]) && r.countRose.declarations.judgedAgainstBase === 1 && /was at sass\/_vars\.scss:2/.test(r.printed), `[removed] ${mode}: the ℹ line and countRose.declarations name the removed step`, J(r.countRose?.declarations))
}

// ── [removed] a whole declaration file deleted (a token source and an SCSS file) ────────────────
for (const mode of ['diff', 'hook', 'base']) {
  const { r } = await scenario({ mode, files: { 'sass/_xl.scss': '$spacing-xl: 32px;\n', 'tokens.css': ':root { --spacing-huge: 64px; }\n' }, config: { tokenSources: ['tokens.css'] }, change: { 'sass/_xl.scss': null, 'tokens.css': null, 'sass/_new.scss': '.n { padding: 31px; margin: 63px; }\n' } })
  const u = useOf(r)
  expect(r.code === 1 && u.length === 2 && u.every((f) => f.rule === NEAR_MISS && r.errors.includes(f) && f.judgedAgainstBase) && J(r.countRose?.declarations?.removed?.map((x) => [x.value, x.at[0].file]).sort()) === J([['32px', 'sass/_xl.scss'], ['64px', 'tokens.css']]) && J(u.map((f) => f.judgedAgainstBase.removed.map((x) => x.value))) === J([['32px'], ['64px']]), `[removed] ${mode}: deleting a whole declaration file (an SCSS file, a token source) keeps 31px and 63px near-miss errors of the base's 32px and 64px`, shown(r))
}

// ── [bounded] many changed files that declare nothing cost no base model ────────────────────────
{
  const many = { ...USE }
  for (let i = 0; i < 3000; i++) many[`other/f${i}.txt`] = 'x\n'
  const t0 = Date.now()
  const { r } = await scenario({ change: many })
  const ms = Date.now() - t0
  expect(r.code === 1 && !/#618/.test(r.printed) && r.countRose.declarations === undefined && ms < 30000, `[bounded] 3,000 untracked files that declare nothing: no #618 line, nothing compared (${ms} ms for the whole scenario)`, shown(r))
}

// ── [edited] a declaration changed in place ─────────────────────────────────────────────────────
for (const mode of ['diff', 'hook', 'base']) {
  const { r } = await scenario({ mode, change: { 'sass/_vars.scss': '$spacing-s: 13px;\n$spacing-m: 16px;\n$spacing-l: 24px;\n', 'sass/_new.scss': '.n { padding: 13px; }\n' } })
  const d = r.countRose?.declarations
  expect(held(r, 'sass/_vars.scss') && J(d?.added?.map((a) => a.value)) === J(['13px']) && J(d?.removed?.map((a) => a.value)) === J(['12px']), `[edited] ${mode}: 12px → 13px in place is one removed and one added; the new 13px use warns`, shown(r))
}

// ── [moved] a declaration moved between files ─────────────────────────────────────────────────
{
  const { r } = await scenario({ change: { 'sass/_vars.scss': '$spacing-s: 12px;\n$spacing-l: 24px;\n', 'sass/_new.scss': '$spacing-m: 16px;\n.n { padding: 16px; }\n' } })
  expect(r.code === 0 && useOf(r).length === 0 && r.countRose.declarations === undefined, '[moved] moving $spacing-m between files adds and removes nothing: 16px stays legal, no line', shown(r))
}

// ── [test-gen] a declaration in a file dna does not judge still declares ──────────────────────
{
  const t = await scenario({ change: { ...USE, 'sass/__tests__/_t.scss': '$spacing-x: 22px;\n' } })
  expect(held(t.r, 'sass/__tests__/_t.scss'), '[test-gen] a $var declared in a test file (#641) and used in real code warns, naming the test file', shown(t.r))
  const g = await scenario({ change: { ...USE, 'sass/_gen.scss': '// @generated — do not edit\n$spacing-x: 22px;\n' } })
  expect(held(g.r, 'sass/_gen.scss'), '[test-gen] a $var declared in a generated file (#640) and used in real code warns, naming it', shown(g.r))
}

// ── [tailwind] a step the config declares only through code dna runs (an import, a preset, a computed
// value) is not known at the base: a use legal only through it is held at warn, whichever file changed
{
  const SPACING = "module.exports = { s: '12px', m: '16px', l: '24px' }\n"
  const IMPORTING = "module.exports = { content: [], theme: { extend: { spacing: require('./spacing.cjs') } } }\n"
  const heldUnseen = (r, name) => {
    const u = useOf(r)
    return r.code === 0 && !r.errors.length && u.length === 1 && u[0].declaredInChange?.notKnownAtBase === true && /only through code dna runs but does not read/.test(r.printed) && new RegExp(`Tailwind config step\\(s\\) of tailwind\\.config\\.js dna sees only by running it \\([^)]*spacing ${name} 22px`).test(r.printed) && r.countRose?.declarations?.notKnownAtBase?.held === 1
  }
  for (const mode of ['diff', 'hook', 'base']) {
    // control: the imported module unchanged, a new 22px use is the near miss it always was
    const c = await scenario({ mode, files: { [TW]: IMPORTING, 'spacing.cjs': SPACING }, config: { tokenSources: [TW] }, change: USE })
    expect(c.r.code === 1 && useOf(c.r).length === 1 && c.r.errors.includes(useOf(c.r)[0]) && !/#618/.test(c.r.printed), `[tailwind] imported module, ${mode}: control — a new 22px use is an error, and no #618 line`, shown(c.r))
    // the review's repro: x: '22px' added to the imported module (the config itself unchanged)
    const { r } = await scenario({ mode, files: { [TW]: IMPORTING, 'spacing.cjs': SPACING }, config: { tokenSources: [TW] }, change: { ...USE, 'spacing.cjs': "module.exports = { s: '12px', m: '16px', l: '24px', x: '22px' }\n" } })
    expect(heldUnseen(r, 'x'), `[tailwind] imported module, ${mode}: 22px legal only through a step the config imports is held at warn and named, never silently legal`, shown(r))
  }
  // a use of a default step in a project whose config imports its steps: nothing held, no line
  const quiet = await scenario({ files: { [TW]: IMPORTING, 'spacing.cjs': SPACING }, config: { tokenSources: [TW] }, change: { 'sass/_new.scss': '.n { padding: 20px; }\n' } })
  expect(quiet.r.code === 0 && useOf(quiet.r).length === 0 && !/#618/.test(quiet.r.printed) && quiet.r.countRose.declarations === undefined, '[tailwind] a change whose uses depend on no step the config imports: no warning, no #618 line', shown(quiet.r))
  // a preset the config names
  const p = await scenario({ files: { [TW]: "module.exports = { content: [], presets: [require('./preset.cjs')], theme: { extend: { spacing: require('./spacing.cjs') } } }\n", 'preset.cjs': "module.exports = { theme: {} }\n", 'spacing.cjs': SPACING }, config: { tokenSources: [TW] }, change: { ...USE, 'spacing.cjs': "module.exports = { s: '12px', m: '16px', l: '24px', x: '22px' }\n" } })
  expect(p.r.code === 0 && useOf(p.r).length === 1 && useOf(p.r)[0].declaredInChange?.notKnownAtBase === true, '[tailwind] a config with a preset, its steps imported: 22px added to the import is held at warn', shown(p.r))
  // a computed step, the config itself edited
  const { r } = await scenario({
    files: { [TW]: "module.exports = { content: [], theme: { extend: { spacing: { s: '12px' } } } }\n" }, config: { tokenSources: [TW] },
    change: { ...USE, [TW]: "const g = ['22', 'px'].join('')\nmodule.exports = { content: [], theme: { extend: { spacing: { s: '12px', gutter: g } } } }\n" },
  })
  expect(heldUnseen(r, 'gutter'), '[tailwind] a computed config step (not a literal) is held at warn and named, never assumed unchanged', shown(r))
}

// ── [moved] removals are judged by value (review round 2: no move detection) ─────────────────────
for (const mode of ['diff', 'hook', 'base']) {
  // moved byte for byte, or copied, to a path dna does not read: the values left the system
  for (const [what, change] of [
    ['moved byte for byte to archive/ (not read)', { 'sass/_vars.scss': null, 'archive/_vars.scss': VARS }],
    ['deleted while an identical copy sits in docs/ (not read)', { 'sass/_vars.scss': null, 'docs/_vars.scss': VARS }],
  ]) {
    const { r } = await scenario({ mode, change: { ...change, 'sass/_new.scss': '.n { padding: 15px; }\n' } })
    const u = useOf(r)
    expect(r.code === 1 && u.length === 1 && u[0].rule === NEAR_MISS && r.errors.includes(u[0]) && u[0].judgedAgainstBase && !/moved unchanged/.test(r.printed), `[moved] ${mode}: _vars.scss ${what}: 15px is still "did you mean 16px", an error judged against the base`, shown(r))
  }
  // moved between two paths the head reads: the same values are declared, nothing added or removed
  const { r } = await scenario({ mode, change: { 'sass/_vars.scss': null, 'sass/x/_vars.scss': VARS, 'sass/_new.scss': '.n { padding: 16px; }\n' } })
  expect(r.code === 0 && useOf(r).length === 0 && !/#618/.test(r.printed) && r.countRose.declarations === undefined, `[moved] ${mode}: _vars.scss moved to sass/x/ (read at the head): 16px stays legal, no #618 line`, shown(r))
}

// ── [json] check --json carries the fields ──────────────────────────────────────────────────────
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-618-json-'))
  tmps.push(root)
  for (const [f, c] of Object.entries(BASE)) w(root, f, c)
  w(root, CONFIG, J(pre658({ engine: 'learned', includePaths: ['sass', 'ui'], tokenSources: [] })))
  git(root, 'init', '-q', '-b', 'main')
  await lint({ root, audit: true })
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'base')
  w(root, 'sass/_new.scss', '$spacing-x: 22px;\n.n { padding: 22px; }\n')
  const out = spawnSync(process.execPath, [BIN, 'check', '--json', '--only=lint'], { cwd: root, encoding: 'utf8' })
  let doc = null
  try { doc = JSON.parse(out.stdout) } catch { /* named below */ }
  const lintStep = doc?.lint ?? doc
  const f = (lintStep?.findings ?? []).find((x) => x.file === 'sass/_new.scss')
  expect(out.status === 0 && f?.severity === 'warn' && J(f.declaredInChange) === J({ at: [{ file: 'sass/_new.scss', line: 1 }], values: ['22px'] }) && J(lintStep?.countRose?.declarations?.added) === J([{ axis: 'spacing', value: '22px', at: [{ file: 'sass/_new.scss', line: 1 }] }]), '[json] check --json: the finding is a warning with declaredInChange, and countRose.declarations lists the value', out.stdout.slice(0, 3000) + out.stderr)
}

// ── [escape] the declaring file's name is shown escaped ───────────────────────────────────────
{
  const odd = 'sass/_a\u0007‮b.scss'
  const { r } = await scenario({ change: { ...USE, [odd]: '$spacing-x: 22px;\n' } })
  const ours = r.printed.split('\n').filter((l) => /declared in this change/.test(l))
  expect(held(r, odd) && ours.length === 2 && ours.every((l) => l.includes('sass/_a\\u0007\\u202eb.scss') && !l.includes('\u0007') && !l.includes('‮')), '[escape] a declaring file named with a control and a format character is shown escaped, by code point, on the finding and on the ℹ line', shown(r))
}

// ── [audit] unchanged ──────────────────────────────────────────────────────────────────────────
{
  const { root } = await scenario({ change: { 'sass/_new.scss': '$spacing-x: 22px;\n.n { padding: 22px; }\n' } })
  const a = await lint({ root, audit: true })
  expect(a.code === 0 && useOf(a).length === 0 && a.countRose === undefined && !/#618/.test(a.printed), '[audit] --audit judges the repository as a whole: the declaration is part of the system, no warning, no #618 line', shown(a))
}

// ── [old] the old engine is unchanged ────────────────────────────────────────────────────────
{
  const { r } = await scenario({ config: { engine: 'old' }, change: { 'sass/_new.scss': '$spacing-x: 22px;\n.n { padding: 22px; }\n' } })
  expect(r.countRose === undefined && !/#618|declared in this change/.test(r.printed) && useOf(r).every((f) => f.declaredInChange === undefined), '[old] the old engine: no #618 line, no countRose, no declaredInChange', shown(r))
}

// ── [unit] combineVerdicts ────────────────────────────────────────────────────────────────────
{
  const sev = (rule) => (rule === NEAR_MISS ? 'error' : 'warn')
  const D = (spacing) => declaredKeys({ spacing: spacing.map((px) => ({ px, origin: 'source', at: { file: 'v.scss', line: px } })), fontSize: [], radius: [], color: { values: [] }, fontFamily: new Map() })
  const change = (h, b) => { const H = D(h), B = D(b); const minus = (x, y) => Object.fromEntries(Object.keys(x).map((k) => [k, new Map([...x[k]].filter(([key]) => !y[k].has(key)))])); return { added: minus(H, B), removed: minus(B, H) } }
  const nm = { rule: NEAR_MISS, value: 'p → near' }, un = { rule: 'unusual-value', value: 'p → unusual' }
  const fact = { kind: 'spacing', px: 22 }
  const a = combineVerdicts([], [nm], fact, change([12, 22], [12]), sev)
  expect(a.length === 1 && a[0][IN_CHANGE]?.at?.[0]?.line === 22, '[unit] legal at the head through an added declaration of the value: the base finding, IN_CHANGE', J(a))
  const b = combineVerdicts([], [nm], fact, change([12], [12, 16]), sev)
  expect(b.length === 1 && b[0][AGAINST_BASE] && !b[0][IN_CHANGE], '[unit] legal at the head only because the axis lost a declaration: the base finding, AGAINST_BASE', J(b))
  const c = combineVerdicts([un], [nm], fact, change([12], [12, 16]), sev)
  expect(c.length === 1 && c[0].rule === NEAR_MISS && c[0][AGAINST_BASE], '[unit] a warning at the head, an error at the base: the base\'s', J(c))
  const d = combineVerdicts([nm], [un], fact, change([12, 23], [12]), sev)
  expect(d.length === 1 && d[0] === nm, '[unit] the head\'s finding is the more severe: kept as it is', J(d))
  const e = combineVerdicts([], [], fact, change([12, 22], [12]), sev)
  expect(e.length === 0, '[unit] legal at the base: nothing (a value legal another way never warns)', J(e))
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
if (failures) { console.log(`\n✗ ${failures} failure(s)`); process.exit(1) }
console.log('\n✓ declared in this change — warned, judged against the base, never silent.')
