#!/usr/bin/env node
/**
 * Issue #592 — the #569 fetch retry of the corpus replay (`fetchingGit` in test/corpus/run.mjs):
 * a git call that fetches blobs is tried again after a failure, and fails, named, once the waits
 * are used up. A fake `git` (a POSIX shell wrapper around the real one) fails the fetching
 * `diff --numstat` call on purpose; `ctx.fetchRetryMs = [0]` makes the wait zero. The fixture repo
 * is local, cloned through `unsafeLocalGit`: nothing here touches the network.
 *
 *   1. the fake fails once: the retry runs the same call again and the replay goes on (status ok)
 *   2. the fake always fails: one retry, then the replay stops, named, as before the retry existed
 *   3. (#606) the same two cases in the `--replay-select style` loop, whose first fetching call is
 *      the numstat of a commit that touches no style file by name
 *
 * win32: not run (the fake git is a POSIX shell script, as in the other fake-git tests).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { makeContext, runReplayEntry } from './corpus/run.mjs'

if (process.platform === 'win32') {
  console.log('  • NOT EXERCISED: corpus-fetch-retry (win32: the fake git is a POSIX #!/bin/sh script)')
  console.log('\n✓ corpus-fetch-retry: all checks passed (skipped on win32)\n')
  process.exit(0)
}

let failures = 0
const expect = (ok, msg) => { if (ok) console.log(`  ok   ${msg}`); else { failures++; console.log(`  FAIL ${msg}`) } }
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-corpus-fetch-retry-')))
const tool = (name) => { for (const d of String(process.env.PATH).split(path.delimiter)) { const p = path.join(d, name); try { fs.accessSync(p, fs.constants.X_OK); return p } catch { /* next */ } } return name }
const GIT = tool('git')
const gitEnv = { PATH: process.env.PATH, HOME: TMP, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }
const git = (args, cwd) => spawnSync(GIT, args, { cwd, encoding: 'utf8', env: gitEnv })
const commit = (repo, msg) => { git(['add', '-A'], repo); git(['commit', '-qm', msg], repo); return git(['rev-parse', 'HEAD'], repo).stdout.trim() }

/** A fake git: the real one, except that a `--numstat` call fails (exit 1) for its first `failures`
 *  calls (Infinity: always). Every numstat call is counted in `counter`. */
function fakeGit(name, failCount) {
  const counter = path.join(TMP, `${name}.count`)
  const script = path.join(TMP, `${name}-git`)
  fs.writeFileSync(script, `#!/bin/sh
for a in "$@"; do
  if [ "$a" = "--numstat" ]; then
    echo x >> '${counter}'
    n=$(wc -l < '${counter}')
    if [ "$n" -le ${failCount === Infinity ? 1000000 : failCount} ]; then echo "fatal: fake fetch failure" >&2; exit 1; fi
  fi
done
exec '${GIT}' "$@"
`, { mode: 0o755 })
  return { script, calls: () => (fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').split('\n').filter(Boolean).length : 0) }
}

try {
  const src = path.join(TMP, 'src')
  git(['init', '-q', '-b', 'main', src], TMP)
  for (const [k, v] of [['maintenance.auto', 'false'], ['gc.auto', '0'], ['commit.gpgsign', 'false']]) git(['config', k, v], src)
  fs.mkdirSync(path.join(src, 'src'), { recursive: true })
  fs.writeFileSync(path.join(src, 'src/tokens.css'), ':root { --brand: #123456; }\n') // generic-ok: fixture
  const t0 = commit(src, 't0')
  fs.writeFileSync(path.join(src, 'src/a.css'), '.a { color: var(--brand); }\n') // generic-ok: fixture
  const tip = commit(src, 'one commit')
  // #606: a commit that touches no style file by name, only a style line in markup — the style
  // loop must diff it (numstat first, then -G), so its first fetching call is in that loop
  fs.writeFileSync(path.join(src, 'src/b.tsx'), 'export const B = () => <div className="p-4" />\n') // generic-ok: fixture
  const tipStyle = commit(src, 'markup style line')

  const run = (slug, fake, extra = {}) => {
    const cache = path.join(TMP, `cache-${slug}`)
    const ctx = makeContext(cache, { label: 'x', snapshots: null, timeoutMs: 120000, installTimeoutMs: 60000, replayCommits: 1, unsafeLocalGit: true, fetchRetryMs: [0], ...extra })
    ctx.tools = { ...ctx.tools, git: fake.script }
    return runReplayEntry({ slug, url: src, sha: extra.sha ?? tip, subdir: '.', category: 'fixture', stack: null, t0: extra.t0 ?? t0 }, ctx)
  }

  console.log('1. a fetching git call that fails once is tried again')
  {
    const fake = fakeGit('once', 1)
    const r = await run('once', fake)
    expect(fake.calls() >= 2, `the fake saw the failed call and its retry (${fake.calls()} numstat calls)`)
    expect(r.status === 'ok' && r.replay.commits.length === 1, `the replay went on after the retry (status ${r.status}: ${r.reason ?? ''})`)
  }

  console.log('2. a fetching git call that always fails stops the repo, named')
  {
    const fake = fakeGit('always', Infinity)
    const r = await run('always', fake)
    expect(fake.calls() === 2, `one try and one retry (the wait list is [0]), then it gives up (${fake.calls()} calls)`)
    expect(r.status === 'clone-failed' && /fetching the blobs of .* failed/.test(r.reason) && /fake fetch failure/.test(r.reason), `named failure (${r.status}: ${r.reason})`)
  }

  console.log('3. the style-selection loop (--replay-select style) retries its fetching calls too')
  {
    // t0 = the "one commit" tip, so the one candidate commit is the markup-only one
    const fake = fakeGit('style-once', 1)
    const r = await run('style-once', fake, { replaySelect: 'style', sha: tipStyle, t0: tip })
    expect(r.replay?.styleTested === 1, `the style loop tested the markup commit (styleTested ${r.replay?.styleTested})`)
    expect(fake.calls() >= 3, `the loop's failed numstat, its retry, then step 1b's numstat (${fake.calls()} numstat calls)`)
    expect(r.status === 'ok' && r.replay.commits.length === 1, `the style loop went on after the retry and picked the commit (status ${r.status}: ${r.reason ?? ''})`)
  }
  {
    const fake = fakeGit('style-always', Infinity)
    const r = await run('style-always', fake, { replaySelect: 'style', sha: tipStyle, t0: tip })
    expect(fake.calls() === 2, `one try and one retry in the style loop, then it gives up (${fake.calls()} calls)`)
    expect(r.status === 'clone-failed' && /git diff -G of .* failed/.test(r.reason) && /fake fetch failure/.test(r.reason), `named failure from the style loop (${r.status}: ${r.reason})`)
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true })
}

console.log(failures ? `\n✗ corpus-fetch-retry: ${failures} failure(s)\n` : '\n✓ corpus-fetch-retry: all checks passed\n')
process.exit(failures ? 1 : 0)
