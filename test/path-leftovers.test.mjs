#!/usr/bin/env node
/**
 * Issue #431 — #403's leftovers: path entries the readers did not agree on, or that were silent.
 *
 *   [exclude]  an `excludePaths` entry whose case differs from the disk (macOS) is named with its
 *              spelling on disk, by `dna start`, `dna check` and `dna doctor`'s `scan-paths`
 *   [nfc]      an entry written NFD (`café` with a combining accent) and a name stored NFC are one
 *              name: `globMatches` and `caseOnlySpelling` compare in NFC, so staleness counts the
 *              commit, and `CAFÉ` against `café` gets a case line, written either way
 *   [root]     an absolute entry whose proposal would be the file system root or a directory that
 *              holds the project (`/`, `//`, `/..`, the project's parent, `<parent>/*.css`) is
 *              told to write a path inside the project
 *   [native]   `caseOnlySpelling`'s fast path is not taken where `realpathSync.native` gives the
 *              spelling asked for (a volume that does not give the name on disk)
 *   [fix]      doctor's `scan-paths` fix for case lines is the case fix alone
 *   [nomatch]  a `tokenSources` entry the config lists that matches no file is named, in start,
 *              check and doctor; a built-in entry is not
 *   [plain]    a project with none of these: no line
 *
 * Set DNA_TEST_CASE_VOLUME to a directory on another volume (an exFAT or FAT32 disk image, a
 * network share) to run [exclude] and [native] there as well.
 *
 * KILLS (each applied once):
 *   K1  the exclude branch of `scopeReport` removed               → [exclude]
 *   K2  `nfc` in `globMatches` removed                            → [nfc]
 *   K3  `nfc` in `caseOnlySpelling`'s name lookup removed         → [nfc]
 *   K4  the root / ancestor test in `relativeEntry` removed       → [root]
 *   K5  `realpathGivesDiskCase` always true                       → [native]
 *   K6  doctor's case lines counted as include / exclude lines    → [fix]
 *   K7  the no-match line in `scopeReport` removed                → [nomatch]
 *   K8  `nfc` in `inScanPaths` removed                            → [nfc]
 *   K9  `nfc` in `expandGlobs` removed                            → [nfc]
 *   K10 `nfc` in unscanned-styles' read set removed               → [nfc] (macOS)
 * (#431 item 9, `a\**.css` against `a*x.css`, is pinned in glob-translation.test.mjs.)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expandGlobs, globMatches, caseOnlySpelling, tokenSourceEntryLine, tokenSourceEntryProblem, CASE_ONLY, TOKEN_SOURCE_NO_MATCH_FIX, BUILT_IN_TOKEN_SOURCES } from '../core/model.mjs'
import { scopeProblems, inScanPaths, scanScope } from '../core/scope.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = JSON.stringify
const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
const mk = (tag, under = os.tmpdir()) => fs.realpathSync(fs.mkdtempSync(path.join(under, `dna-431-${tag}-`)))
const write = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const git = (root, ...a) => execFileSync('git', a, { cwd: root, stdio: 'pipe' })
const dna = (cwd, args) => { const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd, encoding: 'utf8', maxBuffer: 1 << 26 }); return { code: r.status, stdout: r.stdout, stderr: r.stderr } }
const setConfig = (root, patch) => {
  const file = path.join(root, 'ds-lint.config.json')
  fs.writeFileSync(file, J({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...patch }, null, 2))
}
const doctorCheck = (root, id) => JSON.parse(dna(root, ['doctor', '--json']).stdout).checks.find((x) => x.id === id)
const staleCount = (text) => Number(/(\d+) commit\(s\) have touched/.exec(text ?? '')?.[1] ?? 0)
const ignoresCaseAt = (dir) => { const p = mk('probe', dir); fs.writeFileSync(path.join(p, 'probe'), ''); return fs.existsSync(path.join(p, 'PROBE')) }
const CASE_FIX = 'write each entry that matches only because this file system ignores case as it is spelled on disk, as its line gives it'
const NFC = 'café'
const NFD = 'café'

// a repository with an identity and a config, everything committed
function repo(tag, under) {
  const root = mk(tag, under)
  git(root, 'init', '-q'); git(root, 'config', 'maintenance.auto', 'false'); git(root, 'config', 'gc.auto', '0'); git(root, 'config', 'user.email', 'a@b'); git(root, 'config', 'user.name', 'a')
  write(root, 'styles/tokens.css', ':root{--ink:#111111}\n')
  write(root, 'src/a.css', '.a{color: var(--ink); padding:8px}\n') // generic-ok: test fixture path
  write(root, 'src/legacy/old.css', '.o{color: var(--ink); padding:8px}\n') // generic-ok: test fixture path
  const s = dna(root, ['start', '--yes'])
  if (s.code !== 0) throw new Error(`dna start failed in the fixture: ${s.stdout}${s.stderr}`)
  setConfig(root, { includePaths: ['src'], tokenSources: ['styles/tokens.css'] }) // generic-ok: test fixture path
  dna(root, ['start', '--force'])
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'one')
  return root
}

console.log('\npath-leftovers — #431: exclude case, NFC/NFD, root-only absolute entries, the realpath fast path, no-match token sources')

const ignoresCase = ignoresCaseAt(os.tmpdir())

// ── [exclude] + [fix] ───────────────────────────────────────────────────────────────────────
function excludeCase(under, where) {
  const root = repo('exclude', under)
  const LINE = `exclude path 'Src/legacy' matches src/legacy ${CASE_ONLY} — dna compares paths with their case, so the files under src/legacy are not excluded; write it as 'src/legacy'` // generic-ok: test fixture path
  const cfg = { includePaths: ['src'], excludePaths: ['Src/legacy'], tokenSources: ['styles/tokens.css'] } // generic-ok: test fixture paths
  expect(J(scopeProblems(root, cfg)) === J([LINE]), `[exclude${where}] the entry is named with its spelling on disk (${J(scopeProblems(root, cfg))})`)
  setConfig(root, cfg)
  const check = dna(root, ['check', '--audit'])
  const start = dna(root, ['start', '--force'])
  expect(check.stdout.includes(`⚠ ${LINE}`) && start.stdout.includes(`⚠ ${LINE}`), `[exclude${where}] dna check and dna start print it`)
  const scan = doctorCheck(root, 'scan-paths')
  expect(scan?.status === 'warn' && J(scan.scanPathProblems) === J([LINE]) && scan.fix === CASE_FIX, `[exclude${where}] [fix] dna doctor's scan-paths names it, with the case fix alone (${scan?.fix})`)
  // the line is true: dna check reads the file under the entry (an off-grid value there is a finding)
  write(root, 'src/legacy/old.css', '.o{padding:7px}\n') // generic-ok: test fixture path
  expect(/legacy\/old\.css/i.test(check.stdout) || /legacy\/old\.css/i.test(dna(root, ['check', '--audit']).stdout), `[exclude${where}] …and true: dna check reads the file under it`)
  // round 2 — an include entry spelled the same way (`Src`): the walk names the files `Src/…`,
  // so they ARE excluded; the line says so, and to write both as on disk
  const BOTH = `exclude path 'Src/legacy' matches src/legacy ${CASE_ONLY} — it excludes the files under it only because include path 'Src' is spelled the same way (dna compares paths with their case); write both as on disk: exclude path 'src/legacy', include path 'src'` // generic-ok: test fixture path
  const both = { includePaths: ['Src'], excludePaths: ['Src/legacy'], tokenSources: ['styles/tokens.css'] } // generic-ok: test fixture paths
  const bothLines = scopeProblems(root, both)
  expect(bothLines.includes(BOTH) && bothLines.length === 2 && bothLines[0].startsWith("include path 'Src' matches src "), `[exclude${where}] include spelled the same way: the line says the files are excluded, and to write both (${J(bothLines)})`)
  setConfig(root, both)
  const bothCheck = dna(root, ['check', '--audit'])
  expect(bothCheck.stdout.includes(`⚠ ${BOTH}`) && !/legacy\/old\.css/i.test(bothCheck.stdout.split('\n').filter((l) => !l.includes('⚠')).join('\n')), `[exclude${where}] …and true: dna check does not read the file under it`)
  // an exclude entry wrongly cased below a same-cased include part: not excluded, the first line
  const deeper = scopeProblems(root, { includePaths: ['Src'], excludePaths: ['Src/Legacy'] }) // generic-ok: test fixture path
  expect(deeper.includes(`exclude path 'Src/Legacy' matches src/legacy ${CASE_ONLY} — dna compares paths with their case, so the files under src/legacy are not excluded; write it as 'src/legacy'`), `[exclude${where}] a case that differs below the include entry: not excluded, said (${J(deeper)})`) // generic-ok: test fixture path
  // spelled as on disk: it excludes, and nothing is named
  setConfig(root, { includePaths: ['src'], excludePaths: ['src/legacy'] }) // generic-ok: test fixture path
  expect(scopeProblems(root, { ...cfg, excludePaths: ['src/legacy'] }).length === 0 && !doctorCheck(root, 'scan-paths'), `[exclude${where}] spelled as on disk: no line`) // generic-ok: test fixture path
}
if (ignoresCase) {
  excludeCase(os.tmpdir(), '')
  // [fix] — the same pin for a tokenSources case line and an include case line
  const root = repo('fix')
  setConfig(root, { tokenSources: ['Styles/tokens.css'] })
  const t = doctorCheck(root, 'scan-paths')
  expect(t?.fix === CASE_FIX, `[fix] a tokenSources case line gets the case fix alone (${t?.fix})`)
  setConfig(root, { tokenSources: ['styles/tokens.css'], includePaths: ['Src'] })
  const i = doctorCheck(root, 'scan-paths')
  expect(i?.fix === CASE_FIX, `[fix] an include case line gets the case fix alone (${i?.fix})`)
} else {
  console.log('  • NOT EXERCISED: [exclude] [fix] — this file system is case-sensitive (Linux): a wrongly-cased entry does not exist here')
  const root = repo('exclude-cs')
  const problems = scopeProblems(root, { includePaths: ['src'], excludePaths: ['Src/legacy'] }) // generic-ok: test fixture path
  expect(J(problems) === J(["exclude path 'Src/legacy' does not exist"]), `[exclude] case-sensitive: the entry does not exist, as before (${J(problems)})`)
}

// ── [nfc] ───────────────────────────────────────────────────────────────────────────────────
// Only on macOS: on Linux and Windows the two forms are two names, read literally everywhere
if (process.platform === 'darwin') {
  // the matcher, both ways
  expect(globMatches(`${NFD}/t.css`, `${NFC}/t.css`) && globMatches(`${NFC}/t.css`, `${NFD}/t.css`), '[nfc] globMatches: an NFD entry matches the NFC name, and an NFC entry the NFD name')
  expect(globMatches(`s/${NFD}*.css`, `s/${NFC}x.css`) && globMatches(`s/${NFC}?.css`, `s/${NFD}x.css`), '[nfc] globMatches: in the file-name part too (a "?" after an accented letter)')
  expect(!globMatches(`${NFD}/t.css`, 'cafe/t.css'), '[nfc] globMatches: an accented name is not its unaccented one')
  // the model and the matcher agree on a file-name pattern written NFD
  const files = mk('nfc-files')
  write(files, `s/${NFC}x.css`, '/* t */\n')
  const walked = expandGlobs([`s/${NFD}?.css`], files).map((f) => path.basename(f).normalize('NFC'))
  expect(J(walked) === J([`${NFC}x.css`]), `[nfc] expandGlobs reads the NFC file through an NFD file-name pattern, as globMatches does (${J(walked)})`)
  // include entries: the scope compares in NFC
  expect(inScanPaths(`${NFC}/a.css`, { includePaths: [NFD] }, scanScope({ includePaths: [NFD] })) && inScanPaths(`${NFD}/a.css`, { includePaths: [NFC] }, scanScope({ includePaths: [NFC] })), '[nfc] inScanPaths: an include entry written in either form holds the file named in the other')
} else {
  console.log('  • NOT EXERCISED: [nfc] the NFC comparisons — off macOS the two forms are two names, compared literally')
  expect(!globMatches(`${NFD}/t.css`, `${NFC}/t.css`) && !inScanPaths(`${NFC}/a.css`, { includePaths: [NFD] }, scanScope({ includePaths: [NFD] })), '[nfc] off macOS: the two forms are two names to globMatches and inScanPaths')
}
if (process.platform === 'darwin') {
  // staleness: an NFD entry for a file git names NFC (the model reads it on macOS)
  for (const [entryForm, diskForm, label] of [[NFD, NFC, 'NFD entry, NFC on disk'], [NFC, NFD, 'NFC entry, NFD on disk']]) {
    const root = repo(`nfc-${label.slice(0, 3)}`)
    write(root, `${diskForm}/t.css`, ':root{--line:#222222}\n')
    setConfig(root, { tokenSources: ['styles/tokens.css', `${entryForm}/t.css`] })
    dna(root, ['start', '--force'])
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'nfc')
    fs.writeFileSync(path.join(root, diskForm, 't.css'), ':root{--line:#333333}\n')
    git(root, 'commit', '-qam', 'token')
    const id = doctorCheck(root, 'identity')
    const scan = doctorCheck(root, 'scan-paths')
    expect(staleCount(id.detail) === 1 && !id.stalenessNotCounted && !scan, `[nfc] ${label}: the commit is counted, and nothing is named (${id.status}: ${id.detail.slice(0, 90)}; ${J(scan?.scanPathProblems)})`)
    const unscanned = (doctorCheck(root, 'unscanned-styles')?.unscannedStyles?.files ?? []).map((f) => f.path)
    expect(!unscanned.some((f) => f.endsWith('/t.css')), `[nfc] ${label}: doctor's unscanned-styles does not list the token source it read (${J(unscanned)})`)
  }
  // round 2 — an exclude entry written NFD for a folder git and the walk name NFC: check's walk
  // (`scanFiles`) and staleness (`inScanPaths`) both exclude it
  {
    const root = repo('nfc-exclude')
    write(root, `src/${NFC}/x.css`, '.x{padding:7px}\n') // generic-ok: test fixture path
    setConfig(root, { includePaths: ['src'], excludePaths: [`src/${NFD}`] }) // generic-ok: test fixture path
    dna(root, ['start', '--force'])
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'nfc-exclude')
    const before = staleCount(doctorCheck(root, 'identity').detail) // the config commit itself counts
    fs.writeFileSync(path.join(root, 'src', NFC, 'x.css'), '.x{padding:5px}\n')
    git(root, 'commit', '-qam', 'excluded')
    const check = dna(root, ['check', '--audit'])
    const id = doctorCheck(root, 'identity')
    expect(!check.stdout.normalize('NFC').includes(`${NFC}/x.css`) && staleCount(id.detail) === before, `[nfc] an NFD exclude entry: dna check does not read the NFC folder, and a commit there is not counted (${before} → ${staleCount(id.detail)} commit(s))`)
  }
} else console.log('  • NOT EXERCISED: [nfc] staleness end to end — needs macOS, where one name written NFD or NFC is the same file and git stores it NFC')
if (ignoresCase && process.platform === 'darwin') {
  // a case line, whichever form the entry and the disk use
  for (const [entryForm, diskForm, label] of [[NFC, NFD, 'NFC entry, NFD on disk'], [NFD, NFC, 'NFD entry, NFC on disk']]) {
    const root = mk(`nfc-case-${label.slice(0, 3)}`)
    write(root, `${diskForm}/t.css`, ':root{--line:#222222}\n')
    const upper = entryForm === NFC ? 'CAFÉ' : 'CAFÉ'
    const disk = caseOnlySpelling(root, `${upper}/t.css`)
    expect(disk !== null && disk.normalize('NFC') === `${NFC}/t.css`, `[nfc] ${label}: CAFÉ/t.css gets its spelling on disk (${J(disk)})`)
    expect(caseOnlySpelling(root, `${entryForm}/t.css`) === null, `[nfc] ${label}: a name that differs only in its Unicode form is no case mismatch`)
    const lines = scopeProblems(root, { includePaths: [], tokenSources: [`${upper}/t.css`] })
    expect(lines.length === 1 && lines[0].includes(CASE_ONLY), `[nfc] ${label}: the tokenSources entry CAFÉ/t.css gets a case line (${J(lines)})`)
  }
} else console.log('  • NOT EXERCISED: [nfc] case lines — needs a file system that ignores case and Unicode form (macOS)')

// ── [root] ──────────────────────────────────────────────────────────────────────────────────
{
  const root = mk('root')
  write(root, 'styles/tokens.css', ':root{--ink:#111111}\n')
  const proposal = (e) => tokenSourceEntryLine(e, tokenSourceEntryProblem(e), root).split('patterns are relative to the project root: ')[1]
  const INSIDE = 'write a path inside the project'
  const parent = path.dirname(root)
  for (const e of ['/', '//', '/..', '/../..', parent, `${parent}/`, `${parent}/*.css`, `${parent}/**/*.css`, `${root}/..`, `${root}/../*.css`]) {
    expect(proposal(e) === INSIDE, `[root] ${J(e)}: ${INSIDE} (${proposal(e)})`)
  }
  // `/*.css` is read as #403 reads `/styles/*.css`: the project holds its literal part (the root)
  expect(proposal('/*.css') === 'write it as "*.css"' && proposal('/**/*.css') === 'write it as "**/*.css"', `[root] "/*.css" keeps #403's reading without the leading "/" (${proposal('/*.css')})`)
  // the cases #403 pinned are unchanged
  expect(proposal('/styles/*.css') === 'write it as "styles/*.css"' && proposal(`${root}/styles/*.css`) === 'write it as "styles/*.css"', '[root] an entry the project holds keeps its proposal')
  write(parent, `${path.basename(root)}-shared/tokens.css`, ':root{--line:#333333}\n')
  expect(proposal(`${parent}/${path.basename(root)}-shared/tokens.css`) === `write it as "../${path.basename(root)}-shared/tokens.css"`, '[root] a sibling folder outside the project keeps its path from the root')
  // and the CLI prints it
  const r = repo('root-cli')
  setConfig(r, { tokenSources: ['/'] })
  expect(dna(r, ['check', '--audit']).stdout.includes(`⚠ tokenSources "/" is not a pattern dna reads (an absolute path) — not read; patterns are relative to the project root: ${INSIDE}`), '[root] dna check prints it')
}

// ── [native] ────────────────────────────────────────────────────────────────────────────────
function nativeEcho(under, where) {
  const root = mk('native', under)
  write(root, 'styles/tokens.css', ':root{--ink:#111111}\n')
  expect(caseOnlySpelling(root, 'Styles/tokens.css') === 'styles/tokens.css' && caseOnlySpelling(root, 'styles/tokens.css') === null, `[native${where}] the volume's own realpath: found, and spelled as on disk`)
  // a volume whose realpath gives back the spelling asked for
  const native = fs.realpathSync.native
  fs.realpathSync.native = (p) => { fs.lstatSync(p); return path.resolve(String(p)) }
  try {
    expect(caseOnlySpelling(root, 'Styles/tokens.css') === 'styles/tokens.css', `[native${where}] realpath echoing the spelling: the wrong case is still found (${caseOnlySpelling(root, 'Styles/tokens.css')})`)
    expect(caseOnlySpelling(root, 'styles/tokens.css') === null && caseOnlySpelling(root, 'styles/TOKENS.css') === 'styles/tokens.css', `[native${where}] …and an entry spelled as on disk is still no mismatch`)
  } finally { fs.realpathSync.native = native }
}
if (ignoresCase) nativeEcho(os.tmpdir(), '')
else console.log('  • NOT EXERCISED: [native] — this file system is case-sensitive (Linux): a wrongly-cased path does not exist, so the fast path cannot be wrong here')
const volume = process.env.DNA_TEST_CASE_VOLUME
if (volume) {
  console.log(`  • on ${volume}${ignoresCaseAt(volume) ? '' : ' (case-sensitive: skipped)'}`)
  if (ignoresCaseAt(volume)) { nativeEcho(volume, ` ${volume}`); excludeCase(volume, ` ${volume}`) }
} else console.log('  • NOT EXERCISED: [native] [exclude] on another volume — set DNA_TEST_CASE_VOLUME to a directory on an exFAT / FAT32 image or a network share')

// ── [nomatch] ───────────────────────────────────────────────────────────────────────────────
{
  const root = repo('nomatch')
  const TYPO = `tokenSources "styles/tokns.css" matches no file — no token is read through it`
  const DIR = `tokenSources "styles/?/x.css" matches no file — no token is read through it; "?" and "[" are glob characters only in the file name, and literal in a directory`
  setConfig(root, { tokenSources: ['styles/tokens.css', 'styles/tokns.css', 'styles/?/x.css'] })
  const start = dna(root, ['start', '--force'])
  const check = dna(root, ['check', '--audit'])
  expect(start.stdout.includes(`⚠ ${TYPO}`) && start.stdout.includes(`⚠ ${DIR}`), `[nomatch] dna start names both entries (${start.stdout.split('\n').filter((l) => l.includes('matches no file')).join(' | ')})`)
  expect(check.stdout.includes(`⚠ ${TYPO}`) && check.stdout.includes(`⚠ ${DIR}`), '[nomatch] dna check names both entries')
  const scan = doctorCheck(root, 'scan-paths')
  expect(scan?.status === 'warn' && J(scan.scanPathProblems) === J([TYPO, DIR]) && scan.fix === TOKEN_SOURCE_NO_MATCH_FIX, `[nomatch] dna doctor's scan-paths names both, with the no-match fix alone (${scan?.fix})`)
  // an entry outside the project that matches nothing, and an empty one
  expect(scopeProblems(root, { includePaths: ['src'], tokenSources: ['../nowhere-431/x.css'] }).includes('tokenSources "../nowhere-431/x.css" matches no file — no token is read through it'), '[nomatch] an entry outside the project that matches nothing is named too') // generic-ok: test fixture path
  // round 2 — an entry that matches only a file in a folder below (the walk stops there)
  write(root, 'theme/sub/t.css', ':root{--t:#121212}\n')
  expect(!scopeProblems(root, { includePaths: ['src'], tokenSources: ['theme/**/*.css'] }).some((l) => l.includes('matches no file')), '[nomatch] theme/**/*.css with only theme/sub/t.css matches a file: no line')
  // the built-in entries: tailwind.config.* is never named; src/**/*.css only while it is the built-in default
  const empty = mk('nomatch-builtin')
  write(empty, 'app/a.css', '.a{padding:8px}\n')
  expect(J(scopeProblems(empty, { includePaths: ['app'], tokenSources: ['src/**/*.css', 'tailwind.config.*'] })) === J(['tokenSources "src/**/*.css" matches no file — no token is read through it']), '[nomatch] a config that lists src/**/*.css itself: named when it matches nothing; tailwind.config.* is not') // generic-ok: built-in defaults
  expect(J(scopeProblems(empty, { includePaths: ['app'], tokenSources: ['src/**/*.css', 'tailwind.config.*'], [BUILT_IN_TOKEN_SOURCES]: true })) === J([]), '[nomatch] the built-in defaults (no tokenSources in the config): not named') // generic-ok: built-in defaults
  git(empty, 'init', '-q'); git(empty, 'config', 'maintenance.auto', 'false'); git(empty, 'config', 'gc.auto', '0')
  if (dna(empty, ['start', '--yes']).code !== 0) throw new Error('dna start failed in the built-in fixture')
  fs.writeFileSync(path.join(empty, 'ds-lint.config.json'), J({ includePaths: ['app'] }))
  expect(!dna(empty, ['check', '--audit']).stdout.includes('matches no file') && !doctorCheck(empty, 'scan-paths'), '[nomatch] a config file without tokenSources: the built-in entries name nothing')
  fs.writeFileSync(path.join(empty, 'ds-lint.config.json'), J({ includePaths: ['app'], tokenSources: ['src/**/*.css'] })) // generic-ok: built-in default
  const listed = doctorCheck(empty, 'scan-paths')
  expect(dna(empty, ['check', '--audit']).stdout.includes('⚠ tokenSources "src/**/*.css" matches no file') && J(listed?.scanPathProblems) === J(['tokenSources "src/**/*.css" matches no file — no token is read through it']), `[nomatch] a config file that lists src/**/*.css: dna check and dna doctor name it (${J(listed?.scanPathProblems)})`) // generic-ok: test fixture path
  fs.rmSync(path.join(empty, 'ds-lint.config.json'))
  // (the built-in includePaths "src" does not exist here, which scan-paths names as before)
  expect(!dna(empty, ['check', '--audit']).stdout.includes('matches no file') && !(doctorCheck(empty, 'scan-paths')?.scanPathProblems ?? []).some((l) => l.includes('matches no file')), '[nomatch] no config file and no src/ CSS: the built-in entries name nothing')
  const bare = mk('nomatch-bare')
  write(bare, 'src/a.css', '.a{color:#111111; padding:8px}\n') // generic-ok: test fixture path
  const s = dna(bare, ['start', '--yes'])
  const cfgWritten = JSON.parse(fs.readFileSync(path.join(bare, 'ds-lint.config.json'), 'utf8'))
  expect(cfgWritten.tokenSources.includes('tailwind.config.*') && !s.stdout.includes('matches no file') && !dna(bare, ['check', '--audit']).stdout.includes('matches no file') && !doctorCheck(bare, 'scan-paths'), `[nomatch] dna start's starter config (tailwind.config.* with no such file) names nothing (${J(cfgWritten.tokenSources)})`)
  fs.rmSync(path.join(bare, 'ds-lint.config.json'))
  expect(!dna(bare, ['check', '--audit']).stdout.includes('matches no file') && !doctorCheck(bare, 'scan-paths'), '[nomatch] no config file: the built-in entries name nothing')
}

// ── [plain] ─────────────────────────────────────────────────────────────────────────────────
{
  const root = repo('plain')
  const cfg = { includePaths: ['src'], excludePaths: ['src/legacy'], tokenSources: ['styles/tokens.css', 'styles/*.css', 'src/**/*.css'] } // generic-ok: test fixture paths
  setConfig(root, cfg)
  expect(scopeProblems(root, cfg).length === 0 && !doctorCheck(root, 'scan-paths'), '[plain] no line')
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
