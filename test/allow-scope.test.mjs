#!/usr/bin/env node
/**
 * Issue #692 — `dna allow` has a scope: a one-off exception is legal where it was approved, and
 * a finding everywhere else. And (E6) a `ds-lint-ignore` never adds to the identity.
 *
 *   A. the team-test repro (C/repro/allow-scope.sh): values allowed for one banner (colour,
 *      spacing, type, radius) with no flag are recorded with `in: "<the banner file>"`; the banner
 *      passes, an unrelated new file using the same values fails, and each of its findings names
 *      where the value IS allowed. Old engine (errors) and learned engine.
 *   B. `--everywhere` writes `in: "*"` and the value is legal in every file; `--in <folder>`
 *      covers the files under it; a second allow widens the entry's `in` in place.
 *   C. refusals, nothing written: --in outside the project, --in with --everywhere, a value no
 *      file uses and no flag, --in on a colour family; and --in a file not written yet is accepted.
 *   D. upgrade: an identity written by 0.2.35 (a `dna allow` entry with no `in`) keeps every allow
 *      legal in every file; `dna doctor` names it (allow-scope).
 *   E. `in` paths from a committed identity are data: absolute, `..`, backslash → cover no file,
 *      named by check (⚠) and doctor; the value is still a finding.
 *   F. `dna start --force` keeps `in`, and a scoped spacing step is not added to `spacingScale`.
 *   G. a rename in the hook: the allowed file moved with an edit is still covered (base path).
 *   H. E6 — a colour used only on a `ds-lint-ignore-line` is not recorded by `dna start` (named
 *      as an `ignored-only-usage` skip), so a new file using it is a finding.
 *   I. a font family: the same split (the primary family read as the rule reads it).
 *   J. the default scope: a staged file that uses the value → only the staged files; a use under an
 *      ignore is left out (named); with no change using it, every file that does, named on its own line.
 *   K. an allow never narrows an every-file entry it takes in place (kept, said); --in does, said.
 *   L. a project in a subfolder of a repository: the default still reads git.
 *   M. a staged scoped allow beside a committed one: no false "declared in this change".
 *   N. an ignore over a value allowed in its file is judged with that file's system (both engines).
 *   O. a scoped allow under a new name never makes `dna start --force` drop the from-code entry.
 *   (E also: an empty `in` — `in: ""` or a bare `in:` — covers no file, and is named.)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nallow-scope (issue #692) — an allowed value is legal where it was approved, a finding elsewhere')

const scratch = []
const ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }
delete ENV.DNA_HOOK
const run = (cwd, args, env = {}) => spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', env: { ...ENV, ...env } })
const out = (r) => `${r.stdout}${r.stderr}`
const git = (cwd, ...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', env: ENV })
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text) }
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8')
const IDENTITY = '.dna/identity.yaml'
const BANNER = 'app/components/banner.css'
const BANNER_CSS = '.banner { background: #ff5a1f; padding: 18px; font-size: 13px; border-radius: 7px; }\n'

function project(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dna-692-${name}-`))
  scratch.push(dir)
  write(dir, 'package.json', '{ "name": "fx-692", "private": true }\n')
  write(dir, 'app/tokens.css', ':root { --color-primary: #0d9488; --color-text: #1f2937; --space-2: 8px; }\n.card { border-radius: 4px; font-size: 16px; }\n')
  write(dir, 'app/components/Card.tsx', "export function Card() { return <div style={{ color: 'var(--color-text)', padding: 8 }}>x</div> }\n")
  git(dir, 'init', '-q', '-b', 'main', '.')
  write(dir, '.gitignore', 'node_modules\n')
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init')
  const s = run(dir, ['start', '--yes', '--engine=old'])
  if (s.status !== 0) throw new Error(`dna start failed: ${out(s)}`)
  return dir
}
const allow = (dir, ...args) => run(dir, ['allow', ...args])
const audit = (dir, engine = 'old') => run(dir, ['check', '--audit', `--engine=${engine}`])
const findingLines = (r, file) => out(r).split('\n').filter((l) => l.includes(`${file}:`) && /ERROR|warn/.test(l))
const entryLine = (dir, re) => read(dir, IDENTITY).split('\n').find((l) => re.test(l)) ?? ''
const ALLOWS = [
  ['color', '#ff5a1f', ['--as', 'banner-orange'], /^ {2}banner-orange:/],
  ['spacing', '18', [], /^ {4}step-18:/],
  ['type', '13', [], /^ {4}step-13:/],
  ['radius', '7', ['--as', 'banner-r'], /^ {4}banner-r:/],
]

// ── A. the repro ────────────────────────────────────────────────────────────────────────────────
{
  console.log('\n  A. the team-test repro: allowed for one banner, not for an unrelated file')
  const dir = project('a')
  write(dir, BANNER, BANNER_CSS)
  expect(audit(dir).status === 1, 'before the allows the banner fails (old engine)')
  for (const [axis, value, extra, re] of ALLOWS) {
    const r = allow(dir, axis, value, ...extra, '--why', 'approved banner exception (LED-305)')
    expect(r.status === 0, `dna allow ${axis} ${value} (no flag) exits 0`, () => out(r))
    expect(/legal in app\/components\/banner\.css only — the changed files that use it/.test(out(r)), `  … and says it is legal in ${BANNER} only`, () => out(r))
    expect(entryLine(dir, re).includes(`in: "${BANNER}"`), `  … and records in: "${BANNER}" on the entry`, () => entryLine(dir, re))
  }
  expect(!/spacingScale: \[[^\]]*\b18\b/.test(read(dir, IDENTITY)), 'a scoped spacing step is not added to scales.spacingScale (every file\'s)', () => read(dir, IDENTITY).split('\n').filter((l) => l.includes('spacingScale')).join(' | '))
  const ledger = read(dir, '.dna/decisions.jsonl').trim().split('\n').map((l) => JSON.parse(l)).filter((d) => d.type === 'allow')
  expect(ledger.length === 4 && ledger.every((d) => d.in === BANNER), 'each decision line records in', () => JSON.stringify(ledger))
  const clean = audit(dir)
  expect(clean.status === 0, 'the allowed banner passes (old engine)', () => out(clean))
  write(dir, 'app/pages/unrelated.css', '.footer { background: #ff5a1f; padding: 18px; font-size: 13px; border-radius: 7px; }\n')
  const r = audit(dir)
  const lines = findingLines(r, 'app/pages/unrelated.css')
  expect(r.status === 1, 'an unrelated new file using the same values fails (exit 1)', () => out(r))
  expect(lines.length === 4 && lines.every((l) => l.includes('ERROR')), '  … with one error per value', () => lines.join('\n'))
  expect(lines.every((l) => l.includes(`allowed only in ${BANNER} (`) && l.includes('add --in app/pages/unrelated.css to the dna allow command')), '  … each naming where it IS allowed and the --in that would allow it here', () => lines.join('\n'))
  expect(findingLines(r, BANNER).length === 0, '  … while the banner still passes', () => findingLines(r, BANNER).join('\n'))
  const json = run(dir, ['check', '--audit', '--engine=old', '--json'])
  let doc = null
  try { doc = JSON.parse(json.stdout) } catch { /* named below */ }
  const fs1 = JSON.stringify(doc ?? {})
  expect(/"allowedIn":\[\{"rule":"palette\.banner-orange","in":\["app\/components\/banner\.css"\]\}\]/.test(fs1), '  … and --json carries allowedIn', () => fs1.slice(0, 400))
  // learned engine: the same split (a small repo: warnings), the banner clean
  const L = audit(dir, 'learned')
  const ll = findingLines(L, 'app/pages/unrelated.css')
  expect(ll.length >= 1 && ll.every((l) => l.includes('allowed only in')), 'learned engine: the unrelated file\'s findings name where the value is allowed', () => out(L))
  expect(findingLines(L, BANNER).length === 0, 'learned engine: the banner passes', () => findingLines(L, BANNER).join('\n'))
}

// ── B. --everywhere, --in <folder>, widening ───────────────────────────────────────────────────
{
  console.log('\n  B. --everywhere, --in <folder>, and widening an entry in place')
  const dir = project('b')
  write(dir, BANNER, BANNER_CSS)
  const e = allow(dir, 'color', '#ff5a1f', '--as', 'brand-orange', '--why', 'brand colour', '--everywhere')
  expect(e.status === 0 && /legal in every file \(--everywhere/.test(out(e)), '--everywhere exits 0 and says every file', () => out(e))
  expect(entryLine(dir, /^ {2}brand-orange:/).includes('in: "*"'), '  … recorded as in: "*"', () => entryLine(dir, /^ {2}brand-orange:/))
  write(dir, 'app/pages/a.css', '.a { background: #ff5a1f; }\n')
  expect(!findingLines(audit(dir), 'app/pages/a.css').length, '  … and any file may use it')
  const f = allow(dir, 'spacing', '18', '--why', 'pages gutter', '--in', 'app/pages')
  expect(f.status === 0 && entryLine(dir, /^ {4}step-18:/).includes('in: "app/pages/"'), '--in <folder> is recorded with a trailing /', () => out(f) + entryLine(dir, /^ {4}step-18:/))
  write(dir, 'app/pages/deep/b.css', '.b { padding: 18px; }\n')
  write(dir, 'app/other/c.css', '.c { padding: 18px; }\n')
  const r = audit(dir)
  expect(!findingLines(r, 'app/pages/deep/b.css').some((l) => l.includes('padding')), '  … and covers a file under it', () => out(r))
  expect(findingLines(r, 'app/other/c.css').some((l) => l.includes('padding: 18px')), '  … but not a file outside it', () => out(r))
  const w = allow(dir, 'spacing', '18', '--why', 'and the other one', '--in', 'app/other/c.css')
  expect(w.status === 0 && /✓ widened — scales\.spacingScaleAdopted\.step-18 already held 18px for app\/pages\/; it is now legal in app\/pages\/, app\/other\/c\.css/.test(out(w)), 'a second allow widens the entry\'s in in place', () => out(w))
  expect(entryLine(dir, /^ {4}step-18:/).includes('in: "app/pages/, app/other/c.css"') && (read(dir, IDENTITY).match(/^ {4}step-18:/gm) ?? []).length === 1, '  … one entry, the union of its paths', () => entryLine(dir, /^ {4}step-18:/))
  const last = JSON.parse(read(dir, '.dna/decisions.jsonl').trim().split('\n').at(-1))
  expect(last.in === 'app/pages/, app/other/c.css' && last.widened === 'app/pages/' && last.reason === 'and the other one', '  … and the ledger records the widening with its reason', () => JSON.stringify(last))
  const again = allow(dir, 'spacing', '18', '--why', 'once more', '--in', 'app/pages/deep/b.css')
  expect(again.status === 0 && /already legal/.test(out(again)) && /legal in app\/pages\/, app\/other\/c\.css/.test(out(again)), 'a request the entry\'s in already covers writes nothing and says where it is legal', () => out(again))
}

// ── C. refusals ─────────────────────────────────────────────────────────────────────────────────
{
  console.log('\n  C. refusals: named, exit 1, nothing written')
  const dir = project('c')
  write(dir, BANNER, BANNER_CSS)
  const before = read(dir, IDENTITY)
  const cases = [
    [['color', '#ff5a1f', '--as', 'x', '--why', 'w', '--in', '../outside.css'], /is outside the project/],
    [['color', '#ff5a1f', '--as', 'x', '--why', 'w', '--in', 'app/../../nope.css'], /is outside the project/],
    [['color', '#ff5a1f', '--as', 'x', '--why', 'w', '--in', BANNER, '--everywhere'], /--in and --everywhere both given/],
    [['color', '#abcdef', '--as', 'x', '--why', 'w'], /no file dna checks uses it now.*--in <file or folder>.*--everywhere/],
    [['color', '#ff5a1f', '--as', 'x', '--why', 'w', '--in', '.'], /is the whole project — use --everywhere/],
    [['family', 'blue', '--why', 'w', '--in', BANNER], /--in does not apply to a colour family/],
  ]
  for (const [args, re] of cases) {
    const r = allow(dir, ...args)
    expect(r.status === 1 && re.test(out(r)) && /Nothing written/.test(out(r)), `dna allow ${args.join(' ')} → refused`, () => out(r))
  }
  expect(read(dir, IDENTITY) === before && !fs.existsSync(path.join(dir, '.dna/decisions.jsonl')), '  … identity.yaml byte for byte unchanged, no ledger line')
  // a file not written yet: allowed before the code that uses it, and said
  const pre = allow(dir, 'color', '#123abc', '--as', 'promo', '--why', 'spec for the promo page', '--in', 'app/pages/promo.css')
  expect(pre.status === 0 && /not in the project yet \(recorded as given\): app\/pages\/promo\.css/.test(out(pre)) && entryLine(dir, /^ {2}promo:/).includes('in: "app/pages/promo.css"'), '--in a file not written yet is recorded, and said', () => out(pre))
  write(dir, 'app/pages/promo.css', '.p { color: #123abc; }\n')
  expect(!findingLines(audit(dir), 'app/pages/promo.css').some((l) => l.includes('#123abc')), '  … and covers it once written')
}

// ── D. upgrade from a 0.2.35 identity ───────────────────────────────────────────────────────────
{
  console.log('\n  D. an identity written before 0.2.43: every allow stays legal in every file; doctor names them')
  const dir = project('d')
  write(dir, BANNER, BANNER_CSS)
  // what 0.2.35's `dna allow` wrote: the entries with no `in`
  let text = read(dir, IDENTITY)
  text = text.replace(/^palette:.*$/m, (l) => `${l}\n  banner-orange: { value: "#ff5a1f", from: "dna allow", at: 2026-11-13, reason: "banner" }`)
  text = text.replace(/^ {2}type:.*$/m, (l) => `${l}\n    step-13: { value: "13", from: "dna allow", at: 2026-11-13, reason: "banner" }`)
  text = text.replace(/^ {2}radiusIdioms:/m, (l) => `  radius:\n    banner-r: { value: "7", from: "dna allow", at: 2026-11-13, reason: "banner" }\n${l}`)
  text = text.replace(/^ {2}spacing: \{.*$/m, (l) => `${l}\n  spacingScale: [18]\n  spacingScaleAdopted:\n    step-18: { value: "18", from: "dna allow", at: 2026-11-13, reason: "banner" }`)
  write(dir, IDENTITY, text)
  write(dir, 'app/pages/unrelated.css', '.footer { background: #ff5a1f; padding: 18px; font-size: 13px; border-radius: 7px; }\n')
  const r = audit(dir)
  expect(r.status === 0 && !findingLines(r, 'app/pages/unrelated.css').length && !findingLines(r, BANNER).length, 'every 0.2.35 allow is still legal in every file (no tightening on upgrade)', () => out(r))
  const doc = run(dir, ['doctor', '--json'])
  let d = null
  try { d = JSON.parse(doc.stdout) } catch { /* named below */ }
  const row = d?.checks?.find((c) => c.id === 'allow-scope')
  expect(row?.status === 'warn' && row.allowScope.unscoped.map((u) => u.rule).sort().join(',') === 'palette.banner-orange,scales.radius.banner-r,scales.spacingScaleAdopted.step-18,scales.type.step-13', 'dna doctor names each allow with no in (allow-scope, warn)', () => JSON.stringify(row))
  const t = run(dir, ['doctor'])
  expect(/allow-scope: 4 `dna allow` entries have no `in` \(written before 0\.2\.43\), so they are legal in every file, as before/.test(out(t)), '  … in words', () => out(t))
  const again = allow(dir, 'color', '#ff5a1f', '--as', 'other', '--why', 'w')
  expect(again.status === 0 && /already legal/.test(out(again)) && /predates 0\.2\.43/.test(out(again)), 'dna allow (no --in) on a value such an entry holds: already legal in every file, said — never narrowed', () => out(again))
  const narrow = allow(dir, 'color', '#ff5a1f', '--as', 'other', '--why', 'only the banner now', '--in', BANNER)
  expect(narrow.status === 0 && out(narrow).includes(`⚠ this tightens palette.banner-orange: it was legal in every file, and is now legal only in ${BANNER}. 1 other file using it will now be findings: app/pages/unrelated.css.`) && entryLine(dir, /^ {2}banner-orange:/).includes(`in: "${BANNER}"`), 'an explicit --in narrows it, and says so with the files it leaves out', () => out(narrow))
  expect(findingLines(audit(dir), 'app/pages/unrelated.css').some((l) => l.includes('#ff5a1f')), '  … which are findings now')
}

// ── E. hostile `in` paths in a committed identity ──────────────────────────────────────────────
{
  console.log('\n  E. in paths from a committed identity are data: outside paths cover nothing, named')
  const dir = project('e')
  write(dir, BANNER, BANNER_CSS)
  let text = read(dir, IDENTITY)
  text = text.replace(/^palette:.*$/m, (l) => `${l}\n  banner-orange: { value: "#ff5a1f", from: "dna allow", at: 2026-12-01, reason: "x", in: "../../etc/passwd, /abs/banner.css, app\\\\components\\\\banner.css, app/./components/../components/banner.css" }`)
  write(dir, IDENTITY, text)
  const r = audit(dir)
  expect(findingLines(r, BANNER).some((l) => l.includes('#ff5a1f')), 'the value is still a finding in the banner (no path covers it)', () => out(r))
  const warned = out(r).split('\n').filter((l) => l.includes('identity palette.banner-orange: `in` path'))
  expect(warned.length === 4 && /"\.\.\/\.\.\/etc\/passwd" is not read \(it holds `\.\.`/.test(warned.join('\n')) && /absolute/.test(warned.join('\n')) && /backslash/.test(warned.join('\n')), 'check names each path it does not read (one ⚠ line each)', () => warned.join('\n'))
  const doc = JSON.parse(run(dir, ['doctor', '--json']).stdout)
  const row = doc.checks.find((c) => c.id === 'allow-scope')
  expect(row?.allowScope?.unreadPaths?.length === 4, 'dna doctor lists them', () => JSON.stringify(row))
  // an EMPTY `in` (quoted, or a bare `in:`) names no file: it covers none — never every file
  const beforeEmpty = read(dir, IDENTITY)
  for (const [label, field] of [['in: ""', 'in: ""'], ['a bare in:', 'in:']]) {
    let t = beforeEmpty.replace(/^ {2}banner-orange: .*$/m, `  banner-orange: { value: "#ff5a1f", from: "brand review", at: 2026-12-01, reason: "x", ${field} }`)
    write(dir, IDENTITY, t)
    const e = audit(dir)
    expect(findingLines(e, BANNER).some((l) => l.includes('#ff5a1f')) && /identity palette\.banner-orange: `in` path "" is not read \(an empty path\)/.test(out(e)), `${label}: the value is still a finding, and check names the empty path`, () => out(e))
    const dr = JSON.parse(run(dir, ['doctor', '--json']).stdout).checks.find((c) => c.id === 'allow-scope')
    expect(dr?.allowScope?.unreadPaths?.some((u) => u.rule === 'palette.banner-orange' && u.path === ''), `${label}: dna doctor names it`, () => JSON.stringify(dr))
    run(dir, ['start', '--force', '--engine=old'])
    expect(entryLine(dir, /^ {2}banner-orange:/).includes('in: ""'), `${label}: dna start --force keeps it (as in: "")`, () => entryLine(dir, /^ {2}banner-orange:/))
  }
}

// ── F. start --force keeps in ───────────────────────────────────────────────────────────────────
{
  console.log('\n  F. dna start --force keeps in verbatim; a scoped spacing step stays out of spacingScale')
  const dir = project('f')
  write(dir, BANNER, BANNER_CSS)
  for (const [axis, value, extra] of ALLOWS) allow(dir, axis, value, ...extra, '--why', 'banner')
  const before = ALLOWS.map(([, , , re]) => entryLine(dir, re))
  const f = run(dir, ['start', '--force', '--engine=old'])
  expect(f.status === 0, 'start --force exits 0', () => out(f))
  const after = ALLOWS.map(([, , , re]) => entryLine(dir, re))
  expect(after.every((l, i) => l === before[i] && l.includes(`in: "${BANNER}"`)), '  … every allowed entry kept byte for byte, in included', () => `${before.join('\n')}\n→\n${after.join('\n')}`)
  expect(!/spacingScale: \[[^\]]*\b18\b/.test(read(dir, IDENTITY)), '  … and 18 is not folded into scales.spacingScale')
  expect(audit(dir).status === 0, '  … and the banner still passes')
  // an older dna's `start --force` drops `in`: doctor names the entry by the `in` its ledger line records
  write(dir, IDENTITY, read(dir, IDENTITY).replace(/(^ {2}banner-orange: .*), in: "[^"]*" \}/m, '$1 }'))
  const doc = JSON.parse(run(dir, ['doctor', '--json']).stdout).checks.find((c) => c.id === 'allow-scope')
  expect(doc?.allowScope?.droppedIn?.some((u) => u.rule === 'palette.banner-orange' && u.droppedIn === BANNER) && !doc.allowScope.unscoped.some((u) => u.rule === 'palette.banner-orange') && /lost the `in` the decision ledger records/.test(doc.detail), 'an entry whose `in` an older dna dropped is named as that, with the ledger\'s in', () => JSON.stringify(doc))
}

// ── G. a rename in the hook ─────────────────────────────────────────────────────────────────────
{
  console.log('\n  G. the allowed file renamed (with an edit) in a commit: covered through its base path')
  const dir = project('g')
  const body = ['/* the promotional banner on the shop pages */', '/* approved orange from the campaign */', '.banner {', '  background: #ff5a1f;', '  padding: 18px;', '}', '.banner h2 { margin: 0; }', '.banner p { margin: 0; }', ''].join('\n')
  write(dir, BANNER, body)
  allow(dir, 'color', '#ff5a1f', '--as', 'banner-orange', '--why', 'banner')
  allow(dir, 'spacing', '18', '--why', 'banner')
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'banner')
  git(dir, 'mv', BANNER, 'app/components/promo-banner.css')
  write(dir, 'app/components/promo-banner.css', body.replace('  padding: 18px;', '  padding: 18px; /* big */'))
  git(dir, 'add', '-A')
  const st = git(dir, 'diff', '--cached', '-M', '--name-status')
  expect(/^R\d*\s/m.test(st.stdout), '(git sees the rename)', () => st.stdout)
  const h = run(dir, ['check', '--only=lint', '--engine=old'], { DNA_HOOK: '1' })
  expect(h.status === 0 && !findingLines(h, 'promo-banner.css').length, 'the hook passes the renamed file', () => out(h))
  const a = audit(dir)
  expect(findingLines(a, 'app/components/promo-banner.css').some((l) => l.includes(`allowed only in ${BANNER}`)), 'an audit (no rename to follow) flags it and names the old path', () => out(a))
}

// ── H. E6: a ds-lint-ignore never adds to the identity ──────────────────────────────────────────
for (const engine of ['old', 'learned']) {
  console.log(`\n  H. E6 (${engine} engine): a colour used only on a ds-lint-ignore-line is not recorded`)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-692-e6-'))
  scratch.push(dir)
  write(dir, 'package.json', '{ "name": "fx-e6", "private": true }\n')
  write(dir, 'app/tokens.css', ':root { --color-primary: #0d9488; --color-text: #1f2937; --space-2: 8px; }\n')
  write(dir, 'app/components/Toast.tsx', "export function Toast() {\n  return <div style={{ background: '#222222' }}>x</div> // ds-lint-ignore-line color-family-allowlist — legacy toast\n}\n")
  git(dir, 'init', '-q', '-b', 'main', '.')
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init')
  const s = run(dir, ['start', '--yes', `--engine=${engine}`])
  expect(s.status === 0 && !/#222222/.test(read(dir, IDENTITY)), 'dna start records no palette entry for it', () => read(dir, IDENTITY).split('\n').filter((l) => l.includes('222222')).join('\n'))
  expect(/ignored-only-usage: #222222 — seen once in usage, every use on a line a ds-lint-ignore covers — not recorded/.test(out(s)), '  … and names it as an ignored-only-usage skip', () => out(s))
  const f = run(dir, ['start', '--force', `--engine=${engine}`])
  expect(f.status === 0 && !/#222222/.test(read(dir, IDENTITY)), '  … nor does start --force', () => read(dir, IDENTITY))
  write(dir, 'app/components/New.tsx', "export function New() { return <div style={{ background: '#222222' }}>y</div> }\n")
  const r = audit(dir, engine)
  expect(findingLines(r, 'app/components/New.tsx').some((l) => l.includes('#222222')), '  … so a new file using it is a finding', () => out(r))
  expect(!findingLines(r, 'app/components/Toast.tsx').length, '  … and the ignored line itself is still ignored', () => out(r))
  // a value with one usage no ignore covers is recorded as before
  write(dir, 'app/components/Other.tsx', "export function Other() { return <div style={{ background: '#222222' }}>z</div> }\n")
  run(dir, ['start', '--force', `--engine=${engine}`])
  expect(/#222222/.test(read(dir, IDENTITY)), '  … while a value also used on a bare line is recorded as before')
}

// ── I. a font family ────────────────────────────────────────────────────────────────────────────
{
  console.log('\n  I. dna allow font: legal in the files that use it, a finding elsewhere that says where')
  const dir = project('i')
  write(dir, 'app/tokens.css', ':root { --color-primary: #0d9488; }\n.body { font-family: "Alpha Sans", sans-serif; }\n')
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'font')
  run(dir, ['start', '--force', '--engine=old'])
  write(dir, 'app/components/promo.css', '.promo { font-family: "Beta Serif", serif; }\n')
  const r = allow(dir, 'font', 'Beta Serif', '--why', 'the promo face')
  expect(r.status === 0 && entryLine(dir, /^ {2}beta-serif:/).includes('in: "app/components/promo.css"'), 'the family is recorded with in: the file that uses it', () => out(r) + entryLine(dir, /^ {2}beta-serif:/))
  write(dir, 'app/pages/other.css', '.o { font-family: "Beta Serif"; }\n')
  const c = audit(dir)
  expect(!findingLines(c, 'app/components/promo.css').length && findingLines(c, 'app/pages/other.css').some((l) => l.includes('allowed only in app/components/promo.css (fonts.beta-serif)')), '  … legal there, a finding naming it elsewhere', () => out(c))
}

// ── K. an allow never makes a value less legal (review round 3) ────────────────────────────────
{
  console.log('\n  K. an allow never makes a value less legal: an every-file entry taken in place stays every file')
  const dir = project('k')
  write(dir, 'app/tokens.css', ':root { --brand: #ff5a1f; --space-2: 8px; }\n')
  for (const f of ['a', 'b', 'c']) write(dir, `app/x/${f}.css`, `.${f} { color: #ff5a1f; border-radius: 7px; }\n`)
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'abc')
  run(dir, ['start', '--force', '--engine=old'])
  expect(entryLine(dir, /^ {2}brand:/).includes('from: code') && entryLine(dir, /^ {4}radius-7:/).includes('from: code'), '(setup) brand is declared and radius-7 recorded from usage, legal in every file', () => read(dir, IDENTITY))
  write(dir, 'app/x/d.css', '.d { color: #ff5a1f; border-radius: 7px; }\n')
  git(dir, 'add', 'app/x/d.css')
  const before = audit(dir)
  const c = allow(dir, 'color', '#ff5a1f', '--as', 'brand', '--why', 'brand')
  const r = allow(dir, 'radius', '7', '--as', 'radius-7', '--why', 'card corners')
  expect(out(c).split('\n')[1] === '  palette.brand was legal in every file (recorded from the code), so it stays legal in every file (`in: "*"`): an allow never makes a value less legal. To limit it to some files, run this again with --in <file or folder>.' && entryLine(dir, /^ {2}brand:/).includes('in: "*"'), 'color --as brand (the declared entry): kept every file, said on one line', () => out(c))
  expect(out(r).split('\n')[1] === '  scales.radius.radius-7 was legal in every file (recorded from the code), so it stays legal in every file (`in: "*"`): an allow never makes a value less legal. To limit it to some files, run this again with --in <file or folder>.' && entryLine(dir, /^ {4}radius-7:/).includes('in: "*"'), 'radius 7 --as radius-7 (the recorded step): kept every file', () => out(r))
  const after = audit(dir)
  expect(before.status === 0 && after.status === 0 && ['a', 'b', 'c', 'd'].every((f) => !findingLines(after, `app/x/${f}.css`).length), '  … a, b, c and d pass before and after (0 errors → 0 errors)', () => out(after))
  const n = allow(dir, 'color', '#ff5a1f', '--as', 'brand', '--why', 'only d', '--in', 'app/x/d.css')
  expect(n.status === 0 && out(n).includes('⚠ this tightens palette.brand: it was legal in every file, and is now legal only in app/x/d.css. 3 other files using it will now be findings: app/x/a.css, app/x/b.css, app/x/c.css.'), 'an explicit --in narrows it, naming the files that will fail', () => out(n))
  const led = JSON.parse(read(dir, '.dna/decisions.jsonl').trim().split('\n').at(-1))
  expect(led.in === 'app/x/d.css' && led.narrowed === '*', '  … and the ledger records the narrowing', () => JSON.stringify(led))
}

// ── J. the default scope: the change's files, uses under an ignore left out, the rest named ─────────
{
  console.log('\n  J. the default scope: staged files first, ignored uses left out, files outside the change named')
  const dir = project('j')
  write(dir, 'app/legacy/old.css', '.old { background: #ff5a1f; }\n')
  write(dir, 'app/legacy/quiet.css', '.q { background: #ff5a1f; } /* ds-lint-ignore-line color-family-allowlist — legacy */\n')
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'legacy')
  write(dir, BANNER, '.banner { background: #ff5a1f; }\n')
  write(dir, 'app/scratch.css', '.s { background: #ff5a1f; }\n')
  git(dir, 'add', BANNER)
  // (b) a staged file uses it: only the staged file
  const r = allow(dir, 'color', '#ff5a1f', '--as', 'banner-orange', '--why', 'banner')
  expect(r.status === 0 && entryLine(dir, /^ {2}banner-orange:/).includes(`in: "${BANNER}" }`), '(b) a staged file uses it: the default is the staged file only (not the committed or untracked ones)', () => out(r) + entryLine(dir, /^ {2}banner-orange:/))
  expect(out(r).split('\n')[1]?.startsWith(`  legal in ${BANNER} only — the staged files that use it`), '  … said on the line under the first', () => out(r))
  // (a) + (c): nothing in a change uses it — every file that does, except one whose only use is ignored; named on lines of their own
  const d2 = project('j2')
  write(d2, 'app/legacy/old.css', '.old { padding: 18px; }\n')
  write(d2, 'app/legacy/quiet.css', '.q { padding: 18px; } /* ds-lint-ignore-line off-grid-spacing — legacy */\n')
  git(d2, 'add', '-A'); git(d2, 'commit', '-qm', 'legacy')
  const r2 = allow(d2, 'spacing', '18', '--why', 'legacy gap')
  const lines2 = out(r2).split('\n')
  expect(r2.status === 0 && entryLine(d2, /^ {4}step-18:/).includes('in: "app/legacy/old.css" }'), '(a) a file whose only use is on an ignored line is left out of the default', () => out(r2) + entryLine(d2, /^ {4}step-18:/))
  expect(lines2.some((l) => l === '  not included: app/legacy/quiet.css (every use there is on a line a ds-lint-ignore covers)'), '  … and named on its own line', () => out(r2))
  expect(lines2.some((l) => /^ {2}⚠ no staged or changed file uses it, so the default took every file that does — none of them is in a change: app\/legacy\/old\.css\./.test(l)) && lines2.findIndex((l) => l.startsWith('  ⚠ no staged')) < lines2.findIndex((l) => /SURVIVES/.test(l)), '(c) the files outside any change are named on a line of their own, near the top', () => out(r2))
  const r3 = allow(d2, 'color', '#abcdef', '--as', 'x', '--why', 'y')
  expect(r3.status === 1, '(a) a value used only on ignored lines has no default scope: refused', () => out(r3))
  write(d2, 'app/legacy/q2.css', '.q2 { color: #abcdef; } /* ds-lint-ignore-line color-family-allowlist — x */\n')
  const r4 = allow(d2, 'color', '#abcdef', '--as', 'x', '--why', 'y')
  expect(r4.status === 1 && /app\/legacy\/q2\.css uses it only on lines a ds-lint-ignore covers/.test(out(r4)), '  … and the refusal names the file whose uses are all ignored', () => out(r4))
}

// ── L. a project in a folder of a repository: the default still reads git ───────────────────────
{
  console.log('\n  L. a project in a subfolder of a repository: the default scope still asks git')
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-692-sub-'))
  scratch.push(top)
  git(top, 'init', '-q', '-b', 'main', '.')
  const dir = path.join(top, 'web')
  write(dir, 'package.json', '{ "name": "fx-692-sub", "private": true }\n')
  write(dir, 'app/tokens.css', ':root { --color-primary: #0d9488; --space-2: 8px; }\n')
  write(dir, 'app/legacy/old.css', '.old { background: #ff5a1f; }\n')
  git(top, 'add', '-A'); git(top, 'commit', '-qm', 'init')
  run(dir, ['start', '--yes', '--engine=old'])
  write(dir, 'app/new.css', '.n { background: #ff5a1f; }\n')
  git(top, 'add', 'web/app/new.css')
  const r = allow(dir, 'color', '#ff5a1f', '--as', 'x', '--why', 'y')
  expect(r.status === 0 && entryLine(dir, /^ {2}x:/).includes('in: "app/new.css" }') && /the staged files that use it/.test(out(r)), 'the staged file of the project (paths relative to the project, not the repository)', () => out(r) + entryLine(dir, /^ {2}x:/))
}

// ── M. a change to identity.yaml with a scoped allow already in it: no "declared in this change" ────
{
  console.log('\n  M. a second scoped allow staged beside a committed one: nothing is "no longer declared"')
  const dir = project('m')
  write(dir, BANNER, BANNER_CSS)
  allow(dir, 'color', '#ff5a1f', '--as', 'banner-orange', '--why', 'banner')
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'first allow')
  allow(dir, 'spacing', '18', '--why', 'banner', '--in', BANNER)
  write(dir, 'app/z.css', '.z { padding: 4px; }\n')
  git(dir, 'add', '-A')
  const h = run(dir, ['check', '--only=lint'], { DNA_HOOK: '1' })
  expect(!/no longer does/.test(out(h)) && !/declared in this change/.test(out(h)), 'the hook names no declaration the change "removed" or "added"', () => out(h))
}

// ── N. an ignore in a file a scoped allow covers: judged with that file's system ─────────────────
for (const engine of ['old', 'learned']) {
  console.log(`\n  N. (${engine} engine) an ignore with no reason over a value allowed in its file suppresses nothing`)
  const dir = project(`n-${engine}`)
  write(dir, BANNER, '.banner { background: #ff5a1f; } /* ds-lint-ignore-line */\n')
  allow(dir, 'color', '#ff5a1f', '--as', 'banner-orange', '--why', 'banner', '--in', BANNER)
  const a = audit(dir, engine)
  expect(!/ignore has no reason|ignores have no reason/.test(out(a)), '--audit: no "ignore has no reason … still suppresses"', () => out(a))
  git(dir, 'add', '-A')
  const h = run(dir, ['check', '--only=lint', `--engine=${engine}`], { DNA_HOOK: '1' })
  expect(!/ignore has no reason|ignores have no reason/.test(out(h)), 'the hook (staged): the same', () => out(h))
}

// ── O. a scoped allow never removes the from-code entry on `dna start --force` (review round 4) ──
for (const engine of ['old', 'learned']) {
  console.log(`\n  O. (${engine} engine) a scoped allow under a new name, then start --force: the from-code entries stay`)
  const dir = project(`o-${engine}`)
  const USE = '{ color: #ff5a1f; font-size: 13px; border-radius: 7px; font-family: "Zed Sans"; margin: 18px; }'
  write(dir, 'app/legacy.css', `.l ${USE}\n`)
  write(dir, 'app/other.css', `.o ${USE}\n`)
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'legacy')
  run(dir, ['start', '--force', `--engine=${engine}`])
  const fromCode = { colour: /^ {2}\S+: \{ value: "#ff5a1f", from: code/m, type: /^ {4}step-13: \{[^}]*from: code/m, radius: /^ {4}radius-7: \{[^}]*from: code/m, font: /^ {2}zed-sans: \{[^}]*from: code/m, spacing: /^ {4}spacing-18: \{[^}]*from: code/m }
  const had = Object.entries(fromCode).filter(([, re]) => re.test(read(dir, IDENTITY))).map(([k]) => k)
  expect(['colour', 'type', 'radius', 'font', 'spacing'].every((k) => had.includes(k)), '(setup) each value has a from-code entry', () => read(dir, IDENTITY))
  const before = audit(dir, engine)
  write(dir, BANNER, `.banner ${USE}\n`)
  git(dir, 'add', BANNER)
  for (const args of [['color', '#ff5a1f', '--as', 'banner-orange'], ['type', '13', '--as', 'banner-type'], ['radius', '7', '--as', 'banner-r'], ['font', 'Zed Sans', '--as', 'banner-font'], ['spacing', '18', '--as', 'banner-gap']]) {
    const r = allow(dir, ...args, '--why', 'banner')
    expect(r.status === 0 && read(dir, IDENTITY).includes(`in: "${BANNER}"`), `allow ${args[0]} --as ${args[3]}: scoped to the banner`, () => out(r))
  }
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'banner')
  const f = run(dir, ['start', '--force', `--engine=${engine}`])
  const kept = Object.entries(fromCode).filter(([, re]) => re.test(read(dir, IDENTITY))).map(([k]) => k)
  expect(f.status === 0 && kept.length === 5, `start --force keeps every from-code entry (got ${kept.join(', ')})`, () => read(dir, IDENTITY))
  const after = audit(dir, engine)
  // (a value that was a finding before — 18px off the grid — now also names where it is allowed: the same finding)
  const lines = (r) => [...findingLines(r, 'app/legacy.css'), ...findingLines(r, 'app/other.css')].map((l) => l.replace(/ \(allowed only in .*$/, '')).join('\n')
  expect(lines(after) === lines(before), 'legacy.css and other.css have exactly the findings they had before (no new one)', () => `${lines(before)}\n→\n${lines(after)}`)
}

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `\n${failures} failure(s)` : '\nall allow-scope checks passed')
process.exit(failures ? 1 : 0)
