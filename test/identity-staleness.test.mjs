#!/usr/bin/env node
/**
 * Identity-staleness signal fixture (issue #77) — `.dna/identity.yaml` only ever
 * refreshes on an explicit `dna start --force`, so a warning it feeds (e.g.
 * ghost-tokens) can keep firing long after the source that triggered it was actually
 * fixed, with nothing telling the caller the warning might be phantom. This exercises
 * `identityStaleness` (via `runLint`'s `staleness` field) and its surfacing through
 * `dna_check`'s MCP payload (`mcp/tools/check-tools.mjs`).
 *
 * Mechanism under test: commits-since-extraction on `cfg.includePaths` (not raw file
 * mtime age) — see the reasoning comment on `identityStaleness` in core/lint.mjs.
 * Tri-state honesty is the point of every case here: staleness must be ABSENT (not
 * `false`, not a hedge string) unless there's a real commit gap on in-scope source.
 *
 *   1. Fresh identity, zero commits since extraction → no staleness field at all.
 *   2. Identity extracted, then a real commit touches in-scope source → staleness
 *      present with ageDays/commitsSinceExtraction/message, on both `runLint`'s return
 *      value and `dna_check`'s MCP payload.
 *   3. No git repo at all → no staleness claim, even though nothing here can honestly
 *      answer "has source changed since" without git — silence over a guess.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runStart, runLint } from '../core/index.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { fullCall } from './mcp-full-document.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

function fakeServer() {
  const tools = {}
  return { tools, tool: (name, _description, _schema, handler) => { tools[name] = handler } }
}
function parse(res) { return JSON.parse(res.content[0].text) }
async function quietly(fn) { const orig = console.log; console.log = () => {}; try { return await fn() } finally { console.log = orig } }

function git(cmd, cwd, env) { execSync(cmd, { cwd, stdio: 'pipe', env: env ? { ...process.env, ...env } : process.env }) }
function initGitRepo(root) {
  git('git init -q && git config maintenance.auto false && git config gc.auto 0', root)
  git('git config user.email test@example.com', root)
  git('git config user.name "Test"', root)
}

function baselineCss(root) {
  fs.mkdirSync(path.join(root, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(root, 'styles/app.css'), `
:root {
  --ink: #14141a;
  --paper: #fbfbf9;
  --brand: #0a5c36;
}
.page { color: var(--ink); background: var(--paper); padding: 16px; }
`)
}

console.log('\nidentity-staleness fixture — commits-since-extraction, tri-state honest')

// Nothing here waits for the clock (#280). A tracked, unmodified identity is measured by
// COMMITS after its own commit (`<commit>..HEAD`, #314), which a same-second tie cannot
// change; the mtime-fallback cases (6, 7, and the boundary case after 7) read the identity's
// FILE time, so they set it, and where the boundary itself is the point they set the commit's
// date too (GIT_COMMITTER_DATE), never "whatever time the steps happened to take".
const HOUR_AGO = new Date(Date.now() - 3600000)

// ── 1. fresh identity, git repo, zero commits since extraction → no staleness ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-fresh-'))
  initGitRepo(tmp)
  baselineCss(tmp)
  git('git add -A && git commit -q -m init', tmp)

  await runStart({ yes: true, root: tmp })
  git('git add -A && git commit -q -m "add identity"', tmp)

  const result = await runLint({ root: tmp, audit: true })
  expect(result.staleness === null, 'fresh identity with no commits since extraction: runLint reports no staleness')

  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: tmp }))
  const payload = parse(await fullCall(server.tools.dna_check)({ cwd: tmp }))
  expect(!('staleness' in payload), 'fresh identity: dna_check MCP payload has no staleness key at all (no manufactured noise)')
}

// ── 2. identity extracted, then a real commit touches in-scope source → staleness ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-old-'))
  initGitRepo(tmp)
  baselineCss(tmp)
  git('git add -A && git commit -q -m init', tmp)

  await runStart({ yes: true, root: tmp })
  git('git add -A && git commit -q -m "add identity"', tmp)

  // the actual signal being tested: a REAL commit lands after extraction and touches
  // in-scope source (styles/) — the only kind of event that should ever trip staleness.
  fs.appendFileSync(path.join(tmp, 'styles/app.css'), '\n.note { padding: 8px; }\n')
  git('git add -A && git commit -q -m "touch source after identity extraction"', tmp)

  const result = await runLint({ root: tmp, audit: true })
  expect(result.staleness !== null, 'a real post-extraction commit touching in-scope source: runLint reports staleness')
  expect(result.staleness?.commitsSinceExtraction === 1, 'reports exactly the one commit that touched in-scope source since extraction')
  expect(typeof result.staleness?.ageDays === 'number' && result.staleness.ageDays >= 0, 'reports a non-negative numeric age in days')
  // Issue #157: the message still NAMES `dna start --force` (it is the only way to
  // re-extract, and this check never auto-fixes anything) but must no longer present it
  // as a routine refresh — README's "What to commit" calls that out as destructive to
  // hand edits. So the assertion is tightened, not dropped: the command is named AND the
  // sentence states what survives it and points at the README.
  expect(/dna start --force/.test(result.staleness?.message ?? ''), 'message points at the explicit re-extraction command, never auto-fixes anything')
  expect(!/Re-run `dna start --force` to refresh/.test(result.staleness?.message ?? ''), 'message no longer recommends `--force` as a routine refresh (issue #157)')
  // Issue #158 widened the guarantee the message has to describe: `--force` preserves
  // every non-`code` provenance, not just `dna allow`, and prints a diff — and the one
  // thing that still does NOT survive (a hand-edited value left marked `from: code`) is
  // now the actionable part of the sentence.
  expect(/dna allow/.test(result.staleness?.message ?? '') && /What to commit/.test(result.staleness?.message ?? ''),
    'message states what --force preserves and points at the README section')
  expect(/from: figma|from: design/.test(result.staleness?.message ?? ''),
    'message states that any hand-recorded provenance survives --force, not only `dna allow` (issue #158)')
  expect(/diff/.test(result.staleness?.message ?? ''),
    'message says --force prints a diff of what changed (issue #158)')
  expect(/change `from` when you change a value by hand/.test(result.staleness?.message ?? ''),
    'message names the one case that still does not survive, actionably (issue #158)')

  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: tmp }))
  const payload = parse(await fullCall(server.tools.dna_check)({ cwd: tmp }))
  expect(!!payload.staleness, 'dna_check MCP payload surfaces the staleness field when a real gap exists')
  expect(payload.staleness?.commitsSinceExtraction === 1, 'MCP payload staleness matches runLint (same underlying signal)')
  expect(Array.isArray(payload.findings), 'existing findings array is still present and unchanged in shape')
  expect(typeof payload.summary?.errors === 'number' && typeof payload.summary?.warnings === 'number', 'existing summary shape unchanged')
}

// ── 3. no git repo at all → never fabricate a staleness claim without a real signal ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-nogit-'))
  baselineCss(tmp)
  await runStart({ yes: true, root: tmp })
  // back-date the identity heavily — if age-alone were the mechanism this would trip;
  // with no .git present there is no honest way to know whether source changed, so it
  // must stay silent rather than guess from the timestamp alone.
  const identityPath = path.join(tmp, '.dna/identity.yaml')
  const past = new Date(Date.now() - 30 * 86400000)
  fs.utimesSync(identityPath, past, past)

  const result = await runLint({ root: tmp, audit: true })
  expect(result.staleness === null, 'no git repo available: no staleness claim even with an old identity file (silence over a guess)')
}

// ── Issue #213 — mtime is not a stable staleness reference: a `git checkout`/clone
// resets a tracked file's mtime to "now", which used to make a genuinely stale identity
// report "0 commits since" (since = now) right after a checkout, and a plain `touch` on
// an untouched identity hid real staleness the same way. Fixed: prefer the identity's
// own last COMMIT date when it is tracked and has no local edits; fall back to mtime,
// with an explicit "untracked"/"modified" note, only when git's history cannot be
// trusted to describe the working copy. ──────────────────────────────────────────────

// 4. `touch`ing a tracked, unmodified identity must not hide a real staleness gap that
//    would otherwise be reported from the commit date.
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-touch-'))
  initGitRepo(tmp)
  baselineCss(tmp)
  git('git add -A && git commit -q -m init', tmp)

  await runStart({ yes: true, root: tmp })
  git('git add -A && git commit -q -m "add identity"', tmp)

  fs.appendFileSync(path.join(tmp, 'styles/app.css'), '\n.note { padding: 8px; }\n')
  git('git add -A && git commit -q -m "touch source after identity extraction"', tmp)

  const before = await runLint({ root: tmp, audit: true })
  expect(before.staleness?.commitsSinceExtraction === 1, '#213 touch: baseline (no touch yet) reports the one real commit')

  // A bare filesystem touch — mtime jumps to "now", but nothing about the identity's own
  // commit history changed. Using mtime as the reference would make the post-extraction
  // commit appear to have happened BEFORE "now" and vanish from `--since`; the fix reads
  // the commit date instead, so the touch must have no effect on the result at all.
  const future = new Date(Date.now() + 3600000)
  fs.utimesSync(path.join(tmp, '.dna/identity.yaml'), future, future)

  const after = await runLint({ root: tmp, audit: true })
  expect(after.staleness !== null, '#213 touch: a `touch` on a tracked, unmodified identity does not hide real staleness')
  expect(after.staleness?.commitsSinceExtraction === 1, '#213 touch: …and still reports the exact real commit count')
  expect(!/untracked|modified — age from file time/.test(after.staleness?.message ?? ''), '#213 touch: a tracked, unmodified identity is not described with the mtime-fallback wording')
}

// 5. `git checkout` of an OLDER identity (mtime reset to "now" by the checkout, but the
//    commit that wrote this content is genuinely old) must report age from the commit
//    date, not from the checkout-time mtime.
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-checkout-'))
  initGitRepo(tmp)
  baselineCss(tmp)
  git('git add -A && git commit -q -m init', tmp)

  await runStart({ yes: true, root: tmp })
  git('git add -A && git commit -q -m "add identity"', tmp)
  const identityCommit = execSync('git rev-parse HEAD', { cwd: tmp, encoding: 'utf8' }).trim()

  fs.appendFileSync(path.join(tmp, 'styles/app.css'), '\n.note { padding: 8px; }\n')
  git('git add -A && git commit -q -m "touch source after identity extraction"', tmp)

  // Simulate a fresh clone/checkout landing back on the identity's own commit: the
  // working-copy mtime for identity.yaml becomes "now" (checkout time), even though the
  // commit that captured it is the older one from before the source touch above.
  git(`git checkout -q ${identityCommit} -- .dna/identity.yaml`, tmp)

  const result = await runLint({ root: tmp, audit: true })
  expect(result.staleness !== null, '#213 checkout: an identity checked out to an older commit still reports staleness (not "0 commits" from a reset mtime)')
  expect(result.staleness?.commitsSinceExtraction === 1, '#213 checkout: …exactly the one real commit that happened after the identity\'s own commit date')
  expect(!/untracked|modified — age from file time/.test(result.staleness?.message ?? ''), '#213 checkout: still git-derived, not the mtime-fallback wording')
}

// 6. An UNTRACKED identity (never committed) has no git history to trust — falls back to
//    mtime, and says so explicitly.
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-untracked-'))
  initGitRepo(tmp)
  baselineCss(tmp)
  git('git add -A && git commit -q -m init', tmp)

  await runStart({ yes: true, root: tmp })
  // deliberately NOT committed — identity.yaml stays untracked.
  // The file time IS the reference here, so it is set, not left to how long the steps
  // around it took (#301): an hour before the commit below, whatever the machine's load.
  fs.utimesSync(path.join(tmp, '.dna/identity.yaml'), HOUR_AGO, HOUR_AGO)

  fs.appendFileSync(path.join(tmp, 'styles/app.css'), '\n.note { padding: 8px; }\n')
  // Stage only the source file, never `.dna/identity.yaml` — the whole point of this
  // case is that the identity is genuinely untracked (never `git add`ed).
  git('git add styles/app.css && git commit -q -m "touch source after identity extraction (identity still untracked)"', tmp)

  const result = await runLint({ root: tmp, audit: true })
  expect(result.staleness !== null, '#213 untracked: an untracked identity still gets a staleness signal (mtime fallback)')
  expect(/untracked — age from file time/.test(result.staleness?.message ?? ''), '#213 untracked: the message says explicitly it fell back to mtime because the file is untracked')
}

// 7. A tracked identity with LOCAL, uncommitted edits — git's committed history no
//    longer describes the working copy, so this falls back to mtime too, with distinct
//    "modified" wording (never confused with "untracked").
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-modified-'))
  initGitRepo(tmp)
  baselineCss(tmp)
  git('git add -A && git commit -q -m init', tmp)

  await runStart({ yes: true, root: tmp })
  git('git add -A && git commit -q -m "add identity"', tmp)

  fs.appendFileSync(path.join(tmp, 'styles/app.css'), '\n.note { padding: 8px; }\n')
  git('git add -A && git commit -q -m "touch source after identity extraction"', tmp)

  // Local, uncommitted edit to the identity file itself. The edit stamps the file with
  // "now", a moment AFTER the commit above: left alone, the commit was counted only when
  // both fell inside one second (git compares whole seconds), which is how this failed
  // under load. The file time is the reference, so it is set (#301).
  fs.appendFileSync(path.join(tmp, '.dna/identity.yaml'), '# a hand edit, never committed\n')
  fs.utimesSync(path.join(tmp, '.dna/identity.yaml'), HOUR_AGO, HOUR_AGO)

  const result = await runLint({ root: tmp, audit: true })
  expect(result.staleness !== null, '#213 modified: a locally-modified tracked identity still gets a staleness signal (mtime fallback)')
  expect(/modified — age from file time/.test(result.staleness?.message ?? ''), '#213 modified: the message says explicitly it fell back to mtime because of local edits')
  expect(!/untracked — age from file time/.test(result.staleness?.message ?? ''), '#213 modified: never mistaken for the untracked wording')
}

// 7b. The boundary of the mtime fallback, pinned with explicit times: `--since` is inclusive,
//     so a source commit made in the SAME SECOND as the identity's file time counts, and one
//     made a second before it does not. Every commit date and the file time are set, all in
//     the past, so nothing here depends on what the wall clock says.
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-boundary-'))
  initGitRepo(tmp)
  baselineCss(tmp)
  const datedAt = (d) => ({ GIT_COMMITTER_DATE: d, GIT_AUTHOR_DATE: d })
  git('git add -A && git commit -q -m init', tmp, datedAt('2020-01-01T10:00:00Z'))
  await runStart({ yes: true, root: tmp })
  git('git add -A && git commit -q -m "add identity"', tmp, datedAt('2020-01-01T11:00:00Z'))
  const COMMIT_AT = '2020-06-15T12:00:00Z'
  fs.appendFileSync(path.join(tmp, 'styles/app.css'), '\n.note { padding: 8px; }\n')
  git('git add -A && git commit -q -m "touch source after identity extraction"', tmp, datedAt(COMMIT_AT))
  fs.appendFileSync(path.join(tmp, '.dna/identity.yaml'), '# a hand edit, never committed\n')
  const at = new Date(COMMIT_AT)
  const countWithFileTime = async (date) => {
    fs.utimesSync(path.join(tmp, '.dna/identity.yaml'), date, date)
    return (await runLint({ root: tmp, audit: true })).staleness?.commitsSinceExtraction ?? null
  }
  expect(await countWithFileTime(new Date(at.getTime() - 1000)) === 1, '#280 boundary: file time one second BEFORE the source commit → the commit counts')
  expect(await countWithFileTime(at) === 1, '#280 boundary: file time in the SAME second as the source commit → it counts (`--since` is inclusive)')
  expect(await countWithFileTime(new Date(at.getTime() + 1000)) === null, '#280 boundary: file time one second AFTER the source commit → it does not count, and there is no staleness claim')
}

// ── #314. the commit that records the identity also touches checked source ──────────
// `--since=<its date>` counted that commit itself. Only commits AFTER it count now.
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-own-commit-'))
  initGitRepo(tmp)
  baselineCss(tmp)
  await runStart({ yes: true, root: tmp })
  git('git add -A && git commit -q -m "source and identity together"', tmp)

  const none = await runLint({ root: tmp, audit: true })
  expect(none.staleness === null, '#314 own commit: nothing committed after the identity commit → no staleness warning')

  // a later commit in the SAME second must still count (the bound is the commit, not a date)
  fs.appendFileSync(path.join(tmp, 'styles/app.css'), '\n.note { padding: 8px; }\n')
  git('git add -A && git commit -q -m "one later source commit"', tmp)
  const one = await runLint({ root: tmp, audit: true })
  expect(one.staleness?.commitsSinceExtraction === 1, `#314 own commit: one later commit reports 1, not 2 (got ${one.staleness?.commitsSinceExtraction})`)

  fs.appendFileSync(path.join(tmp, 'styles/app.css'), '\n.note2 { padding: 4px; }\n')
  git('git add -A && git commit -q -m "second later source commit"', tmp)
  const two = await runLint({ root: tmp, audit: true })
  expect(two.staleness?.commitsSinceExtraction === 2, `#314 own commit: two later commits report 2 (got ${two.staleness?.commitsSinceExtraction})`)
}

// ── #314. depth-1 clone: no staleness claim (deliberate) ────────────────────────────
// In a depth-1 clone git attributes the identity to the boundary commit, so "commits after
// the identity's commit" is not knowable; the documented rule is no claim over a guessed one.
{
  const origin = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-shallow-src-'))
  initGitRepo(origin)
  baselineCss(origin)
  await runStart({ yes: true, root: origin })
  git('git add -A && git commit -q -m "source and identity"', origin)
  fs.appendFileSync(path.join(origin, 'styles/app.css'), '\n.note { padding: 8px; }\n')
  git('git add -A && git commit -q -m "later source commit"', origin)
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-shallow-'))
  const clone = path.join(parent, 'clone')
  git(`git clone -q --depth 1 file://${origin} ${clone}`, parent); git('git config maintenance.auto false && git config gc.auto 0', clone)
  const result = await runLint({ root: clone, audit: true })
  expect(result.staleness === null, '#314 depth-1 clone: no staleness claim, neither a count nor a guess')
}

// ── #316. dna check, dna doctor, dna doctor --json and dna_doctor count over ONE scope ──────
// Doctor used to count over `identity.includePaths ?? ['src']` — a key the identity never
// holds — while check counted over the ds-lint config. Both now read the config's scope
// (core/scope.mjs), the excludes included.
const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
const staleCount = (text) => { const m = /(?:at least )?(\d+) commit\(s\) have touched checked source/.exec(text ?? ''); return m ? Number(m[1]) : null }
async function doctorCounts(root, extraArgs = []) {
  const { runDoctor } = await import('../core/index.mjs')
  const { doctorToolGroup } = await import('../mcp/tools/doctor-tools.mjs')
  const lib = (await runDoctor({ root })).checks.find((c) => c.id === 'identity')
  const cli = spawnSync(process.execPath, [DNA_BIN, 'doctor', ...extraArgs], { cwd: root, encoding: 'utf8' })
  const json = spawnSync(process.execPath, [DNA_BIN, 'doctor', '--json', ...extraArgs], { cwd: root, encoding: 'utf8' })
  const server = fakeServer()
  doctorToolGroup.register(server, async () => ({ root }))
  const mcp = parse(await server.tools.dna_doctor({ cwd: root })).checks.find((c) => c.id === 'identity')
  const jsonIdentity = JSON.parse(json.stdout).checks.find((c) => c.id === 'identity')
  return { lib, cli: staleCount(cli.stdout), json: staleCount(jsonIdentity.detail), jsonStatus: jsonIdentity.status, mcp: staleCount(mcp.detail), libCount: staleCount(lib.detail) }
}
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-scope-'))
  initGitRepo(tmp)
  baselineCss(tmp)
  fs.mkdirSync(path.join(tmp, 'lib/vendor'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'lib/x.css'), '.x { color: var(--ink); }\n')
  fs.writeFileSync(path.join(tmp, 'lib/vendor/v.css'), '.v { color: var(--ink); }\n')
  await quietly(() => runStart({ yes: true, root: tmp }))
  const cfgPath = path.join(tmp, 'ds-lint.config.json')
  fs.writeFileSync(cfgPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfgPath, 'utf8')), includePaths: ['styles', 'lib'], excludePaths: [path.join('lib', 'vendor')] }))
  git('git add -A && git commit -q -m "identity and config"', tmp)
  // two commits under a configured path that is not the built-in default, one under an excluded one
  fs.appendFileSync(path.join(tmp, 'lib/x.css'), '.y { padding: 8px; }\n')
  git('git add -A && git commit -q -m "lib change"', tmp)
  fs.appendFileSync(path.join(tmp, 'lib/vendor/v.css'), '.w { padding: 8px; }\n')
  git('git add -A && git commit -q -m "excluded change only"', tmp)
  fs.appendFileSync(path.join(tmp, 'styles/app.css'), '\n.z { padding: 8px; }\n')
  git('git add -A && git commit -q -m "styles change"', tmp)

  const check = (await quietly(() => runLint({ root: tmp, audit: true }))).staleness
  const d = await doctorCounts(tmp)
  expect(check?.commitsSinceExtraction === 2, `#316 scope: dna check counts the two commits in scope and not the one touching only an excluded path (got ${check?.commitsSinceExtraction})`)
  // #723 — no declared value changed, so the identity is not out of date (`ok`, check's ℹ line with the count)
  expect(d.lib.status === 'ok' && d.libCount === 2 && d.cli === 2 && d.json === 2 && d.mcp === 2 && d.jsonStatus === 'ok', `#316 scope: dna doctor, dna doctor --json and dna_doctor report the same 2 (${JSON.stringify({ lib: d.libCount, cli: d.cli, json: d.json, mcp: d.mcp })})`)
  expect(staleCount(check?.message) === d.libCount, '#316 scope: the check message and the doctor line carry the same count')

  // a commit touching only the excluded directory adds nothing anywhere
  fs.appendFileSync(path.join(tmp, 'lib/vendor/v.css'), '.u { padding: 4px; }\n')
  git('git add -A && git commit -q -m "another excluded change"', tmp)
  const again = await doctorCounts(tmp)
  expect((await quietly(() => runLint({ root: tmp, audit: true }))).staleness?.commitsSinceExtraction === 2 && again.libCount === 2, '#316 scope: a commit touching only an excluded path counts nowhere')

  // --config: doctor reads the config it is given, as check does
  const alt = path.join(tmp, 'alt.config.json')
  fs.writeFileSync(alt, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfgPath, 'utf8')), includePaths: ['styles'] }))
  git('git add -A && git commit -q -m "alt config"', tmp)
  const checkAlt = (await quietly(() => runLint({ root: tmp, audit: true, configPath: 'alt.config.json' }))).staleness
  const doctorAlt = await doctorCounts(tmp, ['--config=alt.config.json'])
  // #350 — the commit that added alt.config.json counts too: it is the config this run loaded
  expect(checkAlt?.commitsSinceExtraction === 2 && doctorAlt.cli === 2 && doctorAlt.json === 2, `#316 scope: with --config both count over that config's scope, the commit adding that config included (#350) (check ${checkAlt?.commitsSinceExtraction}, doctor ${doctorAlt.cli}, --json ${doctorAlt.json})`)
  // …and only the config this run loaded: with the default config the alt.config.json commit adds nothing
  expect((await quietly(() => runLint({ root: tmp, audit: true }))).staleness?.commitsSinceExtraction === 2, '#350: a commit touching a ds-lint config this run did not load counts nothing')

  // an unreadable ds-lint config: no scope, so no count — said on the line, never `ok`
  fs.writeFileSync(cfgPath, '{ not json')
  const { runDoctor } = await import('../core/index.mjs')
  const broken = (await runDoctor({ root: tmp })).checks.find((c) => c.id === 'identity')
  expect(broken.status === 'unknown' && /staleness not checked — the ds-lint config could not be read/.test(broken.detail), `#316 scope: an unreadable config leaves the identity line unknown, staleness not checked (${broken.status}: ${broken.detail})`)
}

// ── #316 review. renames and merges against the scope ─────────────────────────────────
// `app` is included, `app/vendor` excluded. Each case starts from a fresh repo with the
// identity committed and counts what follows.
async function scopedRepo(name) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-stale-${name}-`))
  initGitRepo(tmp)
  git('git checkout -q -b main', tmp)
  fs.mkdirSync(path.join(tmp, 'app/vendor'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'outside'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'app/a.css'), ':root { --ink: #14141a; }\n.a { color: var(--ink); }\n')
  fs.writeFileSync(path.join(tmp, 'app/r.css'), '.r { padding: 8px; }\n')
  fs.writeFileSync(path.join(tmp, 'app/vendor/v.css'), '.v { padding: 8px; }\n')
  fs.writeFileSync(path.join(tmp, 'outside/o.css'), '.o { padding: 8px; }\n')
  await quietly(() => runStart({ yes: true, root: tmp }))
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(tmp, 'ds-lint.config.json'), 'utf8')), includePaths: ['app'], excludePaths: [path.join('app', 'vendor')] }))
  git('git add -A && git commit -q -m "identity"', tmp)
  return tmp
}
const countIn = async (root) => (await quietly(() => runLint({ root, audit: true }))).staleness?.commitsSinceExtraction ?? 0
for (const [label, from, to, want] of [
  ['in scope → excluded directory', 'app/r.css', 'app/vendor/r.css', 1],
  ['in scope → node_modules', 'app/r.css', 'app/node_modules/r.css', 1],
  ['excluded → in scope', 'app/vendor/v.css', 'app/v.css', 1],
  ['in scope → outside the include entries', 'app/r.css', 'outside/r.css', 1],
  ['excluded → outside the include entries', 'app/vendor/v.css', 'outside/v.css', 0],
]) {
  const tmp = await scopedRepo('rename')
  fs.mkdirSync(path.dirname(path.join(tmp, to)), { recursive: true })
  git(`git mv ${from} ${to} && git commit -q -m rename`, tmp)
  const n = await countIn(tmp)
  expect(n === want, `#316 rename ${label}: ${want ? 'counts — an in-scope file was removed or added' : 'counts nothing'} (got ${n})`)
}
{
  // a merge of two branches that each changed only the excluded directory
  const tmp = await scopedRepo('merge-excluded')
  git('git checkout -q -b side', tmp)
  fs.appendFileSync(path.join(tmp, 'app/vendor/v.css'), '.s { padding: 4px; }\n')
  git('git commit -qam side', tmp)
  git('git checkout -q main', tmp)
  fs.writeFileSync(path.join(tmp, 'app/vendor/w.css'), '.w { padding: 4px; }\n')
  git('git add -A && git commit -q -m main', tmp)
  git('git merge -q --no-edit side', tmp)
  const n = await countIn(tmp)
  expect(n === 0, `#316 merge: a merge of changes to excluded paths only counts nothing (got ${n})`)
}
{
  // an in-scope side branch merged into a main that only touched excluded paths: the side's
  // commits count; the merge only brings them in (no scoped file differs from both parents)
  const tmp = await scopedRepo('merge-side')
  git('git checkout -q -b side', tmp)
  fs.appendFileSync(path.join(tmp, 'app/a.css'), '.s1 { padding: 4px; }\n')
  git('git commit -qam s1', tmp)
  fs.appendFileSync(path.join(tmp, 'app/a.css'), '.s2 { padding: 4px; }\n')
  git('git commit -qam s2', tmp)
  git('git checkout -q main', tmp)
  fs.appendFileSync(path.join(tmp, 'app/vendor/v.css'), '.m { padding: 4px; }\n')
  git('git commit -qam main', tmp)
  git('git merge -q --no-edit side', tmp)
  const n = await countIn(tmp)
  expect(n === 2, `#316 merge: an in-scope side branch merged into an excluded-only main counts its 2 commits, not the merge (got ${n})`)
}
{
  // the shape of a real project: the identity is recorded on a branch after some work there,
  // main gets one commit, main is merged into the branch, and the branch is merged back.
  // Only main's commit is new since the identity; neither merge changes anything itself.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-pr-'))
  initGitRepo(tmp)
  git('git checkout -q -b main', tmp)
  baselineCss(tmp)
  git('git add -A && git commit -q -m base', tmp)
  git('git checkout -q -b feat', tmp)
  fs.appendFileSync(path.join(tmp, 'styles/app.css'), '\n.f1 { padding: 8px; }\n')
  git('git commit -qam "branch work before the identity"', tmp)
  await quietly(() => runStart({ yes: true, root: tmp }))
  git('git add -A && git commit -q -m identity', tmp)
  git('git checkout -q main', tmp)
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), '.m { padding: 8px; }\n')
  git('git add -A && git commit -q -m "main commit"', tmp)
  git('git checkout -q feat', tmp)
  git('git merge -q --no-edit main', tmp)
  git('git checkout -q main', tmp)
  git('git merge -q --no-ff --no-edit feat', tmp)
  const n = await countIn(tmp)
  expect(n === 1, `#316 merge: identity recorded on a branch, main merged in, the branch merged back — only main's own commit counts (got ${n})`)
}
{
  // a merge of two excluded-only branches that edits a scoped file in the merge itself
  const tmp = await scopedRepo('merge-edit')
  git('git checkout -q -b side', tmp)
  fs.appendFileSync(path.join(tmp, 'app/vendor/v.css'), '.s { padding: 4px; }\n')
  git('git commit -qam side', tmp)
  git('git checkout -q main', tmp)
  fs.writeFileSync(path.join(tmp, 'app/vendor/w.css'), '.w { padding: 4px; }\n')
  git('git add -A && git commit -q -m main', tmp)
  git('git merge -q --no-commit --no-ff side', tmp)
  fs.appendFileSync(path.join(tmp, 'app/a.css'), '.edited-in-merge { padding: 4px; }\n')
  git('git add -A && git commit -q --no-edit', tmp)
  const n = await countIn(tmp)
  expect(n === 1, `#316 merge: an edit to a scoped file made in the merge counts the merge (got ${n})`)
}
{
  // an octopus merge of excluded-only branches, and one with an in-scope branch
  for (const [label, inScope, want] of [['excluded-only', false, 0], ['one in-scope branch', true, 1]]) {
    const tmp = await scopedRepo('octopus')
    for (const b of ['b1', 'b2']) {
      git(`git checkout -q -b ${b} main`, tmp)
      const f = inScope && b === 'b2' ? 'app/b2.css' : `app/vendor/${b}.css`
      fs.writeFileSync(path.join(tmp, f), `.${b} { padding: 4px; }\n`)
      git(`git add -A && git commit -q -m ${b}`, tmp)
    }
    git('git checkout -q main', tmp)
    git('git merge -q --no-edit b1 b2', tmp)
    const n = await countIn(tmp)
    expect(n === want, `#316 merge: an octopus merge, ${label} — ${want} (the branch commit${want ? '' : 's count nothing and so does the merge'}) (got ${n})`)
  }
}
{
  // a merge whose conflict resolution edits a scoped file
  const tmp = await scopedRepo('merge-conflict')
  git('git checkout -q -b side', tmp)
  fs.writeFileSync(path.join(tmp, 'app/r.css'), '.r { padding: 12px; }\n')
  git('git commit -qam side', tmp)
  git('git checkout -q main', tmp)
  fs.writeFileSync(path.join(tmp, 'app/r.css'), '.r { padding: 16px; }\n')
  git('git commit -qam main', tmp)
  try { git('git merge -q --no-edit side', tmp) } catch { /* the conflict, resolved below */ }
  fs.writeFileSync(path.join(tmp, 'app/r.css'), '.r { padding: 20px; }\n')
  git('git add -A && git commit -q --no-edit', tmp)
  const n = await countIn(tmp)
  expect(n === 3, `#316 merge: both branch commits and the merge resolving a conflict in a scoped file count (got ${n})`)
}

// ── #316 review 2. git that does not answer while counting: "not checked", never a tick ─────
{
  const realGit = execSync('command -v git', { encoding: 'utf8', shell: '/bin/sh' }).trim()
  const tmp = await scopedRepo('unanswered')
  fs.appendFileSync(path.join(tmp, 'app/a.css'), '.later { padding: 4px; }\n')
  git('git commit -qam later', tmp)
  await import('../core/index.mjs')
  // the counting `git log` (the one that lists names) blocks until killed, or prints 70 MB
  for (const [label, act, env, re] of [
    // (any staleness call may be the one named: under load a real one can be slower than 400 ms)
    ['times out', 'exec tail -f /dev/null', { DNA_GIT_TIMEOUT_MS: '400' }, /^git did not answer within 400 ms \(git [\w-]+\)$/],
    ['prints more than the output limit', 'head -c 70000000 /dev/zero; exit 0', {}, /^git log failed: output over \d+ bytes$/],
  ]) {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-fakegit-'))
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do\n  case "$a" in\n    --name-only) ${act} ;;\n  esac\ndone\nexec "${realGit}" "$@"\n`, { mode: 0o755 })
    const childEnv = { ...process.env, ...env, PATH: bin + path.delimiter + process.env.PATH }
    const check = spawnSync(process.execPath, [DNA_BIN, 'check', '--audit', '--only=lint'], { cwd: tmp, encoding: 'utf8', env: childEnv, maxBuffer: 1 << 26 })
    const line = check.stdout.split('\n').find((l) => /staleness/.test(l))?.trim() ?? ''
    expect(new RegExp(`^⚠ identity staleness not checked — ${re.source.slice(1, -1)}$`).test(line), `#316 git ${label}: dna check says staleness was not checked, and why (${line})`)
    const doc = spawnSync(process.execPath, [DNA_BIN, 'doctor', '--json'], { cwd: tmp, encoding: 'utf8', env: childEnv })
    const id = JSON.parse(doc.stdout).checks.find((c) => c.id === 'identity')
    expect(id.status === 'unknown' && /^present; staleness not checked — /.test(id.detail) && re.test(id.detail.replace(/^present; staleness not checked — /, '')), `#316 git ${label}: dna doctor's identity line is unknown, never ✓ (${id.status}: ${id.detail})`)
    // the library result (in this process the timeout is the 10 s default, so only the output
    // limit is asked here): the reason, and no staleness claim
    if (label === 'prints more than the output limit') {
      const P = process.env.PATH
      process.env.PATH = childEnv.PATH
      let ret
      try { ret = await quietly(() => runLint({ root: tmp, audit: true })) } finally { process.env.PATH = P }
      expect(ret.staleness === null && re.test(ret.stalenessNotChecked ?? ''), `#316 git ${label}: runLint returns stalenessNotChecked and no staleness (${ret.stalenessNotChecked})`)
      const server = fakeServer()
      checkToolGroup.register(server, async () => ({ root: tmp }))
      process.env.PATH = childEnv.PATH
      let payload
      try { payload = parse(await fullCall(server.tools.dna_check)({ cwd: tmp })) } finally { process.env.PATH = P }
      expect(!('staleness' in payload) && re.test(payload.stalenessNotChecked ?? ''), `#316 git ${label}: dna_check carries stalenessNotChecked (${payload.stalenessNotChecked})`)
    }
  }

  // ── #334 (item 6) — the behaviours above that no test pinned ──
  // A fake git that acts on one call, picked by two adjacent arguments (`ls-files --`, the
  // staleness check's own; `rev-parse --git-path`; `--name-only` on the counting `log`).
  const fakeGit = (match, act) => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-fakegit334-'))
    const [first, second] = match
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nprev=""\nfor a in "$@"; do\n  if [ "$prev" = "${first}" ] && [ "$a" = "${second}" ]; then ${act}; fi\n  if [ -z "${second}" ] && [ "$a" = "${first}" ]; then ${act}; fi\n  prev="$a"\ndone\nexec "${realGit}" "$@"\n`, { mode: 0o755 })
    return { ...process.env, PATH: bin + path.delimiter + process.env.PATH }
  }
  const checkLine = (env) => {
    const r = spawnSync(process.execPath, [DNA_BIN, 'check', '--audit', '--only=lint'], { cwd: tmp, encoding: 'utf8', env, maxBuffer: 1 << 26 })
    return r.stdout.split('\n').find((l) => /staleness/.test(l))?.trim() ?? ''
  }
  const doctorIdentity = (env, root = tmp) => JSON.parse(spawnSync(process.execPath, [DNA_BIN, 'doctor', '--json'], { cwd: root, encoding: 'utf8', env }).stdout).checks.find((c) => c.id === 'identity')
  const HANG = 'exec tail -f /dev/null'
  // #404 (the flake of #425, item 10) — for 8c the calls BEFORE the hung one are answered here, at
  // once, from canned output, instead of by a real git: under load a real `git ls-files`,
  // `status` or `log` could itself take over the 400 ms limit, and the line then named THAT call
  // ("git did not answer within 400 ms (git ls-files)"), not the shallow probe. With these
  // answers only `rev-parse --git-path` can time out. The three calls are the ones the check
  // makes first (`ls-files -- <identity>`, `status --porcelain`, `log -1 --format=%H %cI`); the
  // canned answers are what a tracked, unmodified identity gives. Everything else still reaches
  // the real git. `calls.log` records which calls were canned, so the test also proves the
  // fake served them (it does not prove less: the same line, naming the same call).
  // The limit for this case is CANNED_MS, not 400: `DNA_GIT_TIMEOUT_MS` also covers STARTING the
  // fake `/bin/sh` script, which under load can take over 400 ms before it answers a thing
  // (6 failures in 30 loaded runs at 400). The hung call never answers, so a longer limit only
  // costs time, and the line still names `git rev-parse`. Only the shallow probe
  // (`rev-parse --git-path shallow`) hangs; doctor's hook probe (`--git-path hooks/pre-commit`) goes
  // to the real git at once, so doctor waits for one hang, not two.
  const CANNED_MS = 2500
  const cannedThenHang = () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-fakegit404-'))
    const log = path.join(bin, 'calls.log')
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
prev=""
for a in "$@"; do
  if [ "$prev" = "ls-files" ] && [ "$a" = "--" ]; then echo canned ls-files >> "${log}"; echo ".dna/identity.yaml"; exit 0; fi
  if [ "$prev" = "status" ] && [ "$a" = "--porcelain" ]; then echo canned status >> "${log}"; exit 0; fi
  if [ "$a" = "-1" ] && [ "$prev" = "log" ]; then echo canned log >> "${log}"; echo "0000000000000000000000000000000000000000 2020-01-01T00:00:00+00:00"; exit 0; fi
  if [ "$prev" = "--git-path" ] && [ "$a" = "shallow" ]; then echo hang rev-parse >> "${log}"; ${HANG}; fi
  prev="$a"
done
exec "${realGit}" "$@"
`, { mode: 0o755 })
    return { env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH }, log }
  }
  // 8b, 8c — a call that times out BEFORE the count: the identity's `ls-files`, and the shallow probe
  for (const [label, match, call] of [['the identity\'s ls-files', ['ls-files', '--'], 'ls-files'], ['the shallow probe (rev-parse --git-path)', ['rev-parse', '--git-path'], 'rev-parse']]) {
    const canned = call === 'rev-parse' ? cannedThenHang() : null
    const ms = canned ? CANNED_MS : 400
    const env = { ...(canned ? canned.env : fakeGit(match, HANG)), DNA_GIT_TIMEOUT_MS: String(ms) }
    const line = checkLine(env)
    if (canned) {
      // a log that was never written is a named failure, not a crash that stops the file
      const seen = new Set(fs.existsSync(canned.log) ? fs.readFileSync(canned.log, 'utf8').split('\n').filter(Boolean) : [])
      expect(['canned ls-files', 'canned status', 'canned log', 'hang rev-parse'].every((l) => seen.has(l)), `#404 ${label}: the calls before it were answered by the fake, so only this one could time out (${[...seen].join(', ') || 'no calls.log'})`)
    }
    expect(line === `⚠ identity staleness not checked — git did not answer within ${ms} ms (git ${call})`, `#334 ${label} times out: dna check says staleness was not checked, naming that call (${line})`)
    const id = doctorIdentity(env)
    expect(id.status === 'unknown' && id.detail === `present; staleness not checked — git did not answer within ${ms} ms (git ${call})`, `#334 ${label} times out: dna doctor's identity line is unknown, with the reason (${id.status}: ${id.detail})`)
  }
  // 8e — #402: a git FAILURE (here the count exiting 128) is "not checked" too, with git's reason;
  // it used to be silent, and doctor's identity line a ✓ (test/token-source-entries.test.mjs has the rest)
  {
    const env = fakeGit(['--name-only', ''], 'echo "fatal: bad object" >&2; exit 128')
    const line = checkLine(env)
    expect(line.startsWith('⚠ identity staleness not checked — git log failed: fatal: bad object; '), `#402 the counting log fails with exit 128: dna check says staleness was not checked, and why (${line || 'none'})`)
    const id = doctorIdentity(env)
    expect(id.status === 'unknown' && id.detail === 'present; staleness not checked — git log failed: fatal: bad object', `#402 ...and dna doctor's identity line is unknown, never ok (${id.status}: ${id.detail})`)
  }
  // 8i — an identity line that is already a warning keeps the not-checked reason
  {
    const dup = await scopedRepo('unanswered-dup')
    const idPath = path.join(dup, '.dna/identity.yaml')
    const text = fs.readFileSync(idPath, 'utf8')
    const inkLine = text.split('\n').find((l) => /^ {2}ink: \{/.test(l))
    fs.writeFileSync(idPath, text.replace(inkLine, `${inkLine}\n${inkLine.replace('#14141a', '#202020')}`)) // a key written twice
    git('git add -A && git commit -q -m "duplicate key"', dup)
    fs.appendFileSync(path.join(dup, 'app/a.css'), '.later { padding: 4px; }\n')
    git('git commit -qam later', dup)
    const env = { ...fakeGit(['--name-only', ''], HANG), DNA_GIT_TIMEOUT_MS: '400' }
    const id = doctorIdentity(env, dup)
    expect(id.status === 'warn' && /^present, but 1 duplicated key — .*; staleness not checked — git did not answer within 400 ms \(git [\w-]+\)$/.test(id.detail), `#334 a duplicated key AND git timing out: the warn line keeps "staleness not checked — <reason>" (${id.status}: ${id.detail})`)
  }
}

// ── #316. a shallow clone deeper than 1: a lower bound, said as one ─────────────────────
// Six source commits after the identity. A full clone says 6, exactly as before; depth 3
// can only see two of them and says `at least 2`; depth 1 still makes no claim (#314).
{
  const origin = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-deep-src-'))
  initGitRepo(origin)
  baselineCss(origin)
  await quietly(() => runStart({ yes: true, root: origin }))
  git('git add -A && git commit -q -m "source and identity"', origin)
  for (let i = 0; i < 6; i++) {
    fs.appendFileSync(path.join(origin, 'styles/app.css'), `\n.n${i} { padding: 8px; }\n`)
    git(`git add -A && git commit -q -m "source commit ${i}"`, origin)
  }
  const cloneAt = async (depth) => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-deep-'))
    const clone = path.join(parent, 'clone')
    git(`git clone -q ${depth ? `--depth ${depth} ` : ''}file://${origin} ${clone}`, parent); git('git config maintenance.auto false && git config gc.auto 0', clone)
    return { clone, staleness: (await quietly(() => runLint({ root: clone, audit: true }))).staleness }
  }
  const full = await cloneAt(0)
  const inOrigin = (await quietly(() => runLint({ root: origin, audit: true }))).staleness
  expect(full.staleness?.commitsSinceExtraction === 6 && !('historyTruncated' in full.staleness) && /; 6 commit\(s\) have touched checked source since — findings may be stale/.test(full.staleness.message) && !/at least|shallow/.test(full.staleness.message), `#316 full clone: 6, said as exact, no historyTruncated key (${full.staleness?.message?.slice(0, 90)})`)
  expect(full.staleness?.message === inOrigin?.message, '#316 full clone: the message is the one the original repository prints')
  const d3 = await cloneAt(3)
  expect(d3.staleness?.commitsSinceExtraction === 2 && d3.staleness.historyTruncated === true, `#316 depth 3: counts the 2 commits it can see and marks the count truncated (${JSON.stringify({ n: d3.staleness?.commitsSinceExtraction, t: d3.staleness?.historyTruncated })})`)
  expect(/^identity last extracted at least \d+ day\(s\) ago; at least 2 commit\(s\) have touched checked source since \(a shallow clone: history before its boundary is not here, so the real age and count can be higher\) — findings may be stale/.test(d3.staleness?.message ?? ''), `#316 depth 3: the message says "at least" and why (${d3.staleness?.message?.slice(0, 200)})`)
  const d3doctor = (await doctorCounts(d3.clone))
  expect(/at least 2 commit\(s\)/.test(d3doctor.lib.detail) && d3doctor.mcp === 2, '#316 depth 3: dna doctor and dna_doctor say the same lower bound')
  const d1 = await cloneAt(1)
  expect(d1.staleness === null, '#316 depth 1: still no staleness claim (#314)')
}
{
  // the identity's commit inside the visible history of a shallow clone: the count is exact
  const origin = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-inside-src-'))
  initGitRepo(origin)
  baselineCss(origin)
  git('git add -A && git commit -q -m base', origin)
  for (let i = 0; i < 3; i++) { fs.appendFileSync(path.join(origin, 'styles/app.css'), `\n.p${i} { padding: 8px; }\n`); git(`git add -A && git commit -q -m "pre ${i}"`, origin) }
  await quietly(() => runStart({ yes: true, root: origin }))
  git('git add -A && git commit -q -m identity', origin)
  for (let i = 0; i < 2; i++) { fs.appendFileSync(path.join(origin, 'styles/app.css'), `\n.q${i} { padding: 8px; }\n`); git(`git add -A && git commit -q -m "after ${i}"`, origin) }
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-inside-'))
  const clone = path.join(parent, 'clone')
  git(`git clone -q --depth 4 file://${origin} ${clone}`, parent); git('git config maintenance.auto false && git config gc.auto 0', clone)
  const st = (await quietly(() => runLint({ root: clone, audit: true }))).staleness
  const full = (await quietly(() => runLint({ root: origin, audit: true }))).staleness
  expect(st?.commitsSinceExtraction === 2 && !('historyTruncated' in st) && st.message === full?.message, `#316 shallow, identity inside the visible history: the exact count, said as in the full repository (${st?.message?.slice(0, 100)})`)
}
{
  // the identity's commit is inside the clone, but a side branch merged after it is cut off:
  // some commits after the identity are missing, so the count is still a lower bound
  const origin = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-sidecut-src-'))
  initGitRepo(origin)
  git('git checkout -q -b main', origin)
  baselineCss(origin)
  git('git add -A && git commit -q -m base', origin)
  const touch = (label) => { fs.appendFileSync(path.join(origin, 'styles/app.css'), `\n.${label} { padding: 8px; }\n`); git(`git add -A && git commit -q -m ${label}`, origin) }
  git('git checkout -q -b side', origin)
  for (const s of ['s0', 's1', 's2', 's3']) { fs.writeFileSync(path.join(origin, `styles/${s}.css`), `.${s} { padding: 8px; }\n`); git(`git add -A && git commit -q -m ${s}`, origin) }
  git('git checkout -q main', origin)
  touch('p1'); touch('p2')
  await quietly(() => runStart({ yes: true, root: origin }))
  git('git add -A && git commit -q -m identity', origin)
  touch('a1')
  git('git merge -q --no-edit side', origin)
  const full = (await quietly(() => runLint({ root: origin, audit: true }))).staleness
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-sidecut-'))
  const clone = path.join(parent, 'clone')
  git(`git clone -q --depth 4 file://${origin} ${clone}`, parent); git('git config maintenance.auto false && git config gc.auto 0', clone)
  const identityCommit = execSync('git log -1 --format=%H -- .dna/identity.yaml', { cwd: clone, encoding: 'utf8' }).trim()
  const boundaries = fs.readFileSync(path.join(clone, '.git', 'shallow'), 'utf8').split('\n').filter(Boolean)
  const st = (await quietly(() => runLint({ root: clone, audit: true }))).staleness
  expect(!boundaries.includes(identityCommit) && st?.historyTruncated === true && st.commitsSinceExtraction < full.commitsSinceExtraction && /at least/.test(st.message), `#316 shallow, a side branch after the identity cut off: still "at least" (${st?.commitsSinceExtraction} of ${full?.commitsSinceExtraction}; identity a boundary: ${boundaries.includes(identityCommit)})`)
}

// ── #350. the files the identity is read from count too, added to the includePaths count ──
// `includePaths` is `app/shared`; the token sources, the theme config and the ds-lint config
// sit outside it. A commit touching any of them counts, once, in check, doctor and both MCP
// tools; the message names what moved. A project whose token sources sit inside
// `includePaths` gets the sentence it always got.
async function readFromRepo(name, { tokenSources = ['app/**/*.css'], files = {} } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-stale-350-${name}-`))
  initGitRepo(tmp)
  fs.mkdirSync(path.join(tmp, 'app/shared'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'app/index.css'), ':root { --ink: #111111; }\n')
  fs.writeFileSync(path.join(tmp, 'app/shared/a.css'), '.a { color: var(--ink); padding: 8px; }\n')
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true }); fs.writeFileSync(path.join(tmp, f), text) }
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['app/shared'], tokenSources }))
  await quietly(() => runStart({ yes: true, root: tmp }))
  git('git add -A && git commit -q -m identity', tmp)
  return tmp
}
const commitEdit = (root, edits, msg) => {
  for (const [f, text] of Object.entries(edits)) { if (text === null) fs.rmSync(path.join(root, f)); else fs.writeFileSync(path.join(root, f), text) }
  git(`git add -A && git commit -q -m "${msg}"`, root)
}
async function allCounts(root) {
  const check = (await quietly(() => runLint({ root, audit: true }))).staleness
  const d = await doctorCounts(root)
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root }))
  const mcpCheck = parse(await fullCall(server.tools.dna_check)({ cwd: root })).staleness
  return { check: check?.commitsSinceExtraction ?? null, message: check?.message ?? '', mcpCheck: mcpCheck?.commitsSinceExtraction ?? null, doctor: d.libCount, cli: d.cli, json: d.json, mcp: d.mcp, doctorDetail: d.lib.detail }
}
const brief = (c) => JSON.stringify({ ...c, message: c.message.slice(0, 140), doctorDetail: undefined })
const allSay = (c, n) => c.check === n && c.mcpCheck === n && c.doctor === n && c.cli === n && c.json === n && c.mcp === n
{
  // the issue's reproduction: a token edit in a stylesheet outside includePaths
  const tmp = await readFromRepo('repro')
  commitEdit(tmp, { 'app/index.css': ':root { --ink: #222222; }\n' }, 'token edit')
  const c = await allCounts(tmp)
  expect(allSay(c, 1), `#350 repro: a commit to a token source outside includePaths counts, the same 1 in check, dna_check, doctor, doctor CLI, --json and dna_doctor (${brief(c)})`)
  expect(/1 commit\(s\) have touched checked source or the files the identity is read from \(token sources\) since/.test(c.message) && c.doctorDetail.includes('the files the identity is read from (token sources)'), `#350 repro: the message says token sources moved (${c.message.slice(0, 160)})`)
  // a later usage edit adds one; a commit touching both a token source and checked source counts once
  commitEdit(tmp, { 'app/shared/a.css': '.a { color: var(--ink); padding: 12px; }\n' }, 'usage edit')
  commitEdit(tmp, { 'app/index.css': ':root { --ink: #333333; }\n', 'app/shared/a.css': '.a { color: var(--ink); padding: 16px; }\n' }, 'both')
  const both = await allCounts(tmp)
  expect(allSay(both, 3), `#350: a commit touching a token source and checked source counts once (3 commits, ${brief(both)})`)
  // a token source deleted since still counts (git lists it; the walk cannot find it)
  commitEdit(tmp, { 'app/index.css': null }, 'delete tokens')
  expect((await quietly(() => runLint({ root: tmp, audit: true }))).staleness?.commitsSinceExtraction === 4, '#350: a commit deleting a token source counts')
}
{
  // a token pattern git cannot be asked about (outside the project) adds nothing and does not
  // stop the count: git would refuse the whole call over that one pathspec
  const tmp = await readFromRepo('outside', { tokenSources: ['app/**/*.css', '../elsewhere/*.css'] })
  // …and it is named, never silent: before any commit (no staleness) and after one
  const want = JSON.stringify([{ pattern: '../elsewhere/*.css', reason: 'outside the project' }])
  const LINE = 'not counted for staleness: tokenSources "../elsewhere/*.css" (outside the project)'
  const fresh = await quietly(() => runLint({ root: tmp, audit: true }))
  const { runDoctor } = await import('../core/index.mjs')
  const freshDoctor = (await runDoctor({ root: tmp })).checks.find((c) => c.id === 'identity')
  expect(fresh.staleness === null && JSON.stringify(fresh.stalenessNotCounted) === want, `#350: dna check returns stalenessNotCounted for a pattern outside the project, with no staleness (${JSON.stringify(fresh.stalenessNotCounted)})`)
  expect(freshDoctor.status === 'warn' && freshDoctor.detail.includes(LINE) && JSON.stringify(freshDoctor.stalenessNotCounted) === want && !!freshDoctor.fix, `#350: the doctor identity line names it and is warn, not ok (${freshDoctor.status}: ${freshDoctor.detail})`)
  commitEdit(tmp, { 'app/index.css': ':root { --ink: #222222; }\n' }, 'token edit')
  expect((await quietly(() => runLint({ root: tmp, audit: true }))).staleness?.commitsSinceExtraction === 1, '#350: a tokenSources pattern outside the project does not silence the count')
  const cli = spawnSync(process.execPath, [DNA_BIN, 'check', '--audit'], { cwd: tmp, encoding: 'utf8' })
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: tmp }))
  const payload = parse(await fullCall(server.tools.dna_check)({ cwd: tmp }))
  const stale = (await runDoctor({ root: tmp })).checks.find((c) => c.id === 'identity')
  expect(cli.stdout.includes(`⚠ ${LINE}`), `#350: dna check prints the not-counted line (${cli.stdout.split('\n').find((l) => l.includes('not counted')) ?? 'absent'})`)
  expect(JSON.stringify(payload.stalenessNotCounted) === want && stale.status === 'warn' && stale.detail.includes(LINE) && JSON.stringify(stale.stalenessNotCounted) === want, '#350: dna_check carries stalenessNotCounted, and the stale doctor line names the pattern too')
  // the other reasons: an absolute pattern, an empty one, one that is not a string
  const { stalenessNotCounted } = await import('../core/index.mjs')
  const reasons = stalenessNotCounted(tmp, { tokenSources: ['/abs/*.css', '', 5, 'app/*.css'] }).map((x) => x.reason)
  expect(JSON.stringify(reasons) === JSON.stringify(['not a pattern dna reads: an absolute path', 'empty', 'not a string']), `#350: an absolute, an empty and a non-string pattern are named with their reasons (${JSON.stringify(reasons)})`)
}
{
  // GIT_LITERAL_PATHSPECS (and its siblings) in the user's environment do not turn the
  // `:(glob)` token-source pathspecs into literal names
  const tmp = await readFromRepo('literal-env')
  commitEdit(tmp, { 'app/index.css': ':root { --ink: #222222; }\n' }, 'token edit')
  const saved = process.env.GIT_LITERAL_PATHSPECS
  process.env.GIT_LITERAL_PATHSPECS = '1'
  let n
  try { n = (await quietly(() => runLint({ root: tmp, audit: true }))).staleness?.commitsSinceExtraction } finally { if (saved === undefined) delete process.env.GIT_LITERAL_PATHSPECS; else process.env.GIT_LITERAL_PATHSPECS = saved }
  const cli = spawnSync(process.execPath, [DNA_BIN, 'doctor'], { cwd: tmp, encoding: 'utf8', env: { ...process.env, GIT_LITERAL_PATHSPECS: '1' } })
  expect(n === 1 && staleCount(cli.stdout) === 1, `#350: with GIT_LITERAL_PATHSPECS=1 set, the token-source commit still counts (check ${n}, doctor ${staleCount(cli.stdout)})`)
}
{
  // a commit changing only the theme config listed in tokenSources
  const tmp = await readFromRepo('theme', { tokenSources: ['app/**/*.css', 'tailwind.config.*'], files: { 'tailwind.config.cjs': 'module.exports = { theme: { extend: { spacing: { a: "8px" } } } }\n' } })
  commitEdit(tmp, { 'tailwind.config.cjs': 'module.exports = { theme: { extend: { spacing: { a: "12px" } } } }\n' }, 'theme edit')
  const c = await allCounts(tmp)
  expect(allSay(c, 1) && /the files the identity is read from \(theme config\) since/.test(c.message), `#350: a commit changing only tailwind.config.* counts, named as the theme config (${brief(c)})`)
}
{
  // a commit changing only ds-lint.config.json
  const tmp = await readFromRepo('config')
  commitEdit(tmp, { 'ds-lint.config.json': JSON.stringify({ includePaths: ['app/shared'], tokenSources: ['app/**/*.css'], rules: {} }) }, 'config edit')
  const c = await allCounts(tmp)
  expect(allSay(c, 1) && /the files the identity is read from \(ds-lint config\) since/.test(c.message), `#350: a commit changing only ds-lint.config.json counts, named as the ds-lint config (${brief(c)})`)
}
{
  // a commit changing only a DTCG token file in tokenSources
  const dtcg = (hex) => JSON.stringify({ color: { ink: { $type: 'color', $value: hex } } })
  const tmp = await readFromRepo('dtcg', { tokenSources: ['app/**/*.css', 'tokens/*.json'], files: { 'tokens/colors.json': dtcg('#111111') } })
  commitEdit(tmp, { 'tokens/colors.json': dtcg('#222222') }, 'dtcg edit')
  // a file next to it that the pattern does not match counts nothing
  commitEdit(tmp, { 'tokens/notes.txt': 'not a token source\n' }, 'unrelated')
  const c = await allCounts(tmp)
  expect(allSay(c, 1) && /\(token sources\) since/.test(c.message), `#350: a commit changing only a DTCG file in tokenSources counts, and an unmatched file beside it does not (${brief(c)})`)
}
{
  // #404 — a file-name pattern holding anything but plain characters and `*` (`[`, `?`) is given
  // to git as `*` (`tokenSourcePathspec`): git lists MORE files than the pattern means, and
  // `globMatches` decides which of them count. So a commit to a file the pattern matches is
  // counted, and one to a file only the widened `*` matches is not.
  // KILLS (each applied once):
  //   PW1  `tokenSourcePathspec` returns null for such a pattern (core/model.mjs) — its commits
  //        are never listed, so none counts
  //   PW2  the count takes every file git lists for a token pattern, without `globMatches`
  //        (core/lint.mjs, `tokenPatterns.some((p) => globMatches(p, f))` → `true`)
  //   PW3  the widened pathspec loses its `**/` — a file in a subdirectory is not listed
  // #428 — the patterns are read as globs: `[ab]` is a class, `p/x?.css` is `x` plus exactly one
  // character (`xy.css`, never `x.css`, which the old reading — `?` an optional `x` — took),
  // `l/?.css` is one character (`z.css`) and `n/[!ab]*.css` any name not starting with `a`, `b`
  // (`c1.css`, never `a1.css`, which the old reading — a class of `a`, `b`, `!` —
  // took). The widened `*` lists all of them; `globMatches` decides.
  const tmp = await readFromRepo('widen', {
    tokenSources: ['app/**/*.css', 'vars/[ab]*.css', 'deep/**/[ab]*.css', 'q/*?.css', 'p/x?.css', 'l/?.css', 'n/[!ab]*.css', 'k/[^ab]*.css'],
    files: Object.fromEntries(['vars/a1.css', 'vars/b1.css', 'vars/c1.css', 'vars/notes.txt', 'deep/x/y/a1.css', 'deep/x/y/c1.css', 'q/v1.css', 'q/v1.scss', 'q/notes.txt', 'p/xy.css', 'p/x.css', 'p/xyz.css', 'l/z.css', 'l/zz.css', 'n/c1.css', 'n/a1.css', 'k/c1.css', 'k/b1.css'].map((f) => [f, `/* ${f} */\n`])),
  })
  const touch = (f, msg) => commitEdit(tmp, { [f]: `/* ${f}: ${msg} */\n` }, msg)
  const n = async () => (await quietly(() => runLint({ root: tmp, audit: true }))).staleness?.commitsSinceExtraction ?? 0
  // files the widened `*` lists but no pattern matches: nothing counts
  for (const f of ['vars/c1.css', 'vars/notes.txt', 'deep/x/y/c1.css', 'q/v1.scss', 'q/notes.txt', 'p/x.css', 'p/xyz.css', 'l/zz.css', 'n/a1.css', 'k/b1.css']) touch(f, `edit ${f}`)
  expect(await n() === 0, `#404: commits to files only the widened * lists (vars/c1.css, vars/notes.txt, deep/x/y/c1.css, q/v1.scss, q/notes.txt, p/x.css, p/xyz.css, l/zz.css, n/a1.css, k/b1.css) are not counted (${await n()})`)
  // files the patterns match: each commit counts
  let want = 0
  for (const [f, what] of [['vars/a1.css', '[ab]: a'], ['vars/b1.css', '[ab]: b'], ['deep/x/y/a1.css', '** then [ab]'], ['q/v1.css', '*?'], ['p/xy.css', 'x? is x and one character'], ['l/z.css', 'a leading ?'], ['n/c1.css', '[!ab]'], ['k/c1.css', '[^ab]']]) {
    touch(f, `edit ${f}`)
    want++
    expect(await n() === want, `#404: a commit to ${f} (${what}) is counted (${want} expected, got ${await n()})`)
  }
  const c = await allCounts(tmp)
  expect(allSay(c, 8), `#404: check, dna_check, doctor, doctor CLI, --json and dna_doctor all count the same 8 (${brief(c)})`)
}
{
  // token sources inside includePaths: the count and the sentence are what they always were
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-stale-350-inside-'))
  initGitRepo(tmp)
  baselineCss(tmp)
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/**/*.css'] }))
  await quietly(() => runStart({ yes: true, root: tmp }))
  git('git add -A && git commit -q -m identity', tmp)
  commitEdit(tmp, { 'styles/app.css': fs.readFileSync(path.join(tmp, 'styles/app.css'), 'utf8').replace('#14141a', '#15151b') }, 'token edit inside')
  const c = await allCounts(tmp)
  expect(allSay(c, 1) && /; 1 commit\(s\) have touched checked source since — findings may be stale/.test(c.message) && !/read from/.test(c.message + c.doctorDetail), `#350: a token source inside includePaths counts as checked source, with the unchanged sentence (${brief(c)})`)
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
