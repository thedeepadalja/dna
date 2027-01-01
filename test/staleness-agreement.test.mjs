#!/usr/bin/env node
/**
 * Issue #403 — the token reader (the model) and identity staleness agree about which files
 * are token sources, in three cases where they did not (design-law test 4).
 *
 *   1. An absolute `tokenSources` pattern (`/styles/*.css`) was read by the model under the
 *      project root while staleness refused it. Both refuse it now, through the one entry
 *      check (`tokenSourceEntryProblem`): `dna start`, `dna check` and `dna doctor` name it
 *      with the entry to write instead (`styles/*.css`; an absolute path inside the project
 *      gets its root-relative path), and it is listed as not counted for staleness.
 *   2. A `tokenSources` or `includePaths` entry that matches only because the file system
 *      ignores case (`Styles/tokens.css` for `styles/tokens.css`, on macOS) is still read and
 *      is named, with its spelling on disk, by `dna start`, `dna check` and `dna doctor`'s
 *      `scan-paths`. On a case-sensitive file system (Linux CI) nothing changes: such an
 *      entry does not exist and is not read, and the case-insensitive part is skipped, said.
 *   3. A token source outside the project keeps its ⚠, and the fix says what clears it (list
 *      a path inside the project, or take the entry out), never "accept" it. Doing either
 *      clears the line.
 *   Plain relative patterns add no line anywhere.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runLint, stalenessNotCountedLine } from '../core/index.mjs'
import { expandGlobs, globMatches, tokenSourcePathspec, tokenSourcePathspecProblem, tokenSourceEntryProblem, tokenSourceEntryLine, caseOnlySpelling, TOKEN_SOURCE_ENTRY_FIX, TOKEN_SOURCE_OUTSIDE_FIX, CASE_ONLY } from '../core/model.mjs'
import { scopeProblems } from '../core/scope.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { startSourceFiles } from '../core/start-sources.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')

async function quietly(fn) { const orig = console.log; console.log = () => {}; try { return await fn() } finally { console.log = orig } }
const git = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'pipe' })
// realpath: macOS's tmpdir is a symlink, and an absolute pattern is placed against the real root
const mk = (tag) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-403-${tag}-`)))
const write = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const dna = (cwd, args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd, encoding: 'utf8', maxBuffer: 1 << 26 })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, all: r.stdout + r.stderr }
}
const setConfig = (root, patch) => {
  const file = path.join(root, 'ds-lint.config.json')
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({ ...cfg, ...patch }, null, 2))
}
const doctorCheck = (root, id) => JSON.parse(dna(root, ['doctor', '--json']).stdout).checks.find((x) => x.id === id)
const declared = (text) => Number(/palette: (\d+) declared/.exec(text)?.[1] ?? -1)
const staleCount = (text) => Number(/(\d+) commit\(s\) have touched/.exec(text ?? '')?.[1] ?? 0)

// The issue's repository: a token file and a checked stylesheet, the identity and config
// committed with `tokenSources: ["styles/tokens.css"]`, then one commit to the token file.
function repo(tag) {
  const root = mk(tag)
  git('git init -q && git config maintenance.auto false && git config gc.auto 0 && git config user.email a@b && git config user.name a', root)
  write(root, 'styles/tokens.css', ':root{--ink:#111111}\n')
  write(root, 'src/a.css', '.a{color: var(--ink); padding:8px}\n') // generic-ok: test fixture path
  const s = dna(root, ['start', '--yes'])
  if (s.code !== 0) throw new Error(`dna start failed in the fixture: ${s.all}`)
  setConfig(root, { includePaths: ['src'], tokenSources: ['styles/tokens.css'] }) // generic-ok: test fixture path
  dna(root, ['start', '--force'])
  git('git add -A && git commit -qm one', root)
  write(root, 'styles/tokens.css', ':root{--ink:#222222}\n')
  git('git commit -qam tok', root)
  return root
}

console.log('\nstaleness-agreement — #403: absolute patterns, case mismatches, token sources outside the project')

// ── 1. an absolute pattern: refused by every reader, named with the entry to write ────────────
{
  const root = mk('abs-readers')
  write(root, 'styles/tokens.css', ':root{--ink:#111111}\n')
  const ABS = '/styles/*.css'
  const p = tokenSourceEntryProblem(ABS)
  expect(p?.absolute === true && p.why === 'an absolute path', `the one entry check refuses ${ABS} (${JSON.stringify(p)})`)
  expect(expandGlobs([ABS], root).length === 0, 'the model (expandGlobs) reads nothing through it — it used to read the project\'s styles/')
  expect([...startSourceFiles(root, { tokenSources: [ABS], includePaths: [] })].length === 0,'dna start\'s source walk reads nothing through it either')
  expect(!globMatches(ABS, 'styles/tokens.css'), 'globMatches (what staleness counts) matches nothing')
  expect(tokenSourcePathspecProblem(ABS) === 'not a pattern dna reads: an absolute path' && tokenSourcePathspec(ABS) === null, `staleness gives git no pathspec for it (${tokenSourcePathspecProblem(ABS)})`)
  expect(tokenSourceEntryLine(ABS, p, root) === 'tokenSources "/styles/*.css" is not a pattern dna reads (an absolute path) — not read; patterns are relative to the project root: write it as "styles/*.css"', `the line gives the entry to write (${tokenSourceEntryLine(ABS, p, root)})`)
  // an absolute path that lies inside the project: its root-relative path
  const inside = `${root}/styles/tokens.css`
  expect(tokenSourceEntryLine(inside, tokenSourceEntryProblem(inside), root).endsWith('write it as "styles/tokens.css"'), 'an absolute path inside the project is told its root-relative path, not the path without its leading "/"')
  const top = `${root}/*.css`
  expect(tokenSourceEntryLine(top, tokenSourceEntryProblem(top), root).endsWith('write it as "*.css"'), 'one at the project root itself: the file-name part alone')
  // #403 review (F2) — every proposal names what the entry names, or says to write a path inside
  const proposal = (e, r = root) => tokenSourceEntryLine(e, tokenSourceEntryProblem(e), r).split('patterns are relative to the project root: ')[1]
  write(path.dirname(root), `${path.basename(root)}-shared/tokens.css`, ':root{--line:#333333}\n')
  const outsideFile = `${path.dirname(root)}/${path.basename(root)}-shared/tokens.css`
  expect(proposal(outsideFile) === `write it as "../${path.basename(root)}-shared/tokens.css"`, `an absolute path outside the project is given its path from the root, which is then named as outside (${proposal(outsideFile)})`)
  expect(proposal(`${root}/../${path.basename(root)}-shared/*.css`) === `write it as "../${path.basename(root)}-shared/*.css"`, `one written through ".." too (${proposal(`${root}/../${path.basename(root)}-shared/*.css`)})`)
  expect(proposal(`${root}/../${path.basename(root)}-none/*.css`) === 'write a path inside the project', `one whose directory exists nowhere: write a path inside the project (${proposal(`${root}/../${path.basename(root)}-none/*.css`)})`)
  expect(proposal(root) === 'write a path inside the project', `the project root itself: write a path inside the project (${proposal(root)})`)
  expect(proposal('/nowhere-403/x.css') === 'write a path inside the project', `a path neither the project nor the system holds: write a path inside the project (${proposal('/nowhere-403/x.css')})`)
  expect(proposal('/./styles/*.css') === 'write it as "styles/*.css"' && proposal('/styles/./*.css') === 'write it as "styles/*.css"', `the proposal is normalised (${proposal('/./styles/*.css')})`)
  // the root reached through a symlink: the real path is compared too
  const link = `${root}-link`
  fs.symlinkSync(root, link)
  expect(proposal(`${link}/styles/*.css`) === 'write it as "styles/*.css"', `a symlinked spelling of the root maps to the root-relative path (${proposal(`${link}/styles/*.css`)})`)
  expect(proposal(`${root}/styles/*.css`, link) === 'write it as "styles/*.css"', `and so does the root given through the symlink (${proposal(`${root}/styles/*.css`, link)})`)
  // #403 review (F3) — the proposal is JSON: a backslash in a name is pasted back as one
  if (process.platform !== 'win32') {
    fs.mkdirSync(path.join(root, 'a\\b'))
    expect(proposal('/a\\b/*.css') === 'write it as "a\\\\b/*.css"', `a backslash in the proposal is quoted as JSON (${proposal('/a\\b/*.css')})`)
  } else console.log('  • NOT EXERCISED: [F3] a backslash in a file name (on Windows it is a separator)')
  // the pattern checks come first: the entry the line proposes is one dna reads
  expect(tokenSourceEntryProblem('/styles/[ab.css')?.why === 'unclosed "["', 'an absolute entry with an unclosed "[" is told about the "[" first')
  expect(TOKEN_SOURCE_ENTRY_FIX.includes('no leading "/"'), 'the tokenSources entry fix names the leading "/"')
  // a relative pattern is untouched
  expect(tokenSourceEntryProblem('styles/*.css') === null && expandGlobs(['styles/*.css'], root).length === 1, 'a relative pattern is read as before')
}
{
  const root = repo('abs-cli')
  const LINE = '⚠ tokenSources "/styles/*.css" is not a pattern dna reads (an absolute path) — not read; patterns are relative to the project root: write it as "styles/*.css"'
  setConfig(root, { tokenSources: ['/styles/*.css'] })
  const start = dna(root, ['start', '--force'])
  expect(declared(start.stdout) === 0 && start.stdout.includes(LINE), `dna start reads nothing through it and names it (palette ${declared(start.stdout)} declared; ${start.stdout.split('\n').find((l) => l.includes('/styles/')) ?? 'no line'})`)
  const check = dna(root, ['check', '--audit'])
  expect(check.stdout.includes(LINE) && check.stdout.includes('not counted for staleness: tokenSources "/styles/*.css" (not a pattern dna reads: an absolute path)'), 'dna check names it, and lists it as not counted for staleness')
  const scan = doctorCheck(root, 'scan-paths')
  const id = doctorCheck(root, 'identity')
  expect(scan?.status === 'warn' && scan.scanPathProblems.includes(LINE.slice(2)) && scan.fix === TOKEN_SOURCE_ENTRY_FIX, `dna doctor's scan-paths names it with the entry fix (${scan?.fix})`)
  expect(id.status === 'warn' && JSON.stringify(id.stalenessNotCounted) === JSON.stringify([{ pattern: '/styles/*.css', reason: 'not a pattern dna reads: an absolute path' }]) && id.detail.includes(`not counted for staleness: tokenSources "/styles/*.css" (not a pattern dna reads: an absolute path) — a commit to it does not mark the identity stale; ${TOKEN_SOURCE_ENTRY_FIX}`), `dna doctor's identity line agrees (${JSON.stringify(id.stalenessNotCounted)})`)
  // #403 review (M13) — scopeProblems places an absolute path inside the project against the root
  setConfig(root, { tokenSources: [`${root}/styles/*.css`] })
  const inRoot = dna(root, ['check', '--audit'])
  expect(inRoot.stdout.includes(`⚠ tokenSources ${JSON.stringify(`${root}/styles/*.css`)} is not a pattern dna reads (an absolute path) — not read; patterns are relative to the project root: write it as "styles/*.css"`), `dna check gives an absolute path inside the project its root-relative path (${inRoot.stdout.split('\n').find((l) => l.includes('absolute path')) ?? 'no line'})`)
  // the replacement the line gives is read and counted, with no line left
  setConfig(root, { tokenSources: ['styles/*.css'] })
  const fixed = dna(root, ['start', '--force'])
  git('git add -A && git commit -qm fixed', root)
  // #723 — a commit that touches the token file and keeps its value: counted, and not out of date (a changed
  // value would make doctor's line check's out-of-date line, which carries no count)
  write(root, 'styles/tokens.css', ':root{--ink:#222222}\n/* touched */\n')
  git('git commit -qam tok2', root)
  const after = doctorCheck(root, 'identity')
  expect(declared(fixed.stdout) === 1 && !fixed.stdout.includes('/styles/') && !doctorCheck(root, 'scan-paths') && staleCount(after.detail) === 1 && !after.stalenessNotCounted, `written as the line says, it is read (palette ${declared(fixed.stdout)}) and its commit counted (${after.status}: ${after.detail.slice(0, 120)})`)
}

// ── 2. a case mismatch: named where the file system ignores case, unchanged where it does not ─
{
  const probe = mk('probe')
  fs.writeFileSync(path.join(probe, 'probe'), '')
  const ignoresCase = fs.existsSync(path.join(probe, 'PROBE'))
  const root = repo('case')
  expect(caseOnlySpelling(root, 'styles/tokens.css') === null && caseOnlySpelling(root, 'nowhere/x.css') === null, 'a path spelled as on disk, or one that does not exist, is no case mismatch')
  setConfig(root, { tokenSources: ['Styles/tokens.css'] })
  const TOKEN_LINE = `tokenSources "Styles/tokens.css" matches styles/tokens.css ${CASE_ONLY} — git does not, so a commit to it does not mark the identity stale; write it as "styles/tokens.css"`
  const INCLUDE_LINE = `include path 'Src' matches src ${CASE_ONLY} — git does not, so a commit there does not mark the identity stale and a diff there is not checked; write it as 'src'`
  if (ignoresCase) {
    expect(caseOnlySpelling(root, 'Styles/tokens.css') === 'styles/tokens.css', 'the on-disk spelling is found')
    const start = dna(root, ['start', '--force'])
    expect(declared(start.stdout) === 1 && start.stdout.includes(`⚠ ${TOKEN_LINE}`), `tokenSources: dna start still reads it, and names it (palette ${declared(start.stdout)} declared)`)
    git('git add -A && git commit -qm recased', root)
    write(root, 'styles/tokens.css', ':root{--ink:#444444}\n')
    git('git commit -qam tok3', root)
    const check = dna(root, ['check', '--audit'])
    expect(check.stdout.includes(`⚠ ${TOKEN_LINE}`), 'tokenSources: dna check names it')
    const scan = doctorCheck(root, 'scan-paths')
    expect(scan?.status === 'warn' && scan.scanPathProblems.includes(TOKEN_LINE) && /as it is spelled on disk/.test(scan.fix) && !scan.fix.includes(TOKEN_SOURCE_ENTRY_FIX), `tokenSources: dna doctor's scan-paths names it, with the case fix (${scan?.fix})`)
    // the line is true: the commit to the token file is not counted — and (#403 review, F1) the
    // identity line says so: ⚠, never ✓, with the entry listed as not counted
    const NOT_COUNTED = [{ pattern: 'Styles/tokens.css', reason: `matches styles/tokens.css ${CASE_ONLY}`, write: 'styles/tokens.css' }]
    const SENTENCE = `not counted for staleness: tokenSources "Styles/tokens.css" (matches styles/tokens.css ${CASE_ONLY}) — a commit to it does not mark the identity stale; write it as "styles/tokens.css"`
    const id = doctorCheck(root, 'identity')
    // #723 — the commit is not counted, but the value it changed is compared: doctor says check's out-of-date line, and the not-counted line
    const OUT = 'identity is out of date: 1 declared value changed (palette.ink #222222 → #444444) — run `dna start --force` to refresh, read the "would make legal" list it prints, then commit .dna/identity.yaml'
    expect(staleCount(id.detail) === 0 && id.status === 'warn' && id.detail === `present, but ${OUT}; ${SENTENCE}` && id.fix === 'run `dna start --force` to refresh, read the "would make legal" list it prints, then commit .dna/identity.yaml; and write it as "styles/tokens.css"' && JSON.stringify(id.stalenessNotCounted) === JSON.stringify(NOT_COUNTED), `tokenSources: the commit is not counted, and dna doctor's identity line is ⚠ and says so (${id.status}: ${id.detail})`)
    expect(check.stdout.includes(`⚠ ${SENTENCE}`), 'tokenSources: dna check prints the not-counted line')
    const tools = {}
    checkToolGroup.register({ tool: (name, _d, _s, h) => { tools[name] = h } }, async () => ({ root }))
    const payload = JSON.parse((await quietly(() => tools.dna_check({ cwd: root }))).content[0].text)
    expect(JSON.stringify(payload.stalenessNotCounted) === JSON.stringify(NOT_COUNTED), `tokenSources: dna_check carries it in stalenessNotCounted (${JSON.stringify(payload.stalenessNotCounted)})`)
    // #403 review (F4) — an entry spelled as on disk lists no directory; wrongly-cased entries
    // under one directory list it once per pass over the config. #431 — the case check's own
    // listings (names only); the no-match check walks an entry's directory with file types, as
    // the model's `expandGlobs` does, and is not counted here
    const readdir = fs.readdirSync
    const listed = []
    fs.readdirSync = (...a) => { if (!a[1]?.withFileTypes) listed.push(String(a[0])); return readdir(...a) }
    try {
      scopeProblems(root, { includePaths: ['src'], tokenSources: ['styles/tokens.css', 'styles/*.css'] }) // generic-ok: test fixture path
      const exact = listed.length
      listed.length = 0
      scopeProblems(root, { includePaths: ['src'], tokenSources: ['Styles/tokens.css', 'Styles/*.css', 'STYLES/tokens.css'] }) // generic-ok: test fixture path
      const rootListings = listed.filter((d) => d === root).length
      expect(exact === 0 && rootListings === 1, `the case check lists nothing for entries spelled as on disk (${exact}) and the root once for three wrongly-cased ones (${rootListings})`)
    } finally { fs.readdirSync = readdir }
    // #403 review (M11) — a wrongly-cased entry that matches no file gets no case line
    expect(!scopeProblems(root, { includePaths: ['src'], tokenSources: ['Styles/nomatch.css'] }).some((l) => l.includes(CASE_ONLY)), 'a wrongly-cased entry that matches no file: no case line') // generic-ok: test fixture path
    // includePaths
    setConfig(root, { tokenSources: ['styles/tokens.css'], includePaths: ['Src'] })
    const s2 = dna(root, ['start', '--force'])
    const c2j = await quietly(() => runLint({ root, audit: true }))
    const d2 = doctorCheck(root, 'scan-paths')
    expect(s2.stdout.includes(`⚠ ${INCLUDE_LINE}`) && c2j.pathWarnings?.includes(INCLUDE_LINE) && d2?.scanPathProblems.includes(INCLUDE_LINE), `includePaths: dna start, dna check and dna doctor name it (${JSON.stringify(c2j.pathWarnings)})`)
    expect(c2j.coverage?.matched === 1, `includePaths: dna check still reads the file under it (${JSON.stringify(c2j.coverage)})`)
    // #403 review (F1) — a commit under it is not counted, and that is said: ⚠, never ✓
    git('git add -A && git commit -qm src-recased', root)
    write(root, 'src/a.css', '.a{color: var(--ink); padding:12px}\n') // generic-ok: test fixture path
    git('git commit -qam src', root)
    const INCLUDE_NOT_COUNTED = [{ key: 'includePaths', pattern: 'Src', reason: `matches src ${CASE_ONLY}`, write: 'src' }] // generic-ok: test fixture path
    const id2 = doctorCheck(root, 'identity')
    expect(staleCount(id2.detail) === 0 && id2.status === 'warn' && id2.detail === `present; not counted for staleness: includePaths "Src" (matches src ${CASE_ONLY}) — a commit to it does not mark the identity stale; write it as "src"` && JSON.stringify(id2.stalenessNotCounted) === JSON.stringify(INCLUDE_NOT_COUNTED), `includePaths: the commit under it is not counted, and dna doctor's identity line is ⚠ and says so (${id2.status}: ${id2.detail})`)
    const both = stalenessNotCountedLine([...NOT_COUNTED, ...INCLUDE_NOT_COUNTED, { pattern: '../x.css', reason: 'outside the project' }])
    expect(both.endsWith(`; ${TOKEN_SOURCE_OUTSIDE_FIX}; and write tokenSources "Styles/tokens.css" as "styles/tokens.css", write includePaths "Src" as "src"`), `several kinds: each fix once, each case entry with its spelling (${both})`)
    // spelled as on disk: no line
    setConfig(root, { includePaths: ['src'] }) // generic-ok: test fixture path
    expect(scopeProblems(root, { includePaths: ['src'], tokenSources: ['styles/tokens.css'] }).length === 0 && !doctorCheck(root, 'scan-paths'), 'spelled as on disk: no line') // generic-ok: test fixture path
  } else {
    console.log('  • NOT EXERCISED: [case] the case-insensitive part — this file system is case-sensitive (Linux): a wrongly-cased entry does not exist here; only "unchanged" is checked')
  }
  // a case-sensitive file system: today's behaviour, unchanged (the entry does not exist there)
  if (!ignoresCase) {
    const start = dna(root, ['start', '--force'])
    const problems = scopeProblems(root, { tokenSources: ['Styles/tokens.css'], includePaths: ['Src'] })
    expect(declared(start.stdout) === 0 && !problems.some((l) => l.includes(CASE_ONLY)), `case-sensitive: the wrongly-cased token source is not read and no case line is printed (palette ${declared(start.stdout)}; ${JSON.stringify(problems)})`)
  } else console.log('  • NOT EXERCISED: [case] the case-sensitive part — this file system ignores case (macOS): it is the Linux CI run')
}

// ── 3. outside the project: the fix says what clears the line, and it does ──────────────────
{
  const line = stalenessNotCountedLine([{ pattern: '../shared/tokens.css', reason: 'outside the project' }])
  expect(line.endsWith(`; ${TOKEN_SOURCE_OUTSIDE_FIX}`) && !/accept/.test(line), `the not-counted line gives what clears it, never "accept" (${line})`)
  const mixed = stalenessNotCountedLine([{ pattern: '../x.css', reason: 'outside the project' }, { pattern: '/a.css', reason: 'not a pattern dna reads: an absolute path' }])
  expect(mixed.endsWith(`; ${TOKEN_SOURCE_OUTSIDE_FIX}; and for the ones dna cannot read, ${TOKEN_SOURCE_ENTRY_FIX}`), `a mixed list gives both fixes, each once (${mixed})`)
  const root = repo('outside')
  write(path.dirname(root), `${path.basename(root)}-shared/tokens.css`, ':root{--line:#333333}\n')
  const OUT = `../${path.basename(root)}-shared/tokens.css`
  setConfig(root, { tokenSources: ['styles/tokens.css', OUT] })
  const start = dna(root, ['start', '--force'])
  // #613: a token source leading out of the repository is not read, and said so (it was read before)
  expect(declared(start.stdout) === 1 && /leads outside the repository/.test(start.stdout + start.all), `a token source outside the repository is not read by the model, and named (palette ${declared(start.stdout)} declared)`)
  git('git add -A && git commit -qm outside', root) // the identity's commit is the reference: nothing stale
  const id = doctorCheck(root, 'identity')
  // #613 review: an entry outside the repository is not read at all, so it has no staleness advice; the scan-paths
  // line and check's ℹ line name it, with the fix that applies (copy it into the repository)
  expect(!id.stalenessNotCounted && !/not counted/.test(id.detail ?? '') && /leads outside the repository/.test(doctorCheck(root, 'scan-paths')?.detail ?? ''), `dna doctor gives no staleness advice for it; scan-paths names it (${id.status}: ${(id.detail ?? '').slice(0, 80)})`)
  const check = dna(root, ['check', '--audit'])
  expect(!check.stdout.includes(TOKEN_SOURCE_OUTSIDE_FIX) && check.stdout.includes(`tokenSources ${JSON.stringify(OUT)} (outside the repository)`) && /fix: copy or vendor the file into the repository/.test(check.stdout), 'dna check names the entry as written on the ℹ line, with the copy-it-in fix, and not the staleness advice')
  // doing what it says clears it: the entry listed by a path inside the project…
  fs.copyFileSync(path.join(root, OUT), path.join(root, 'styles/shared.css'))
  setConfig(root, { tokenSources: ['styles/tokens.css', 'styles/shared.css'] })
  const inside = doctorCheck(root, 'identity')
  expect(!inside.stalenessNotCounted && !/not counted/.test(inside.detail), `listed by a path inside the project, the line is gone (${inside.status}: ${inside.detail.slice(0, 80)})`)
  // …or taken out
  setConfig(root, { tokenSources: ['styles/tokens.css'] })
  const out = doctorCheck(root, 'identity')
  expect(!out.stalenessNotCounted && !/not counted/.test(out.detail), `taken out, the line is gone (${out.status}: ${out.detail.slice(0, 80)})`)
}

// ── 4. plain relative patterns: no new line ──────────────────────────────────────────────────
{
  const root = repo('plain')
  const cfg = { includePaths: ['src'], tokenSources: ['styles/tokens.css', 'styles/*.css', 'src/**/*.css'] } // generic-ok: test fixture paths
  expect(scopeProblems(root, cfg).length === 0, 'plain relative patterns: no scan-paths line')
  setConfig(root, cfg)
  expect(!doctorCheck(root, 'scan-paths') && !doctorCheck(root, 'identity').stalenessNotCounted, 'plain relative patterns: dna doctor has no scan-paths line and nothing not counted')
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
