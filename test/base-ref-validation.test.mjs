#!/usr/bin/env node
/**
 * Issue #109 — follow-up to #105, one layer up: a failure in SCOPE RESOLUTION itself
 * (which files are even considered) was previously silently converted into "zero files,
 * nothing to check," not caught by #105's per-file coverage accounting because these
 * failures happen before `scope()`/`walk()` ever produce a file list.
 *
 * Bug 1 (CRITICAL): `core/lint.mjs`'s `git()` wrapper does `try { execSync(...) } catch
 * { return '' }` — when `--base=<ref>` doesn't resolve (most realistically a shallow
 * clone, e.g. `actions/checkout@v4`'s default `fetch-depth: 1`, where the PR's base SHA
 * isn't in local history), `git diff` throws, the wrapper swallows it to `''`, and an
 * empty diff was indistinguishable from a genuinely-empty one — `dna check --base=<bad>`
 * used to report "nothing to check," exit 0. Fixed via `baseRefResolves()`: `git
 * rev-parse --verify <ref>^{commit}` checked BEFORE any diff is attempted; an
 * unresolvable ref now exits non-zero with an explicit message and never falls through
 * to a no-op result.
 *
 * Bug 2 (minor): a typo'd `includePaths` entry (e.g. "srcc" instead of "src") used to
 * read as an empty project, not a config error — same output as genuinely nothing to
 * check. Fixed via up-front existence validation, reported as a named `pathWarnings`
 * entry.
 *
 * Fixtures, per the issue (in order of severity):
 *   1. A REAL shallow git clone where the base ref exists on the remote/full history but
 *      not in local history — the actual CI-breaking scenario, constructed with a real
 *      bare repo + `git clone --depth 1`, not simulated. Exercised against the real
 *      binary (`bin/dna.mjs`), not just `runLint` directly.
 *   2. An outright unresolvable/bad SHA — same treatment, simpler construction.
 *   3. A valid `--base` with genuinely zero changed files — must stay a real no-op, exit
 *      0, and be visibly distinct (both stdout and the JSON `status`) from the
 *      unresolvable-ref case.
 *   4. A nonexistent `includePaths` entry — named warning, not silent.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runLint, runStart } from '../core/index.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

function git(cmd, cwd) { return execSync(cmd, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }) }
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

function runBin(args, cwd) {
  try {
    const out = execFileSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' })
    return { code: 0, stdout: out, stderr: '' }
  } catch (e) {
    return { code: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }
  }
}

console.log('\nbase-ref-validation fixture (issue #109) — unresolvable --base and nonexistent includePaths never render as a no-op')

// ── 1. REAL shallow clone: base ref exists on the remote but not in local history ──
// This is the actual CI-breaking scenario (actions/checkout@v4's default fetch-depth: 1),
// more representative than a bad SHA — constructed as a real bare repo + a real
// `git clone --depth 1`, not faked.
{
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-bare-'))
  execSync(`git init -q --bare "${bare}"`)

  const full = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-full-'))
  initGitRepo(full)
  baselineCss(full)
  git('git add -A && git commit -q -m "main: baseline"', full)
  await runStart({ yes: true, root: full })
  git('git add -A && git commit -q -m "main: add identity"', full)
  const baseSha = git('git rev-parse HEAD', full).trim()
  git('git branch -M main', full)
  git(`git remote add origin "${bare}"`, full)
  git('git push -q origin main', full)

  // feature branch: one more commit, on top of the base commit above — a real violation
  // present so a false "nothing to check" would be a false negative, not just noise.
  git('git checkout -q -b feature', full)
  fs.appendFileSync(path.join(full, 'styles/app.css'), '\n.bad { color: #ff00aa; }\n')
  git('git add -A && git commit -q -m "feature: add violation"', full)
  git('git push -q origin feature', full)

  // the real repro: shallow-clone ONLY the feature branch tip — the base commit is on
  // the remote (and reachable via `full`) but genuinely absent from this clone's local
  // history, exactly like a fresh actions/checkout@v4 default checkout of a PR branch.
  const shallow = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-shallow-'))
  // `file://` (not a bare local path) is required — git treats a plain local path clone
  // as a hardlink-friendly copy and silently ignores `--depth`, which would make this
  // fixture accidentally pass with FULL history instead of reproducing the real
  // shallow-clone gap.
  execSync(`git clone -q --depth 1 --branch feature "file://${bare}" "${shallow}"`)
  execSync('git config maintenance.auto false && git config gc.auto 0', { cwd: shallow })
  git('git config user.email test@example.com', shallow)
  git('git config user.name "Test"', shallow)

  // sanity: the base SHA is genuinely not resolvable in the shallow clone's local history.
  let baseResolvesInShallow = true
  try { git(`git cat-file -e ${baseSha}`, shallow) } catch { baseResolvesInShallow = false }
  expect(!baseResolvesInShallow, 'sanity: base SHA is genuinely unresolvable in the real shallow clone (proves this is not a fake repro)')

  const r = runBin([`check`, `--base=${baseSha}`], shallow)
  expect(r.code !== 0, `real shallow clone: dna check --base=<unresolvable-but-real-sha> exits non-zero (got ${r.code})`)
  expect(/cannot resolve base ref/.test(r.stderr), `real shallow clone: stderr states the ref could not be resolved (got "${r.stderr}")`)
  expect(/fetch-depth: 0/.test(r.stderr), 'real shallow clone: stderr names the actionable fix (fetch-depth: 0)')
  // scoped to the lint step's own headline specifically — `dna check` also runs the
  // unrelated `cn` step, which legitimately prints its own "nothing to check" for a
  // reason unrelated to this bug (no cn.module configured); that must not be confused
  // with the ds-lint no-op headline this fix targets.
  expect(!/ds-lint — nothing to check/.test(r.stdout), 'real shallow clone: the lint step never renders as "nothing to check" — no silent no-op')
}

// ── 2. Outright unresolvable ref (bad SHA) — simpler construction, same treatment ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-badref-'))
  initGitRepo(tmp)
  baselineCss(tmp)
  git('git add -A && git commit -q -m init', tmp)
  await runStart({ yes: true, root: tmp })
  git('git add -A && git commit -q -m "add identity"', tmp)
  // a genuine design-law violation, so a silent no-op would be a real false negative
  fs.appendFileSync(path.join(tmp, 'styles/app.css'), '\n.bad { color: #ff00aa; }\n')

  const result = await runLint({ root: tmp, base: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' })
  expect(result.code !== 0, `bad SHA: runLint returns non-zero code (got ${result.code})`)
  expect(result.status === 'error', `bad SHA: status is the distinct 'error' state, not 'no-op' (got '${result.status}')`)
  expect(/cannot resolve base ref/.test(result.error ?? ''), 'bad SHA: result.error names the unresolvable-ref failure')

  const r = runBin(['check', '--base=deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'], tmp)
  expect(r.code !== 0, `bad SHA via real binary: dna check exits non-zero (got ${r.code})`)
  expect(/cannot resolve base ref 'deadbeef/.test(r.stderr), 'bad SHA via real binary: stderr names the specific ref')
}

// ── 3. Valid --base, genuinely zero changed files → real no-op, exit 0, visibly
// distinct from the unresolvable case in both stdout and status ──────────────────────
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-realnoop-'))
  initGitRepo(tmp)
  baselineCss(tmp)
  git('git add -A && git commit -q -m init', tmp)
  await runStart({ yes: true, root: tmp })
  git('git add -A && git commit -q -m "add identity"', tmp)

  const result = await runLint({ root: tmp, base: 'HEAD' })
  expect(result.code === 0, `valid base, no changes: exit 0 (got ${result.code})`)
  expect(result.status === 'no-op', `valid base, no changes: status is the real no-op state, not 'error' (got '${result.status}')`)
  expect(result.error === undefined, 'valid base, no changes: no error field on a genuine no-op')

  const r = runBin(['check', '--base=HEAD'], tmp)
  expect(r.code === 0, `valid base, no changes, via real binary: exit 0 (got ${r.code})`)
  expect(/nothing to check/.test(r.stdout), 'valid base, no changes, via real binary: stdout genuinely reports nothing to check')
  expect(!/cannot resolve base ref/.test(r.stdout + r.stderr), 'valid base, no changes: never prints the unresolvable-ref message')
}

// ── 4. Nonexistent includePaths entry → named warning, not a silent empty project ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-badpath-'))
  initGitRepo(tmp)
  baselineCss(tmp)
  git('git add -A && git commit -q -m init', tmp)
  // real-world shape of this bug: a working config (auto-discovered by `dna start`,
  // includePaths: ['styles']) later typo'd by hand, NOT a config that was broken from
  // the start — that's what makes the silent "empty project" misread convincing.
  await runStart({ yes: true, root: tmp })
  git('git add -A && git commit -q -m "add identity"', tmp)
  const cfgPath = path.join(tmp, 'ds-lint.config.json')
  const cfgJson = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
  cfgJson.includePaths = ['srcc']
  cfgJson.excludePaths = ['nope']
  fs.writeFileSync(cfgPath, JSON.stringify(cfgJson, null, 2))

  const result = await runLint({ root: tmp, audit: true })
  expect(Array.isArray(result.pathWarnings), 'typo\'d includePaths: result carries a pathWarnings array')
  expect(result.pathWarnings.includes("include path 'srcc' does not exist"), `typo'd includePaths: names the specific missing path (got ${JSON.stringify(result.pathWarnings)})`)
  expect(result.pathWarnings.includes("exclude path 'nope' does not exist"), `typo'd excludePaths: names the specific missing path (got ${JSON.stringify(result.pathWarnings)})`)

  const r = runBin(['check', '--audit'], tmp)
  expect(/include path 'srcc' does not exist/.test(r.stdout), 'typo\'d includePaths via real binary: stdout warns by name')
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
