#!/usr/bin/env node
/**
 * MCP fixture (issue #173) — `dna_check`'s `steps` object reports what each optional
 * sub-check ACTUALLY verified, so zero findings from a step can never be read as "it
 * passed". Before this, "render verified 29 elements across 3 routes", "render was a
 * no-op" and "render is not installed" all reached an agent as the same thing: no render
 * findings. That is design-law test 1 (`packages/dna/CLAUDE.md`) — a path that can look
 * like success without having done work — on the surface agents actually read.
 *
 * Two layers, matching how the rest of this package tests destructive/environment-bound
 * logic (`summarizeRoutes`, `decideRenderServer`, `selectOwnedPids`):
 *   1. `renderStep` / `stepFrom` / `stepsNotRun` are pure, so EVERY status and reason —
 *      including the ones that need Chrome, vite or a busy port to occur for real — is
 *      driven from a stubbed result object here, notices included.
 *   2. `summarizeRoutes` is asserted to actually PRODUCE those reasons and the element
 *      count, so layer 1's stubs are not a fiction that has drifted from the real result.
 *   3. The live `dna_check` handler is driven end-to-end for the cases any environment can
 *      reach for real (no render config; a render config the step cannot act on; a real
 *      manifest violation), confirming `steps` is present on each, and on the
 *      `no-identity` short-circuit. These assert the ISSUE's invariant — never a pass, a
 *      truthful reason, and distinguishable from not-configured — never one particular
 *      install layout's outcome: this package is tested both under its own `npm ci` (no
 *      `puppeteer-core`) and under the root pnpm workspace (where it and Chrome exist, so
 *      the same case gets further and fails differently). Pinning either would break the
 *      other.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { checkToolGroup, renderStep, cnStep, stepFrom, stepsNotRun, stepUnavailable } from '../mcp/tools/check-tools.mjs'
import { summarizeRoutes } from '../render/rendered.mjs'
import { runStart } from '../core/index.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = (v) => JSON.stringify(v)

function fakeServer() {
  const tools = {}
  return { tools, tool: (name, _description, _schema, handler) => { tools[name] = handler } }
}
const parse = (res) => JSON.parse(res.content[0].text)
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }

console.log('\nmcp fixture — dna_check `steps` reports what the render/manifest steps actually verified')

// ── 1. a real PASS: status, route counts, element count ───────────────────────────────
{
  const step = renderStep({ code: 0, status: 'pass', routes: { configured: 3, passed: 3, failed: 0, notVerified: 0 }, elements: 29, reason: null, notices: [] })
  expect(step.status === 'pass', `pass → status pass (got ${step.status})`)
  expect(!('reason' in step), 'pass carries no reason')
  expect(step.checked === 29, `pass carries the element count (got ${step.checked})`)
  expect(step.routes?.configured === 3 && step.routes?.passed === 3, `pass carries #155's route counts (got ${J(step.routes)})`)
  expect(!('notices' in step), 'no notices → the key is absent, not an empty array')
}

// ── 2. every no-op reason is distinguishable, and none of them renders as a pass ──────
{
  const NO_OP_REASONS = [
    'no-config', 'no-changes', 'no-puppeteer-core', 'no-chrome', 'no-routes',
    'every-route-redirected', 'no-token-classed-elements', 'no-route-verified',
  ]
  const seen = new Set()
  for (const reason of NO_OP_REASONS) {
    const step = renderStep({ code: 0, status: 'no-op', reason })
    expect(step.status === 'no-op' && step.reason === reason, `no-op reason "${reason}" survives to the payload (got ${J(step)})`)
    seen.add(`${step.status}:${step.reason}`)
  }
  expect(seen.size === NO_OP_REASONS.length, `every no-op reason is a DISTINCT payload value (got ${seen.size} of ${NO_OP_REASONS.length})`)
}

// ── 3. failures, including the ones that need a busy port / a dead child to happen ────
{
  for (const reason of ['port-occupied', 'child-exited', 'not-ready', 'could-not-run']) {
    const step = renderStep({ code: 1, status: 'fail', reason })
    expect(step.status === 'fail' && step.reason === reason, `fail reason "${reason}" reported (got ${J(step)})`)
  }
  // a fail that still inspected some routes reports what it DID verify, not just "fail".
  const partial = renderStep({ code: 1, status: 'fail', routes: { configured: 3, passed: 1, failed: 2, notVerified: 0 }, elements: 7 })
  expect(partial.status === 'fail' && partial.checked === 7 && partial.routes.passed === 1, `a partial failure still reports what it verified (got ${J(partial)})`)
}

// ── 4. statuses outside the tri-state are neither dropped nor promoted to pass ────────
{
  const noIdentity = renderStep({ code: 0, status: 'no-identity', reason: 'no-identity' })
  expect(noIdentity.status === 'no-op' && noIdentity.reason === 'no-identity', `'no-identity' lands on the no-op side with its reason intact (got ${J(noIdentity)})`)
  const badBase = renderStep({ code: 1, status: 'error', reason: 'unresolvable-base' })
  expect(badBase.status === 'fail' && badBase.reason === 'unresolvable-base', `'error' lands on the fail side with its reason intact (got ${J(badBase)})`)
  // the invariant behind both: an unrecognised status can never become a green tick.
  expect(stepFrom({ code: 0, status: 'something-new' }).status === 'no-op', 'an unrecognised zero-code status degrades to no-op, never pass')
  expect(stepFrom({ code: 1, status: 'something-new' }).status === 'fail', 'an unrecognised non-zero-code status degrades to fail, never pass')
}

// ── 5. notices — #169's backstop skip, #178's left-alone line, #156's colour list ─────
{
  const notices = [
    '⚠ check:rendered port backstop skipped: unrecognised lsof output; nothing was killed. If the next run reports the port in use, free tcp:5174 manually.',
    '⚠ check:rendered left tcp:5174 listener pid 4242 alone: not started by this run.',
    '⚠ 2 colour token(s) not verifiable by the render probe (neither hsl(var(--x)) nor var(--x) resolved): ink, paper',
  ]
  const step = renderStep({ code: 0, status: 'pass', routes: { configured: 1, passed: 1, failed: 0, notVerified: 0 }, elements: 4, notices })
  expect(step.notices?.length === 3, `all three notice kinds reach steps.render.notices (got ${step.notices?.length})`)
  expect(step.notices[0].includes('backstop skipped'), "#169's backstop-skip notice present")
  expect(step.notices[1].includes('left tcp:5174 listener'), "#178's left-listener-alone notice present")
  expect(step.notices[2].includes('not verifiable'), "#156's unverifiable-colour notice present")
  expect(step.notices !== notices, 'notices is a copy, not the live result array')
}

// ── 6. unavailable / not-run are stated, never an absent key ──────────────────────────
{
  const nr = stepsNotRun('no-identity')
  expect(nr.render.status === 'not-run' && nr.render.reason === 'no-identity', `not-run says why (got ${J(nr.render)})`)
  expect(nr.manifest.status === 'not-run', 'both steps report not-run, not just render')
  // a module that is not installed: the key is PRESENT saying so, and its spelling is
  // pinned here — an omitted key, or a fifth spelling, would put us back where #173 started.
  const ua = stepUnavailable()
  expect(ua.status === 'unavailable', `an absent module reports unavailable (got ${J(ua)})`)
  expect(J(ua) === '{"status":"unavailable"}', `unavailable is exactly that one field (got ${J(ua)})`)
  // and none of these five statuses is ever a pass.
  const every = ['pass', 'no-op', 'fail', ua.status, nr.render.status]
  expect(new Set(every).size === 5, `the five step statuses are distinct (got ${J(every)})`)
}

// ── 7. the reasons stubbed above are the ones summarizeRoutes really produces ─────────
{
  const r = (outcome, extra = {}) => ({ path: '/x', outcome, ...extra })
  const allRedirected = summarizeRoutes([r('redirected', { to: '/login' })], 1)
  expect(allRedirected.status === 'no-op' && allRedirected.reason === 'every-route-redirected', `every-route-redirected (got ${allRedirected.status}/${allRedirected.reason})`)
  const allEmpty = summarizeRoutes([r('empty', { checked: 0 })], 1)
  expect(allEmpty.status === 'no-op' && allEmpty.reason === 'no-token-classed-elements', `no-token-classed-elements (got ${allEmpty.status}/${allEmpty.reason})`)
  const mixed = summarizeRoutes([r('redirected', { to: '/login' }), r('empty', { checked: 0 })], 2)
  expect(mixed.status === 'no-op' && mixed.reason === 'no-route-verified', `no-route-verified (got ${mixed.status}/${mixed.reason})`)
  const passed = summarizeRoutes([r('pass', { checked: 12 }), r('pass', { checked: 17 })], 2)
  expect(passed.status === 'pass' && passed.elements === 29 && passed.reason === null, `pass exposes the element count and no reason (got ${passed.status}/${passed.elements}/${passed.reason})`)
  // the payload's `checked` must be the very number the CLI's ✓ line prints.
  const line = passed.lines.find((l) => l.startsWith('✓ check:rendered'))
  expect(line?.includes(`${passed.elements} element(s)`), `steps.render.checked matches the CLI summary line (line: ${line})`)
}

// ── 8. live handler ───────────────────────────────────────────────────────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-steps-'))

// 8a. no identity at all → steps present, saying not-run (never absent).
{
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: tmp }))
  const payload = parse(await server.tools.dna_check({ audit: true, cwd: tmp }))
  expect(payload.status === 'no-identity', `no-identity short-circuit (got ${payload.status})`)
  expect(!!payload.steps, 'no-identity payload STILL carries steps — absence is never the only signal')
  expect(payload.steps.render.status === 'not-run' && payload.steps.render.reason === 'no-identity', `no-identity → steps.render not-run (got ${J(payload.steps?.render)})`)
}

w(tmp, 'styles/app.css', ':root { --ink: #14141a; --paper: #fbfbf9; }\n.page { color: var(--ink); background: var(--paper); }\n')
await runStart({ yes: true, root: tmp })

// 8b. identity, no render config → render no-op with the no-config reason.
{
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: tmp }))
  const payload = parse(await server.tools.dna_check({ audit: true, cwd: tmp }))
  expect(payload.steps?.render?.status === 'no-op', `no render config → steps.render no-op (got ${J(payload.steps?.render)})`)
  expect(payload.steps.render.reason === 'no-config', `…with reason no-config (got ${payload.steps.render.reason})`)
  expect(payload.steps?.manifest?.status === 'no-op' && payload.steps.manifest.reason === 'no-config', `no manifest config → manifest no-op/no-config (got ${J(payload.steps?.manifest)})`)
  // existing fields are untouched.
  expect('status' in payload && 'mode' in payload && 'summary' in payload && 'findings' in payload, 'existing payload fields all still present')
}

// 8c. a render config present but puppeteer-core not resolvable in this workspace →
// a DIFFERENT no-op reason from 8b, which is the whole point of the field.
{
  w(tmp, 'check-rendered.config.json', JSON.stringify({ scopePaths: ['app'], routes: [{ path: '/' }] }))
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: tmp }))
  const payload = parse(await server.tools.dna_check({ audit: true, cwd: tmp }))
  const step = payload.steps?.render
  const reason = step?.reason
  // WHICH of these is reached depends on the environment this suite runs in, and both are
  // legitimate: under `npm ci` in this package the optional peer is absent, so the step
  // stops at a guard (`no-puppeteer-core`, or `no-chrome` on a machine without one); under
  // the ROOT pnpm workspace `puppeteer-core` and Chrome ARE installed, so it gets as far as
  // trying to spawn vite in a bare tmp dir and fails (`could-not-run`). Pinning one of them
  // would make this fixture pass in one install layout and fail in the other. The invariant
  // that actually belongs to this issue is environment-independent and asserted instead:
  // whatever happens, it is never a pass, it names a truthful reason, and that reason is
  // DIFFERENT from the not-configured case — which is the whole point of the field.
  // (the `fail` list also covers the server-decision reasons, which a busy machine can
  // reach here for real — a foreign listener on the configured port, a child that exits.
  // All are truthful, none is a pass, none is `no-config`.)
  const LEGITIMATE = {
    'no-op': ['no-puppeteer-core', 'no-chrome'],
    fail: ['could-not-run', 'port-occupied', 'child-exited', 'not-ready'],
  }
  expect(step?.status !== 'pass', `configured but unrunnable render is never a pass (got ${J(step)})`)
  expect(LEGITIMATE[step?.status]?.includes(reason), `…and names a truthful outcome for this environment (got ${step?.status}/${reason})`)
  expect(reason !== 'no-config', 'configured-but-unrunnable is DISTINGUISHABLE from not-configured')
  fs.rmSync(path.join(tmp, 'check-rendered.config.json'))
}

// 8d. a real manifest violation → manifest step reports fail, not a silent absence.
{
  w(tmp, 'manifest.config.json', JSON.stringify({ manifestDir: 'manifests' }))
  w(tmp, 'manifests/home.json', JSON.stringify({ screen: 'home', figma: 'fixture-key', page: 'app/pages/Home.tsx', sections: ['hero', 'footer'] }))
  w(tmp, 'app/pages/Home.tsx', '<main><div data-section="hero">hi</div></main>\n')
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: tmp }))
  const payload = parse(await server.tools.dna_check({ audit: true, cwd: tmp }))
  expect(payload.steps?.manifest?.status === 'fail', `real manifest violation → steps.manifest fail (got ${J(payload.steps?.manifest)})`)
  expect(payload.status === 'fail', `top-level status semantics unchanged (got ${payload.status})`)
  fs.rmSync(path.join(tmp, 'manifest.config.json'))
  fs.rmSync(path.join(tmp, 'manifests'), { recursive: true, force: true })
  fs.rmSync(path.join(tmp, 'app'), { recursive: true, force: true })
}

// ── 9. cn step (issue #215) — pure `cnStep` mapping ────────────────────────────────────
{
  const pass = cnStep({ code: 0, status: 'pass', pairs: 12 })
  expect(pass.status === 'pass' && pass.pairs === 12, `cn pass carries pairs checked (got ${J(pass)})`)
  expect(!('reason' in pass), 'cn pass carries no reason')

  const fail = cnStep({ code: 1, status: 'fail', pairs: 4, failingPairs: [{ pair: 'text-16 + text-ink', message: 'dropped' }] })
  expect(fail.status === 'fail' && fail.pairs === 4, `cn fail carries pairs checked (got ${J(fail)})`)
  expect(fail.failingPairs?.length === 1 && fail.failingPairs[0].pair === 'text-16 + text-ink', `cn fail carries the failing pair(s) as data (got ${J(fail.failingPairs)})`)

  const notConfigured = cnStep({ code: 0, status: 'no-op', reason: 'cn-not-configured' })
  expect(notConfigured.status === 'no-op' && notConfigured.reason === 'cn-not-configured', `no cn.module → no-op/cn-not-configured (got ${J(notConfigured)})`)

  // the five #202 load-failure reasons relabel to `unavailable`, distinct from a real
  // merge-bug `fail` — but the underlying result is still `status: 'fail'` (code 1), so
  // the overall payload still fails the same way the CLI's exit code does (checked below,
  // live, in step 10c).
  for (const reason of ['cn-deps-missing', 'cn-import-not-found', 'cn-syntax-error', 'cn-no-export', 'cn-load-failed']) {
    const step = cnStep({ code: 1, status: 'fail', reason })
    expect(step.status === 'unavailable' && step.reason === reason, `load-failure reason "${reason}" → status unavailable (got ${J(step)})`)
    expect(!('pairs' in step), `unavailable carries no pairs (got ${J(step)})`)
  }
}

// ── 10. cn step — live handler, matching the pure mapping against the real thing ──────
const cnTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-cn-steps-'))
// A single font-size token (never two) — cn's "two sizes collapse to the last" check
// only runs when >=2 size tokens exist, and a plain join() (below) does not perform a
// real merge, so keeping this to one size token exercises the pass path with a cn()
// that is trivially correct, without needing a real tailwind-merge-shaped helper.
w(cnTmp, 'styles/app.css', `
:root { --ink: #14141a; --brand: #0a5c36; }
.a { font-size: 16px; color: var(--ink); }
.b { font-size: 16px; color: var(--brand); }
`)
await runStart({ yes: true, root: cnTmp })

// 10a. no cn.module configured at all → steps.cn no-op, reason cn-not-configured.
{
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: cnTmp }))
  const payload = parse(await server.tools.dna_check({ audit: true, cwd: cnTmp }))
  expect(payload.steps?.cn?.status === 'no-op', `no cn.module → steps.cn no-op (got ${J(payload.steps?.cn)})`)
  expect(payload.steps?.cn?.reason === 'cn-not-configured', `…reason cn-not-configured (got ${payload.steps?.cn?.reason})`)
}

// 10b. a working cn() helper → pass, `pairs` matching the CLI's own count.
{
  const startedCfg = JSON.parse(fs.readFileSync(path.join(cnTmp, 'ds-lint.config.json'), 'utf8'))
  fs.writeFileSync(path.join(cnTmp, 'ds-lint.config.json'), JSON.stringify({ ...startedCfg, cn: { module: 'cn.mjs' } }))
  fs.writeFileSync(path.join(cnTmp, 'cn.mjs'), 'export const cn = (...a) => a.join(" ")\n')
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: cnTmp }))
  const payload = parse(await server.tools.dna_check({ audit: true, cwd: cnTmp }))
  expect(payload.steps?.cn?.status === 'pass', `working cn() → steps.cn pass (got ${J(payload.steps?.cn)})`)
  // 1 size token × 2 colour tokens = 2 pairs (no 2-size merge check — only one size token).
  expect(payload.steps?.cn?.pairs === 2, `steps.cn.pairs matches the CLI's own count (got ${payload.steps?.cn?.pairs})`)
  expect(payload.status !== 'fail', 'a passing cn step does not fail the overall payload')
}

// 10c. a broken helper (missing dependency) → status unavailable, named reason, and the
// overall payload still fails — matching how the CLI's exit code treats a load failure
// (never a silent pass) — no stack trace anywhere in the JSON payload.
{
  // a NEW filename, not a rewrite of cn.mjs: dynamic import() caches by URL, so
  // overwriting cn.mjs's content in place and re-importing the same path would just
  // return the already-cached (working) module from 10b instead of re-evaluating it.
  const startedCfg = JSON.parse(fs.readFileSync(path.join(cnTmp, 'ds-lint.config.json'), 'utf8'))
  fs.writeFileSync(path.join(cnTmp, 'ds-lint.config.json'), JSON.stringify({ ...startedCfg, cn: { module: 'cn-broken.mjs' } }))
  fs.writeFileSync(path.join(cnTmp, 'cn-broken.mjs'), "import { twMerge } from 'tailwind-merge'\nexport const cn = (...a) => twMerge(...a)\n")
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: cnTmp }))
  const payload = parse(await server.tools.dna_check({ audit: true, cwd: cnTmp }))
  expect(payload.steps?.cn?.status === 'unavailable', `broken helper → steps.cn unavailable (got ${J(payload.steps?.cn)})`)
  expect(payload.steps?.cn?.reason === 'cn-deps-missing', `…named #202 reason (got ${payload.steps?.cn?.reason})`)
  expect(payload.status === 'fail', `unavailable is NOT a pass — overall payload fails, matching the CLI's exit code (got ${payload.status})`)
  const raw = JSON.stringify(payload)
  expect(!/at Object\.|at async|node:internal/.test(raw), 'no raw Node stack trace anywhere in the payload')
}

// 10d. `only` excluding cn → steps.cn not-run, and cn's own load failure (still present
// on disk from 10c) is never even attempted.
{
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: cnTmp }))
  const payload = parse(await server.tools.dna_check({ audit: true, cwd: cnTmp, only: ['lint'] }))
  expect(payload.steps?.cn?.status === 'not-run', `only=[lint] excludes cn → steps.cn not-run (got ${J(payload.steps?.cn)})`)
  expect(payload.steps?.render?.status === 'not-run' && payload.steps?.manifest?.status === 'not-run', 'only=[lint] also excludes render/manifest')
}

// 10e. `only:['cn']` (issue #215 revision) — must mirror the CLI's `--only` EXACTLY:
// lint itself is excluded too (not just cn/render/manifest), reported as
// `steps.lint.status === 'not-run'`. `findings`/`summary` are those of the steps that ran
// (#443): cn reports through `steps.cn`, never as findings, so an empty list and zero
// counts — the truth for the step that ran. Restore the working cn helper from 10b first so this also
// demonstrates the PASS path for `only:['cn']`, not just "excluded".
{
  const startedCfg = JSON.parse(fs.readFileSync(path.join(cnTmp, 'ds-lint.config.json'), 'utf8'))
  fs.writeFileSync(path.join(cnTmp, 'ds-lint.config.json'), JSON.stringify({ ...startedCfg, cn: { module: 'cn.mjs' } }))
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: cnTmp }))
  const payload = parse(await server.tools.dna_check({ audit: true, cwd: cnTmp, only: ['cn'] }))
  expect(payload.steps?.lint?.status === 'not-run', `only:['cn'] excludes lint too — steps.lint not-run (got ${J(payload.steps?.lint)})`)
  expect(payload.steps?.render?.status === 'not-run' && payload.steps?.manifest?.status === 'not-run', "only:['cn'] also excludes render/manifest")
  expect(payload.steps?.cn?.status === 'pass', `only:['cn'] still runs cn itself (got ${J(payload.steps?.cn)})`)
  expect(J(payload.findings) === '[]', `only:['cn'] (lint excluded) → "findings" holds the findings of the step that ran: none (got ${'findings' in payload ? JSON.stringify(payload.findings) : 'absent'})`)
  expect(J(payload.summary) === J({ errors: 0, warnings: 0 }), `only:['cn'] (lint excluded) → "summary" counts them (got ${'summary' in payload ? JSON.stringify(payload.summary) : 'absent'})`)
  expect(payload.status === 'pass', `overall status combines only the steps that ran — cn passed, nothing else ran, so "pass" (got ${payload.status})`)
}

// 10f. every step excluded (`only: []`) → nothing ran at all — "no-op", never "pass".
// This is the tri-state law's edge case: a request that runs zero steps must not look
// like a request that ran everything and found nothing wrong.
{
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: cnTmp }))
  const payload = parse(await server.tools.dna_check({ audit: true, cwd: cnTmp, only: [] }))
  expect(payload.status === 'no-op', `only:[] — nothing ran at all → status no-op, never pass (got ${payload.status})`)
  expect(payload.steps?.lint?.status === 'not-run' && payload.steps?.cn?.status === 'not-run' && payload.steps?.render?.status === 'not-run' && payload.steps?.manifest?.status === 'not-run', `only:[] — every step reports not-run (got ${J(payload.steps)})`)
  expect(!('findings' in payload), 'only:[] — findings absent (lint did not run)')
}

// 10g. issue #225 — an explicit `config` input that does not exist must fail the SAME
// loud, named way `dna check --config=<path>` does (ConfigNotFoundError,
// core/lint.mjs), never throw uncaught out of this handler. Before the fix, this
// handler's own `loadConfig(root, config)` call (ahead of `runLint`'s own catch) was
// unwrapped and threw ConfigNotFoundError straight out of the MCP tool call.
{
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: cnTmp }))
  let threw = null, result
  try { result = await server.tools.dna_check({ audit: true, cwd: cnTmp, config: 'nope.json' }) }
  catch (e) { threw = e }
  expect(threw === null, `dna_check with a missing config must not throw — threw: ${threw?.stack || threw}`)
  const payload = parse(result)
  expect(payload.status === 'error', `missing config → status "error" (got ${payload.status})`)
  expect(typeof payload.message === 'string' && payload.message.includes('config file not found: nope.json'), `payload names the missing path (got ${J(payload.message)})`)
  expect(!!payload.steps, 'steps is STILL present (never absent) on the error payload')
  expect(['lint', 'cn', 'render', 'manifest'].every((s) => payload.steps?.[s]?.status === 'not-run'), `every step reports not-run (got ${J(payload.steps)})`)
}

fs.rmSync(cnTmp, { recursive: true, force: true })
fs.rmSync(tmp, { recursive: true, force: true })
console.log(failures ? `\n✗ mcp steps fixture — ${failures} failure(s).` : '\n✓ mcp steps fixture — every step status/reason is distinguishable; no-op never renders as a pass.')
process.exit(failures ? 1 : 0)
