#!/usr/bin/env node
/**
 * Regression fixture — issue #169: the render teardown backstop killed `dna` itself.
 *
 * The backstop used to pipe `lsof -ti tcp:<port>` straight into `kill -9`. That lists every
 * process with ANY socket on the port — including this process, which still holds a
 * keep-alive client connection from `waitForServer()` — so a short run SIGKILLed itself
 * (exit 137) before printing its summary.
 *
 * The pid selection is now the pure `selectKillPids`, tested here against raw lsof output.
 * Its contract is ALL-OR-NOTHING: it feeds SIGKILL, so output that is not exactly
 * `lsof -t`-shaped (one bare integer per line) aborts the whole selection instead of being
 * filtered — BusyBox lsof ignores every flag, exits 0, and lists every process's files.
 *
 * What this cannot cover is the real lsof/vite/Chrome teardown (that the port is free and
 * no esbuild child survives) — that needs a live run in a scratch project.
 *
 * Issue #178 extends the same fixture with the half #169 did not cover: well-formed is not
 * the same as OURS. `selectOwnedPids` decides ownership from process-group facts (`ps
 * -o pid=,pgid=`), the dev server's bind/poll/navigation host is pinned to one literal
 * address, and `settleReadiness` keeps the one race pinning does not close.
 */
import fs from 'node:fs'
import {
  selectKillPids, backstopSkippedLine, MAX_PLAUSIBLE_LISTENERS,
  // #178 — ownership (process group) and inspection pinning (one literal host).
  selectOwnedPids, foreignListenerLine, ownershipSkippedLine,
  DEFAULT_RENDER_HOST, renderHost, hostForUrl, redirectTarget,
  settleReadiness, READY_SETTLE_MS,
  // #180 — `host` must be a literal, non-wildcard IP; rejected by name before anything runs.
  isValidRenderHostLiteral, invalidRenderHostValue,
  // #494 — the step's findings, built from its result objects
  renderFindings,
} from '../render/rendered.mjs'

let failures = 0
function assert(cond, msg) {
  if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`)
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const ME = { selfPid: 777, parentPid: 1234 }
const ok = (pids) => ({ pids, skipped: null })
const refused = (skipped) => ({ pids: [], skipped })

console.log('\nselectKillPids — never this process, never its parent (clean `lsof -t` input)')
{
  const got = selectKillPids('4001\n777\n4002\n', ME)
  assert(same(got, ok([4001, 4002])), `own pid dropped from the kill list (got ${JSON.stringify(got)})`)
}
{
  const got = selectKillPids('1234\n4001\n', ME)
  assert(same(got, ok([4001])), `parent pid dropped from the kill list (got ${JSON.stringify(got)})`)
}
{
  const got = selectKillPids('777\n1234\n', ME)
  assert(same(got, ok([])), `only self + parent on the port → nothing to kill, and NOT a skip (got ${JSON.stringify(got)})`)
}
{
  // defaults: the real process.pid / process.ppid are what is protected.
  const got = selectKillPids(`${process.pid}\n${process.ppid}\n4001\n`)
  assert(same(got, ok([4001])), `defaults protect the real process.pid and process.ppid (got ${JSON.stringify(got)})`)
}
{
  const got = selectKillPids('0\n1\n4002\n', ME)
  assert(same(got, ok([4002])), `pids 0 and 1 are never selected (got ${JSON.stringify(got)})`)
}
{
  const got = selectKillPids('  4002  \r\n4002\n\n4003\n', ME)
  assert(same(got, ok([4002, 4003])), `surrounding whitespace, CRLF, blank lines and duplicates are tolerated (got ${JSON.stringify(got)})`)
}
for (const empty of ['', '\n', null, undefined]) {
  const got = selectKillPids(empty, ME)
  assert(same(got, ok([])), `empty lsof output ${JSON.stringify(empty)} → empty list, not a skip`)
}

console.log('\nselectKillPids — all-or-nothing: one malformed line aborts the whole selection')
{
  const got = selectKillPids('4001\n4001abc\n4002\n', ME)
  assert(same(got, refused('unrecognised-output')), `a junk token does not get filtered around — nothing is selected (got ${JSON.stringify(got)})`)
}
{
  // a negative number addresses a process GROUP in kill(2); it is not `lsof -t` output.
  const got = selectKillPids('4001\n-123\n', ME)
  assert(same(got, refused('unrecognised-output')), `a "-123" line → unrecognised output, abort (got ${JSON.stringify(got)})`)
}
for (const bad of ['12.5\n', '4001 4002\n', '4001\t4002\n', '99999999999999999999999\n', 'COMMAND PID USER\n']) {
  const got = selectKillPids('4001\n' + bad, ME)
  assert(same(got, refused('unrecognised-output')), `${JSON.stringify(bad)} alongside a valid pid → abort (got ${JSON.stringify(got)})`)
}
{
  // BusyBox `procps/lsof.c`: argv is unused, exit 0, "%d\t%s\t%s\t%s\n" (pid, exe, fd, target)
  // for every open file of every process. Filtering digit tokens out of this used to yield
  // unrelated pids AND fd numbers ([42, 3, 77, 19, 2] from input like the below).
  const busybox = [
    '1\t/sbin/init\t0\t/dev/null',
    '1\t/sbin/init\t1\t/dev/null',
    '42\t/usr/bin/postgres\t3\tsocket:[18211]',
    '42\t/usr/bin/postgres\t7\t/var/lib/postgresql/data/base/1/1259',
    '77\t/usr/local/bin/node\t19\tsocket:[20455]',
    '777\t/usr/local/bin/node\t2\t/dev/pts/0',
    '',
  ].join('\n')
  const got = selectKillPids(busybox, ME)
  assert(same(got, refused('unrecognised-output')), `BusyBox-format listing (incl. a line for selfPid) → nothing selected (got ${JSON.stringify(got)})`)
}

console.log('\nselectKillPids — plausibility cap')
{
  const atCap = Array.from({ length: MAX_PLAUSIBLE_LISTENERS }, (_, i) => 5000 + i)
  const got = selectKillPids(atCap.join('\n') + '\n', ME)
  assert(same(got, ok(atCap)), `${MAX_PLAUSIBLE_LISTENERS} pids (the cap) are still accepted (got ${JSON.stringify(got)})`)
}
{
  const over = Array.from({ length: MAX_PLAUSIBLE_LISTENERS + 1 }, (_, i) => 5000 + i)
  const got = selectKillPids(over.join('\n') + '\n', ME)
  assert(same(got, refused('implausible-count')), `${MAX_PLAUSIBLE_LISTENERS + 1} well-formed pids → implausible, nothing selected (got ${JSON.stringify(got)})`)
}
{
  // the cap judges lsof's output: protected pids do not buy extra room.
  const over = [777, 1234, ...Array.from({ length: MAX_PLAUSIBLE_LISTENERS - 1 }, (_, i) => 5000 + i)]
  const got = selectKillPids(over.join('\n'), ME)
  assert(same(got, refused('implausible-count')), `cap counts distinct pids before self/parent are removed (got ${JSON.stringify(got)})`)
}
{
  const dupes = Array.from({ length: 40 }, () => '4001').join('\n')
  const got = selectKillPids(dupes, ME)
  assert(same(got, ok([4001])), `the same pid repeated many times is one listener, not implausible (got ${JSON.stringify(got)})`)
}

console.log('\nthe skip line — said once (a notice, never a finding: #494 builds findings from route results only)')
for (const reason of ['unrecognised-output', 'implausible-count']) {
  const line = backstopSkippedLine(5174, reason)
  assert(!line.includes('\n') && line.includes('tcp:5174') && /skipped/.test(line), `${reason}: one line naming the port (got ${JSON.stringify(line)})`)
}

console.log('\nrunRendered teardown — listeners only, and only through selectKillPids')
{
  const src = fs.readFileSync(new URL('../render/rendered.mjs', import.meta.url), 'utf8')
  assert(!/xargs\s+kill/.test(src), 'lsof output is never piped straight into kill')
  const lsofCalls = src.match(/execFileSync\('lsof'[^)]*\)/g) || []
  assert(lsofCalls.length === 1 && lsofCalls[0].includes('-sTCP:LISTEN'), `the one lsof call is restricted to LISTEN sockets (got ${JSON.stringify(lsofCalls)})`)
  assert(/const \{ pids, skipped \} = selectKillPids\(out\)/.test(src), 'the kill loop takes its pids from selectKillPids')
  assert(/if \(skipped\) log\(backstopSkippedLine\(port, skipped\)\)/.test(src), 'a refused selection is reported, not silent')
  const kills = src.match(/process\.kill\(pid,/g) || []
  assert(kills.length === 1, `exactly one pid-kill site, fed by the selector (got ${kills.length})`)
}

// ── #178: well-formed is not the same as OURS ────────────────────────────────────────
// `selectKillPids` made the list well-formed; it never made it ours. A foreign process on
// a NON-loopback local address (a VPN/bridge interface, a container-published port) is
// invisible to #172's loopback probe, so vite starts, the run passes — and the backstop
// used to SIGKILL the stranger purely because it shared a port NUMBER. Ownership is now a
// process-group fact: the dev server is spawned `detached`, so it leads its own group and
// every descendant (vite's esbuild children) inherits pgid == the child's pid.
const OURS = 9000
const owned = (pids, foreign = [], exited = []) => ({ pids, foreign, exited, skipped: null })
const refusedOwn = (skipped) => ({ pids: [], foreign: [], exited: [], skipped })

console.log('\nselectOwnedPids — only our own detached child\'s process group is killable')
{
  const got = selectOwnedPids([9000, 9001], `9000 9000\n9001 9000\n`, OURS)
  assert(same(got, owned([9000, 9001])), `the child itself and its esbuild descendant are both ours (got ${JSON.stringify(got)})`)
}
{
  const got = selectOwnedPids([9001, 4242], `9001 9000\n4242 4242\n`, OURS)
  assert(same(got, owned([9001], [4242])), `a listener in a different process group is left alone, not killed (got ${JSON.stringify(got)})`)
}
{
  const got = selectOwnedPids([4242], `4242 4242\n`, OURS)
  assert(same(got, owned([], [4242])), `the issue's repro: the ONLY listener is foreign → nothing killed, it is named (got ${JSON.stringify(got)})`)
}
{
  const got = selectOwnedPids([], '', OURS)
  assert(same(got, owned([])), `no candidates → nothing to decide, and NOT a skip (got ${JSON.stringify(got)})`)
}
{
  // a pid that shares our child's pid as its PID but not its group is not ours either.
  const got = selectOwnedPids([4242], `4242 4243\n`, OURS)
  assert(same(got, owned([], [4242])), `pgid, not pid proximity, decides (got ${JSON.stringify(got)})`)
}

console.log('\nselectOwnedPids — all-or-nothing facts: unknown NEVER resolves to kill')
{
  const got = selectOwnedPids([9001], null, OURS)
  assert(same(got, refusedOwn('ps-unavailable')), `ps could not be run at all → kill nothing (got ${JSON.stringify(got)})`)
}
for (const bad of [
  'PID PGID',                 // a header row (BSD ps without the `=` suffixes)
  '9001',                     // one column — not `pid=,pgid=`
  '9001 9000 extra',          // three columns
  '9001\t/usr/bin/node\t3\tsocket:[1]', // a BusyBox-style listing that ignored -o
  '-9001 9000',               // a negative number addresses a GROUP in kill(2)
  '9001 9000\n9002 9000',     // a pid we never asked about
  '9001 9000\n9001 9005',     // the same pid with two different groups
]) {
  const got = selectOwnedPids([9001], bad, OURS)
  assert(same(got, refusedOwn('unrecognised-ps-output')), `${JSON.stringify(bad)} → unrecognised, nothing selected (got ${JSON.stringify(got)})`)
}
for (const badChild of [undefined, null, 0, 1, -9000, 1.5, NaN, '9000']) {
  const got = selectOwnedPids([9001], '9001 9000\n', badChild)
  assert(same(got, refusedOwn('invalid-child-pid')), `child pid ${JSON.stringify(badChild)} is unusable → kill nothing (got ${JSON.stringify(got)})`)
}
{
  // a candidate ps no longer knows about is an ANSWER (it died between lsof and ps — the
  // process-group SIGKILL runs first), not a missing fact: nothing to kill, no abort.
  const got = selectOwnedPids([9001, 4242], `4242 4242\n`, OURS)
  assert(same(got, owned([], [4242], [9001])), `a candidate absent from well-formed ps output is 'exited', never killed (got ${JSON.stringify(got)})`)
}
{
  const got = selectOwnedPids([9001, 9002], '', OURS)
  assert(same(got, owned([], [], [9001, 9002])), `every candidate already gone → empty ps output, nothing killed, not a skip (got ${JSON.stringify(got)})`)
}
{
  const got = selectOwnedPids([9001, 9001], '9001 9000\n9001 9000\n', OURS)
  assert(same(got, owned([9001])), `a duplicated candidate/line pair is one process (got ${JSON.stringify(got)})`)
}

console.log('\nthe #178 notice lines — column 0 (notices, never findings)')
{
  const line = foreignListenerLine(5174, [4242])
  assert(line === '⚠ check:rendered left tcp:5174 listener pid 4242 alone: not started by this run.', `exact single-pid wording (got ${JSON.stringify(line)})`)
  const many = foreignListenerLine(5174, [4242, 4243])
  assert(/listener pids 4242, 4243 alone/.test(many) && !many.includes('\n'), `several pids stay one line (got ${JSON.stringify(many)})`)
  for (const l of [line, many]) {
    assert(!/^\s/.test(l), `starts at column 0 so it can never be read as a route line (got ${JSON.stringify(l)})`)
  }
}
for (const reason of ['ps-unavailable', 'unrecognised-ps-output', 'invalid-child-pid']) {
  const line = ownershipSkippedLine(5174, reason)
  assert(!line.includes('\n') && !/^\s/.test(line) && line.includes('tcp:5174') && /nothing was killed/.test(line), `${reason}: one column-0 line naming the port (got ${JSON.stringify(line)})`)
}

console.log('\nthe backstop wiring — ownership is asked BEFORE anything is killed')
{
  const src = fs.readFileSync(new URL('../render/rendered.mjs', import.meta.url), 'utf8')
  const body = src.slice(src.indexOf('function killPortListeners'), src.indexOf('export async function runRendered'))
  assert(/selectOwnedPids\(pids, psOut, childPid\)/.test(body), 'the kill list is narrowed by selectOwnedPids before any signal is sent')
  assert(body.indexOf('selectOwnedPids') < body.indexOf('process.kill(pid,'), 'ownership is established before the kill loop, not after')
  // the return shape carries the printed notices as data since #173 (`{ killed, notices }`);
  // what this pins is unchanged — a refused ownership decision returns an EMPTY kill list
  // and says so on the way out.
  assert(/if \(owned\.skipped\) \{ log\(ownershipSkippedLine\(port, owned\.skipped\)\); return \{ killed: \[\], notices \} \}/.test(body), 'a refused ownership decision kills nothing and is reported, not silent')
  assert(/if \(owned\.foreign\.length\) log\(foreignListenerLine\(port, owned\.foreign\)\)/.test(body), 'a listener left alone is named')
  assert(/for \(const pid of owned\.pids\)/.test(body), 'the kill loop iterates the OWNED pids, not the raw lsof selection')
  const psCalls = body.match(/execFileSync\('ps'[^)]*\)/g) || []
  assert(psCalls.length === 1 && psCalls[0].includes('pid=,pgid=') && psCalls[0].includes("'-p'"), `exactly one ps call, asking only for pid+pgid of named pids (got ${JSON.stringify(psCalls)})`)
}

// ── #178: inspection is pinned to one literal address, never `localhost` ─────────────
console.log('\nhost pinning — the responder is ours by construction')
{
  assert(DEFAULT_RENDER_HOST === '127.0.0.1', `the default host is the loopback LITERAL, not a name (got ${JSON.stringify(DEFAULT_RENDER_HOST)})`)
  assert(renderHost({}) === '127.0.0.1' && renderHost() === '127.0.0.1', 'no config → the literal default')
  for (const blank of ['', '   ', null, 42, {}]) {
    assert(renderHost({ host: blank }) === '127.0.0.1', `a blank/invalid host ${JSON.stringify(blank)} falls back to the literal, never to localhost`)
  }
  assert(renderHost({ host: ' 10.0.0.5 ' }) === '10.0.0.5', 'a configured host is honoured (trimmed) — a config value that is written affects behaviour')
  assert(hostForUrl('127.0.0.1') === '127.0.0.1', 'an IPv4 literal is used as-is in the URL')
  assert(hostForUrl('::1') === '[::1]', 'an IPv6 literal is bracketed for the URL')
  assert(hostForUrl('[::1]') === '[::1]', 'an already-bracketed IPv6 literal is not double-wrapped')
}
{
  const src = fs.readFileSync(new URL('../render/rendered.mjs', import.meta.url), 'utf8')
  const run = src.slice(src.indexOf('export async function runRendered'))
  assert(/const baseUrl = `http:\/\/\$\{hostForUrl\(host\)\}:\$\{port\}`/.test(run), 'baseUrl is built from the pinned host')
  // comments still discuss the old `localhost` trap on purpose; the CODE must not use it.
  const runCode = run.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  assert(!/http:\/\/localhost/.test(runCode), 'runRendered never builds a localhost URL — one literal for the poll and every page.goto')
  assert(/spawn\(viteBin, \['--host', host,/.test(run), 'vite is spawned bound to that same literal host')
  assert(/detached: true/.test(run), 'the child is detached, so it leads the process group ownership is read from')
}
{
  // pinning must not turn every route into a false "redirected": same literal origin in,
  // same literal origin out. An off-origin bounce is still reported (localhost is a
  // DIFFERENT origin from 127.0.0.1 to the URL parser, which is exactly the point).
  const base = 'http://127.0.0.1:5174'
  assert(redirectTarget('/', base + '/', base) === null, 'a route served from the pinned origin is not a redirect')
  assert(redirectTarget('/app', base + '/app?x=1', base) === null, 'query strings still ignored under a pinned host')
  assert(redirectTarget('/app', 'http://localhost:5174/signin', base) === 'http://localhost:5174/signin', 'an off-origin bounce is still named with its origin')
  assert(redirectTarget('/app', base + '/signin', base) === '/signin', 'a same-origin bounce is still reported as a path')
}

// ── #178: READY_SETTLE_MS is KEPT (pinning does not close the exact-address race) ────
console.log('\nsettleReadiness — the child may still overturn a "ready" that was not ours')
{
  assert(READY_SETTLE_MS > 0, `the settle window is a real, positive duration (got ${READY_SETTLE_MS})`)
  const notReady = await settleReadiness({ exit: { code: 1, signal: null } }, new Promise(() => {}), 50)
  assert(same(notReady, { exit: { code: 1, signal: null } }), `a non-ready outcome passes straight through (got ${JSON.stringify(notReady)})`)

  // THE case the window exists for: a squatter on the exact pinned address answers the
  // first poll instantly while OUR --strictPort child is still on its way to exiting.
  // With the window removed (settleMs 0) this returns a false "ready" — which is what
  // authorizes the destructive backstop against a stranger.
  const exitsSoon = () => new Promise((r) => setTimeout(() => r({ exit: { code: 1, signal: null } }), 40))
  const withWindow = await settleReadiness({ ready: true }, exitsSoon(), 400)
  assert(withWindow?.exit?.code === 1 && !withWindow.ready, `the child's later exit overturns the premature "ready" (got ${JSON.stringify(withWindow)})`)
  const withoutWindow = await settleReadiness({ ready: true }, exitsSoon(), 0)
  assert(withoutWindow?.ready === true, `control: with the window removed the SAME race reports a false ready (got ${JSON.stringify(withoutWindow)}) — this is why READY_SETTLE_MS stays`)

  // a healthy server never exits, so a normal run pays the window once and proceeds.
  const t0 = Date.now()
  const healthy = await settleReadiness({ ready: true }, new Promise(() => {}), 60)
  assert(healthy?.ready === true && Date.now() - t0 >= 55, `a healthy run still resolves ready, after the bounded wait (got ${JSON.stringify(healthy)})`)
}
{
  const src = fs.readFileSync(new URL('../render/rendered.mjs', import.meta.url), 'utf8')
  assert(/outcome = await settleReadiness\(outcome, childExited\)/.test(src), 'runRendered uses the one tested settle implementation, not an inline copy of the race')
}

// ── #180: `host` must be a literal, non-wildcard IP — rejected by name, nothing spawned ──
console.log('\nhost validation — reject hostnames and wildcards, never touch the default')
{
  // accepted: IPv4/IPv6 literals, including bracketed IPv6 and a non-loopback LAN literal
  // (a deliberate choice this check must not restrict).
  for (const ok of ['127.0.0.1', '127.0.0.2', '10.0.0.5', '::1', '[::1]', '2001:db8::1', '[2001:db8::1]']) {
    assert(isValidRenderHostLiteral(ok) === true, `${JSON.stringify(ok)} is a valid literal host`)
  }
  // rejected: hostnames (localhost included), wildcard/unspecified forms in every written
  // shape, and values carrying a scheme/port/path.
  for (const bad of [
    'localhost', 'example.com',
    '0.0.0.0', '::', '[::]', '0:0:0:0:0:0:0:0', '::ffff:0.0.0.0',
    'http://127.0.0.1', '127.0.0.1:5174', '127.0.0.1/x', '',
  ]) {
    assert(isValidRenderHostLiteral(bad) === false, `${JSON.stringify(bad)} is rejected`)
  }
  assert(isValidRenderHostLiteral(null) === false && isValidRenderHostLiteral(42) === false, 'a non-string is rejected, not coerced')

  // invalidRenderHostValue: missing/blank/non-string cfg.host is "not set" — always valid,
  // untouched by #180, and falls through to renderHost's default.
  for (const notSet of [{}, { host: '' }, { host: '   ' }, { host: null }, { host: 42 }, { host: {} }]) {
    assert(invalidRenderHostValue(notSet) === null, `unset host ${JSON.stringify(notSet)} is not flagged invalid — "not set" is not "set wrong"`)
    assert(renderHost(notSet) === DEFAULT_RENDER_HOST, `and still falls back to the literal default`)
  }
  // a value that WAS set and is wrong is named back, exactly (trimmed), for the message.
  assert(invalidRenderHostValue({ host: ' localhost ' }) === 'localhost', 'a set-but-invalid host is returned trimmed, for the error message')
  assert(invalidRenderHostValue({ host: '0.0.0.0' }) === '0.0.0.0', 'a wildcard IPv4 is flagged')
  assert(invalidRenderHostValue({ host: '::' }) === '::', 'a wildcard IPv6 is flagged')
  // a value that WAS set and is a good literal is not flagged.
  assert(invalidRenderHostValue({ host: '127.0.0.2' }) === null, 'a valid non-default literal is not flagged')
  assert(invalidRenderHostValue({ host: '::1' }) === null, 'a valid IPv6 literal is not flagged')

  // ── Issue #218 — IPv6 ZONE IDs ──────────────────────────────────────────────────────
  // `net.isIP('fe80::1%en0')` answers 6, so #180's check accepted a scoped literal. Two
  // problems, one cause: (1) a link-local address only means anything together with the
  // interface its zone id names — there is no place for `%` in a URL authority, so Chrome
  // could never navigate to the page the run had just spawned; (2) it defeated #180's own
  // wildcard rejection, because `isUnspecifiedIPv6` read the zone id as a non-zero final
  // group and passed the UNSPECIFIED address through as a specific one.
  for (const zoned of ['fe80::1%en0', 'fe80::1%1', '[fe80::1%en0]', '::ffff:127.0.0.1%eth0']) {
    assert(isValidRenderHostLiteral(zoned) === false, `#218: a zone-id host ${JSON.stringify(zoned)} is not a valid render host literal`)
    assert(invalidRenderHostValue({ host: zoned }) === zoned, `#218: …and it is named back for the invalid-host message, exactly as written (${JSON.stringify(zoned)})`)
  }
  assert(isValidRenderHostLiteral('::%1') === false && invalidRenderHostValue({ host: '::%1' }) === '::%1',
    '#218: a WILDCARD with a zone id is rejected too — appending one must not smuggle `::` past #180')
  // the forms #180 accepted are still accepted, and the ones it rejected still rejected.
  for (const ok of ['::1', '[::1]', '127.0.0.1', '127.0.0.2']) {
    assert(invalidRenderHostValue({ host: ok }) === null, `#218 control: ${JSON.stringify(ok)} is still accepted`)
  }
  for (const bad of ['localhost', 'example.com', '0.0.0.0', '::', '[::]', '0:0:0:0:0:0:0:0', '::ffff:0.0.0.0', 'http://127.0.0.1', '127.0.0.1:5174', '127.0.0.1/x']) {
    assert(invalidRenderHostValue({ host: bad }) === bad, `#218 control: ${JSON.stringify(bad)} is still rejected, with the same invalid-host reason`)
  }
}
{
  const src = fs.readFileSync(new URL('../render/rendered.mjs', import.meta.url), 'utf8')
  const run = src.slice(src.indexOf('export async function runRendered'))
  // the rejection must happen before the pre-spawn probe, spawn, and Chrome resolution —
  // i.e. textually before findPortListeners / spawn( / puppeteer.launch(.
  const invalidAt = run.indexOf('invalidRenderHostValue(cfg)')
  const probeAt = run.indexOf('findPortListeners(port,')
  const spawnAt = run.indexOf("spawn(viteBin")
  const launchAt = run.indexOf('puppeteer.launch(')
  assert(invalidAt >= 0 && invalidAt < probeAt, 'host validation runs before the pre-spawn probe')
  assert(invalidAt < spawnAt, 'host validation runs before vite is spawned')
  assert(launchAt < 0 || invalidAt < launchAt, 'host validation runs before Chrome is launched')
  assert(/return \{ code: 1, status: 'fail', reason: 'invalid-host', notices \}/.test(run), 'an invalid host returns a proper fail result with the stable reason and notices')
  assert(/console\.error\(`✗ check:rendered — \$\{msg\}/.test(run), 'the printed line is the column-0 "✗ check:rendered — …" shape')
  // #494 — the same text is the step's failure, which `runRendered` turns into its finding
  assert(/report\.failure = `\$\{msg\}; the render check did not run\.`\n\s*return \{ code: 1, status: 'fail', reason: 'invalid-host'/.test(run), 'the printed text is recorded as the step failure right before the invalid-host return')
  assert(/"host" must be a literal IP address/.test(run), 'the message names the exact requirement')
}
{
  // #494 — the step failure becomes a rendered-step-failed finding through the real
  // `renderFindings` (what `runRendered` returns as `findings`), carrying the full message.
  const failure = '"host" must be a literal IP address (e.g. "127.0.0.1" or "::1"), not "localhost"; the render check did not run.'
  const findings = renderFindings([], failure)
  assert(findings.length === 1 && findings[0].rule === 'rendered-step-failed', `renderFindings turns the invalid-host failure into a rendered-step-failed finding (got ${JSON.stringify(findings)})`)
  assert(findings[0].value === failure && findings[0].message === failure, 'the finding value carries the full message')
}

console.log(failures ? `\n${failures} failure(s)` : '\nall rendered-teardown-pids checks passed')
process.exit(failures ? 1 : 0)
