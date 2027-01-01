#!/usr/bin/env node
/**
 * Regression fixture — issue #155: the render check's per-route behaviour.
 *
 *   1. a small page (explicit `waitFor`, < 21 elements) could never pass readiness;
 *   2. one route's timeout aborted every remaining route;
 *   3. the failure named neither the route nor the wait that failed;
 *   4. a redirected route was printed as `✓` for the path that was never inspected.
 *
 * No Chrome here: `runRoutes` only needs a `browser.newPage()` and a handful of page
 * methods, so a scripted fake browser drives the REAL per-route + aggregation code
 * (`runRoutes` / `readinessFor` / `redirectTarget` / `summarizeRoutes`) end to end. What
 * this cannot cover is the in-page `inspect` function and real navigation timing — that
 * needs a live vite + Chrome fixture run, which this package's test environment does not
 * have (puppeteer-core is an optional peer, not installed).
 */
import { runRoutes, readinessFor, redirectTarget, summarizeRoutes, renderFindings, DEFAULT_MIN_ELEMENTS } from '../render/rendered.mjs'

let failures = 0
function assert(cond, msg) {
  if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`)
}

const BASE = 'http://localhost:5174'

/** A scripted browser. `screens[path]` describes what the app does for that path:
 *  { elements, selectors, redirectTo, lateRedirectTo, inspect: {violations, checked} }.
 *  Waits behave like puppeteer's: resolve when satisfied, throw a TimeoutError otherwise. */
function fakeBrowser(screens) {
  const pages = []
  return {
    pages,
    async newPage() {
      let url = 'about:blank', screen = null
      const page = {
        closed: 0,
        waits: [],
        async setViewport() {},
        async goto(target) {
          const p = new URL(target).pathname
          const s = screens[p]
          if (s?.gotoError) throw new Error(s.gotoError)
          const land = s?.redirectTo || p
          url = BASE + land
          screen = { ...screens[land], late: s?.lateRedirectTo }
        },
        async waitForSelector(sel) {
          page.waits.push(['selector', sel])
          if (!(screen.selectors || ['body']).includes(sel)) throw new Error('Waiting for selector `' + sel + '` failed: 20000ms exceeded')
        },
        async waitForFunction(_fn, _opts, sel, min) {
          page.waits.push(['count', sel, min])
          if ((screen.elements ?? 0) < min) throw new Error('Waiting failed: 20000ms exceeded')
        },
        async evaluate() {
          if (screen.late) url = BASE + screen.late // client-side redirect lands mid-inspection
          return screen.inspect || { violations: [], checked: 0 }
        },
        url: () => url,
        async close() { page.closed++ },
      }
      pages.push(page)
      return page
    },
  }
}

async function run(routes, screens, rootSelector = 'body') {
  const browser = fakeBrowser(screens)
  const lines = []
  let threw = null, results = []
  try {
    results = await runRoutes({ browser, routes, baseUrl: BASE, rootSelector, evaluateArgs: {}, log: (l) => lines.push(l) })
  } catch (e) { threw = e }
  return { results, lines, threw, pages: browser.pages, summary: summarizeRoutes(results, routes.length) }
}

const violation = { el: 'h1', cls: 'text-xl', prop: 'font-size', expected: '20px', got: '16px', text: 'Hi' }

console.log('\nrendered-per-route — per-route failures, named routes, small-page readiness, redirect detection (#155)')

// ── 1. small page with an explicit waitFor ────────────────────────────────────────────
{
  const { results, lines, pages, summary } = await run(
    [{ path: '/done', waitFor: '#card' }],
    { '/done': { elements: 4, selectors: ['#card'], inspect: { violations: [], checked: 3 } } },
  )
  assert(results[0]?.outcome === 'pass', `small page (4 elements) with explicit waitFor is inspected and passes (got ${results[0]?.outcome}: ${results[0]?.reason})`)
  assert(!pages[0].waits.some((w) => w[0] === 'count'), 'explicit waitFor skips the element-count floor entirely')
  assert(lines[0] === '  ✓ /done — 3 token-classed elements all render their token value', `reported normally (got ${JSON.stringify(lines[0])})`)
  assert(summary.status === 'pass' && summary.code === 0, `step passes (got ${summary.status}/${summary.code})`)
}

// ── 2. minElements: default unchanged, honoured per route ─────────────────────────────
{
  assert(DEFAULT_MIN_ELEMENTS === 21, 'default floor is unchanged: "> 20" descendants === at least 21')
  assert(readinessFor({ path: '/' }, '#root').minElements === 21 && readinessFor({ path: '/' }, '#root').readySel === '#root', 'no waitFor → fallback rootSelector + default floor')
  assert(readinessFor({ path: '/', waitFor: '#x' }, '#root').minElements === 0, 'waitFor → no floor')
  assert(readinessFor({ path: '/', minElements: 5 }, '#root').minElements === 5, 'per-route minElements honoured')
  assert(readinessFor({ path: '/', waitFor: '#x', minElements: 5 }, '#root').minElements === 5, 'an explicit minElements is never silently ignored, even alongside waitFor')
  assert(!!readinessFor({ path: '/', minElements: 'lots' }, '#root').error && !!readinessFor({ path: '/', minElements: -1 }, '#root').error, 'malformed minElements is an error, not a silent default')

  const screens = { '/small': { elements: 6, inspect: { violations: [], checked: 2 } } }
  const dflt = await run([{ path: '/small' }], screens)
  assert(dflt.results[0].outcome === 'failed' && /content-count wait failed/.test(dflt.results[0].reason), `6 elements under the fallback selector still fails the DEFAULT floor (got ${dflt.results[0].outcome})`)
  assert(dflt.pages[0].waits.some((w) => w[0] === 'count' && w[2] === 21), 'default floor of 21 is what reaches the page')
  const tuned = await run([{ path: '/small', minElements: 5 }], screens)
  assert(tuned.results[0].outcome === 'pass', `minElements: 5 lets the same 6-element page pass (got ${tuned.results[0].outcome}: ${tuned.results[0].reason})`)
  const bad = await run([{ path: '/small', minElements: 'lots' }, { path: '/small', minElements: 5 }], screens)
  assert(bad.results[0].outcome === 'failed' && /invalid minElements/.test(bad.lines[0]) && bad.results[1].outcome === 'pass', 'a malformed minElements fails ITS route by name; the next route still runs')
}

// ── 3. a timed-out route is named, the rest still run, the step exits 1 ────────────────
{
  const { results, lines, threw, pages, summary } = await run(
    [{ path: '/gone', waitFor: '#never' }, { path: '/thin' }, { path: '/ok' }, { path: '/down' }],
    {
      '/gone': { elements: 50, selectors: ['body'] },
      '/thin': { elements: 3 },
      '/ok': { elements: 50, inspect: { violations: [], checked: 7 } },
      '/down': { gotoError: 'net::ERR_CONNECTION_REFUSED' },
    },
  )
  assert(threw === null, `runRoutes never throws on a route failure (threw: ${threw})`)
  assert(results.length === 4, `every route has a result — none skipped (got ${results.length})`)
  assert(/^ {2}✗ \/gone — selector wait failed.*\(selector #never\)$/.test(lines[0]), `selector-wait failure names route, wait, selector (got ${JSON.stringify(lines[0])})`)
  assert(/^ {2}✗ \/thin — content-count wait failed.*\(selector body\)$/.test(lines[1]), `content-count failure names route, wait, selector (got ${JSON.stringify(lines[1])})`)
  assert(lines[2].startsWith('  ✓ /ok — 7 '), `the route AFTER two failures is still inspected and reported (got ${JSON.stringify(lines[2])})`)
  assert(/^ {2}✗ \/down — navigation failed/.test(lines[3]), `a navigation failure is named as one (got ${JSON.stringify(lines[3])})`)
  assert(pages.length === 4 && pages.every((p) => p.closed === 1), `every page closed exactly once, failure paths included (got ${pages.map((p) => p.closed)})`)
  assert(summary.code === 1 && summary.status === 'fail', `any failed route → exit 1 / fail (got ${summary.status}/${summary.code})`)
  assert(summary.lines.some((l) => l.includes('3 route(s) could not be inspected')), 'headline counts the uninspected routes')
  assert(summary.lines.some((l) => l.includes('routes: 4 configured = 1 passed + 3 failed + 0 not verified')), `summary reconciles (got ${JSON.stringify(summary.lines)})`)
}

// ── 4. redirects are never a ✓ ────────────────────────────────────────────────────────
{
  assert(redirectTarget('/verify', BASE + '/signup', BASE) === '/signup', 'redirectTarget: different path → final path')
  assert(redirectTarget('/verify', BASE + '/verify/?next=1', BASE) === null, 'redirectTarget: trailing slash + query are not a redirect')
  assert(redirectTarget('/', BASE + '/', BASE) === null, 'redirectTarget: root stays root')
  assert(redirectTarget('/#/verify', BASE + '/#/signup', BASE) === '/#/signup', 'redirectTarget: hash compared when the route names one')
  assert(redirectTarget('/verify', 'about:blank', BASE) === null && redirectTarget('/verify', 'chrome-error://chromewebdata/', BASE) === null, 'redirectTarget: a navigation that never happened is a failure, not a redirect')
  assert(redirectTarget('/verify', 'https://auth.example.test/login', BASE) === 'https://auth.example.test/login', 'redirectTarget: an off-site bounce names the origin')
  assert(redirectTarget('/verify', BASE + '/verify#top', BASE) === null, 'redirectTarget: an incidental hash is not a redirect')

  const screens = {
    '/verify': { redirectTo: '/signup' },
    '/late': { elements: 50, inspect: { violations: [], checked: 9 }, lateRedirectTo: '/signup' },
    '/guarded': { redirectTo: '/login' },
    '/login': { elements: 2, selectors: ['body'] },
    '/signup': { elements: 80, inspect: { violations: [], checked: 61 } },
  }
  const mixed = await run([{ path: '/verify' }, { path: '/late' }, { path: '/guarded', waitFor: '#dash' }, { path: '/signup' }], screens)
  assert(mixed.lines[0] === '  ⚠ /verify — redirected to /signup; the requested route was not inspected', `redirect prints requested + final path (got ${JSON.stringify(mixed.lines[0])})`)
  assert(mixed.results[1].outcome === 'redirected', `a client-side redirect landing AFTER readiness is still caught (got ${mixed.results[1].outcome})`)
  assert(mixed.results[2].outcome === 'redirected' && mixed.results[2].to === '/login', 'a guarded route is reported as redirected, not as a selector timeout')
  assert(!mixed.lines.slice(0, 3).some((l) => l.includes('✓')), 'no redirected route is ever printed as ✓')
  assert(mixed.summary.status === 'pass' && mixed.summary.counts.passed === 1 && mixed.summary.counts.notVerified === 3, `redirected routes are not in the pass total (got ${JSON.stringify(mixed.summary.counts)})`)
  assert(mixed.summary.lines.some((l) => l.includes('61 element(s) across 1 of 4 route(s)')), 'pass headline counts only verified routes')
  assert(mixed.summary.lines.some((l) => l.startsWith('⚠ 3 route(s) NOT verified')), 'a pass with unverified routes says so')
  assert(mixed.summary.lines.some((l) => l.includes('routes: 4 configured = 1 passed + 0 failed + 3 not verified (3 redirected)')), `summary reconciles (got ${JSON.stringify(mixed.summary.lines)})`)
  assert(mixed.pages.every((p) => p.closed === 1), 'redirected pages are closed too')

  const all = await run([{ path: '/verify' }, { path: '/guarded' }], screens)
  assert(all.summary.status === 'no-op' && all.summary.code === 0, `every route redirected → no-op, never pass (got ${all.summary.status})`)
  assert(!all.summary.lines.join('\n').includes('✓'), 'all-redirected run prints no green tick')
}

// ── 5. aggregation: every route lands in exactly one bucket ────────────────────────────
{
  const v = summarizeRoutes([
    { path: '/a', outcome: 'pass', checked: 5 },
    { path: '/b', outcome: 'violations', checked: 4, violations: [violation, violation] },
    { path: '/c', outcome: 'redirected', to: '/a' },
    { path: '/d', outcome: 'empty', checked: 0 },
    { path: '/e', outcome: 'failed', reason: 'x' },
  ])
  const c = v.counts
  assert(c.configured === c.passed + c.failed + c.notVerified && c.passed === 1 && c.failed === 2 && c.notVerified === 2, `configured = passed + failed + not-verified (got ${JSON.stringify(c)})`)
  assert(v.status === 'fail' && v.code === 1, 'violations + a failed route → fail')
  assert(v.lines.some((l) => l.includes('2 element(s) not rendering their design token') && l.includes('1 route(s) could not be inspected')), `headline names both failure kinds (got ${JSON.stringify(v.lines)})`)
  const empty = summarizeRoutes([{ path: '/d', outcome: 'empty', checked: 0 }])
  assert(empty.status === 'no-op', 'a run that inspected 0 elements is still a no-op, not a pass')
  const lost = summarizeRoutes([{ path: '/a', outcome: 'pass', checked: 5 }], 3)
  assert(lost.status === 'fail' && lost.counts.failed === 2, 'a configured route with no result at all counts as failed, never vanishes')
}

// ── 6. the MCP payload sees the new lines (a failed route is never "fail, 0 findings") ──
{
  const { results, summary } = await run(
    [{ path: '/gone', waitFor: '#never' }, { path: '/verify' }, { path: '/bad' }],
    { '/gone': { selectors: ['body'] }, '/verify': { redirectTo: '/bad' }, '/bad': { elements: 50, inspect: { violations: [violation], checked: 4 } } },
  )
  const findings = renderFindings(results, summary.failure) // #494 — from the result objects, never the printed lines
  assert(findings.length === 3, `one finding per failed / not-verified route + one per violation (got ${findings.length})`)
  assert(findings[0]?.rule === 'rendered-route-failed' && findings[0].severity === 'error' && findings[0].file === '/gone', `failed route → error finding (got ${JSON.stringify(findings[0])})`)
  assert(findings[1]?.rule === 'rendered-route-not-verified' && findings[1].severity === 'warn' && findings[1].file === '/verify', `redirected route → warn finding (got ${JSON.stringify(findings[1])})`)
  assert(findings[2]?.rule === 'rendered-font-size' && findings[2].file === '/bad', `violation findings unchanged (got ${JSON.stringify(findings[2])})`)
}

console.log(failures ? `\n${failures} failure(s)` : '\nall rendered-per-route checks passed')
process.exit(failures ? 1 : 0)
