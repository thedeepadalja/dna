#!/usr/bin/env node
/**
 * Issue #501 — the render check must not pass without verifying.
 *
 *   1. a server that answers 404 (or 500) is up but not serving the app: NOT ready (`waitForReady`);
 *   2. each route's HTTP status is recorded, and a non-2xx route is a named `rendered-route-failed`
 *      with the status in the message, never "selector never appeared";
 *   3. `ltr:text-right` / `md:text-center` no longer hide the size / colour check of a bare
 *      `text-xxs` (a variant hides the check only when it is a token class of the SAME kind);
 *   4. a requested render that verified 0 elements across all routes is a no-op, and with #500's
 *      exit contract the run exits 2 (`--allow-empty` turns that into 0).
 *
 * No Chrome and no vite: the readiness poll takes an injected `fetch`; `runRoutes` runs against a
 * scripted browser; `inspectInPage` (the exact function `page.evaluate` receives) runs against a
 * stub DOM. puppeteer-core is an optional peer that is not installed here, so there is no live
 * browser variant of these cases to skip into: what a real Chrome adds (real navigation timing,
 * a real `HTTPResponse`) is not covered here.
 */
import { waitForReady, isOkStatus, responseStatus, runRoutes, summarizeRoutes, renderFindings, inspectInPage } from '../render/rendered.mjs'
import { classifyCheckStep, checkRunExit } from '../core/exit-contract.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nrendered-honesty (issue #501)')
const livePuppeteer = await import('puppeteer-core').then((m) => !m.default?.version?.startsWith?.('0.0.0-stub'), () => false)
if (!livePuppeteer) console.log('note: puppeteer-core is not installed, so the live-browser variant (real Chrome, real HTTPResponse, vite readiness) is NOT covered here; the scripted fakes below are')

// ── 1. readiness: only 2xx / 3xx ────────────────────────────────────────────────────────
console.log('readiness')
{
  expect([200, 204, 301, 302, 304, 399].every(isOkStatus), 'isOkStatus: 2xx and 3xx are ok')
  expect([404, 500, 503, 199, 400, 0, null, undefined, '200'].every((s) => !isOkStatus(s)), 'isOkStatus: 404, 500, 1xx, 4xx and non-numbers are not')
  const seq = (...statuses) => { let i = 0; return async () => ({ status: statuses[Math.min(i++, statuses.length - 1)] }) }
  const fast = (f) => ({ fetchImpl: f, intervalMs: 1 })
  let err = null
  try { await waitForReady('http://127.0.0.1:1', 40, fast(seq(404))) } catch (e) { err = e }
  expect(err !== null, 'a server that keeps answering 404 is NOT ready (it used to count as ready)')
  expect(/did not become ready on http:\/\/127\.0\.0\.1:1 within 40ms/.test(err?.message) && /HTTP 404/.test(err.message) && /2xx or 3xx/.test(err.message), `the timeout names the URL, the wait and the status it kept answering (${err?.message})`)
  err = null
  try { await waitForReady('http://x', 30, fast(seq(500))) } catch (e) { err = e }
  expect(/HTTP 500/.test(err?.message || ''), `a 500 is not ready either (${err?.message})`)
  err = null
  try { await waitForReady('http://x', 30, fast(async () => { throw new Error('ECONNREFUSED') })) } catch (e) { err = e }
  expect(/no response/.test(err?.message || ''), `a server that never answers says so (${err?.message})`)
  expect(await waitForReady('http://x', 500, fast(seq(404, 404, 200))) === true, 'a 404 that then becomes 200 is ready once it is 200')
  expect(await waitForReady('http://x', 500, fast(seq(302))) === true, 'a 3xx on the ready path is ready')
  let opts = null
  await waitForReady('http://x', 100, fast(async (_u, o) => { opts = o; return { status: 200 } }))
  expect(opts?.redirect === 'manual', "the poll does not follow redirects, so the status it judges is the ready path's own")
}

// ── 2. route status ───────────────────────────────────────────────────────────────────
console.log('route status')
const BASE = 'http://localhost:5174'
function fakeBrowser(screens) {
  const pages = []
  return {
    pages,
    async newPage() {
      let url = 'about:blank', screen = null
      const page = {
        waits: [],
        async setViewport() {},
        async goto(target) {
          const p = new URL(target).pathname, s = screens[p]
          const land = s.redirectTo || p
          url = BASE + land
          screen = screens[land]
          return s.noResponse ? null : { status: () => (s.redirectTo ? screens[land].status ?? 200 : s.status ?? 200) }
        },
        async waitForSelector(sel) { page.waits.push(sel) },
        async waitForFunction() {},
        async evaluate() { return screen.inspect || { violations: [], checked: 3 } },
        url: () => url,
        async close() {},
      }
      pages.push(page)
      return page
    },
  }
}
async function run(routes, screens) {
  const browser = fakeBrowser(screens)
  const results = await runRoutes({ browser, routes, baseUrl: BASE, rootSelector: 'body', evaluateArgs: {}, log: () => {} })
  return { results, pages: browser.pages, summary: summarizeRoutes(results, routes.length) }
}
{
  expect(responseStatus({ status: () => 404 }) === 404 && responseStatus(null) === null && responseStatus({}) === null && responseStatus({ status: () => { throw new Error('x') } }) === null, 'responseStatus: the status, or null when there is no response')
  const { results, pages, summary } = await run(
    [{ path: '/ok' }, { path: '/missing' }, { path: '/boom' }, { path: '/moved' }, { path: '/hash' }],
    { '/ok': { status: 200 }, '/missing': { status: 404 }, '/boom': { status: 500 }, '/moved': { status: 301 }, '/hash': { noResponse: true } },
  )
  const by = Object.fromEntries(results.map((r) => [r.path, r]))
  expect(by['/ok'].outcome === 'pass' && by['/ok'].status === 200, 'a 200 route passes and records its status')
  expect(by['/missing'].outcome === 'failed' && by['/missing'].status === 404 && /HTTP 404/.test(by['/missing'].reason), `a 404 route is a named failure with the status (${by['/missing'].reason})`)
  expect(by['/boom'].outcome === 'failed' && by['/boom'].status === 500 && /HTTP 500/.test(by['/boom'].reason), 'a 500 route is a named failure with the status')
  expect(!/selector wait failed/.test(by['/missing'].reason) && pages[1].waits.length === 0, 'the 404 page is not inspected: no selector is waited on (so it is not reported as "selector never appeared")')
  expect(by['/moved'].outcome === 'pass', 'a 3xx final response that did not move the browser is not a failure')
  expect(by['/hash'].outcome === 'pass' && by['/hash'].status === null, 'a navigation with no response is judged by what it renders, status null')
  const f = renderFindings(results, summary.failure).filter((x) => x.file === '/missing')
  expect(f.length === 1 && f[0].rule === 'rendered-route-failed' && f[0].severity === 'error' && /HTTP 404/.test(f[0].message), `the finding is rendered-route-failed, error, with the status in the message (${JSON.stringify(f[0])})`)
  expect(summary.status === 'fail' && summary.counts.failed === 2, 'two non-2xx routes fail the step (exit 1)')

  // redirects keep the existing behaviour: a route that landed elsewhere is not verified, whatever the landing status
  const redir = await run([{ path: '/guarded' }], { '/guarded': { redirectTo: '/login' }, '/login': { status: 200 } })
  expect(redir.results[0].outcome === 'redirected' && redir.results[0].to === '/login', 'a redirect to a 200 page is still "redirected → not verified"')
  const redir404 = await run([{ path: '/guarded' }], { '/guarded': { redirectTo: '/gone' }, '/gone': { status: 404 } })
  expect(redir404.results[0].outcome === 'redirected', 'a redirect is judged as a redirect first, even when the landing page is a 404 (existing behaviour kept)')
}

// ── 3. variants and the size / colour checks ─────────────────────────────────────────
console.log('variant classes')
const SIZES = { xxs: 10, xs: 12, lg: 18 }
const RGB = { ink: 'rgb(16, 16, 16)', accent: 'rgb(200, 100, 0)' }
function stub(elements) {
  const els = elements.map(({ classes, fontSize = '16px', color = 'rgb(0, 0, 0)' }) => ({
    tagName: 'P', id: '', textContent: classes.join(' '), classList: classes, getAttribute: () => null, computed: { fontSize, color, backgroundColor: 'rgba(0, 0, 0, 0)' },
  }))
  const root = { isRoot: true, appendChild() {}, querySelectorAll: (sel) => (sel === '[data-ds-size]' ? [] : els) }
  const probe = { isProbe: true, style: { color: '' }, remove() {} }
  return {
    document: { querySelector: () => root, body: root, createElement: () => probe },
    getComputedStyle: (e) => {
      if (e.isRoot) return { getPropertyValue: (p) => (Object.hasOwn(RGB, p.slice(2)) ? '#101010' : '') }
      if (e.isProbe) { const n = /^var\(--(.+)\)$/.exec(e.style.color)?.[1]; return { color: n && Object.hasOwn(RGB, n) ? RGB[n] : 'rgba(0, 0, 0, 0)' } }
      return e.computed
    },
    CSS: { supports: () => true },
  }
}
function inspect(elements) {
  const stubs = stub(elements)
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, CSS: globalThis.CSS }
  Object.assign(globalThis, stubs)
  try { return inspectInPage({ fontMap: SIZES, colorNames: Object.keys(RGB), rootSelector: 'body' }) }
  finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v } }
}
{
  const props = (r) => r.violations.map((v) => `${v.cls}:${v.prop}`)
  let r = inspect([{ classes: ['text-xxs', 'ltr:text-right'], fontSize: '16px' }])
  expect(r.checked === 1 && JSON.stringify(props(r)) === '["text-xxs:font-size"]', `ltr:text-right does not hide the size check of a bare text-xxs (${JSON.stringify(props(r))}, checked ${r.checked})`)
  r = inspect([{ classes: ['text-ink', 'md:text-center'], color: 'rgb(9, 9, 9)' }])
  expect(JSON.stringify(props(r)) === '["text-ink:color"]', `md:text-center does not hide the colour check of a bare text-ink (${JSON.stringify(props(r))})`)
  r = inspect([{ classes: ['text-xxs', 'ltr:text-right'], fontSize: '10px' }])
  expect(r.checked === 1 && r.violations.length === 0, 'a correctly rendered text-xxs beside ltr:text-right is checked and clean')
  r = inspect([{ classes: ['text-xxs', 'md:text-lg'], fontSize: '18px' }])
  expect(r.checked === 0 && r.violations.length === 0, 'md:text-lg (a size token class) still suppresses the size check: it overrides it')
  r = inspect([{ classes: ['text-ink', 'dark:text-accent'], color: 'rgb(200, 100, 0)' }])
  expect(r.checked === 0 && r.violations.length === 0, 'dark:text-accent (a colour token class) still suppresses the colour check')
  r = inspect([{ classes: ['text-xs', 'dark:text-ink'], fontSize: '16px' }])
  expect(JSON.stringify(props(r)) === '["text-xs:font-size"]', `a colour variant does not hide the SIZE check (kind must match; ${JSON.stringify(props(r))})`)
  r = inspect([{ classes: ['text-ink', 'md:text-lg'], color: 'rgb(9, 9, 9)' }])
  expect(JSON.stringify(props(r)) === '["text-ink:color"]', `a size variant does not hide the COLOUR check (${JSON.stringify(props(r))})`)
  r = inspect([{ classes: ['text-xs', 'md:text-[14px]'], fontSize: '14px' }])
  expect(r.checked === 0 && r.violations.length === 0, 'text-xs md:text-[14px]: an arbitrary size variant suppresses the size check')
  r = inspect([{ classes: ['text-xs', 'md:text-[1.25rem]'], fontSize: '20px' }])
  expect(r.checked === 0, 'md:text-[1.25rem] suppresses the size check')
  r = inspect([{ classes: ['text-ink', 'hover:text-[#123]'], color: 'rgb(17, 34, 51)' }])
  expect(r.checked === 0 && r.violations.length === 0, 'text-ink hover:text-[#123]: an arbitrary colour variant suppresses the colour check')
  r = inspect([{ classes: ['text-ink', 'hover:text-[var(--x)]'], color: 'rgb(1, 2, 3)' }])
  expect(r.checked === 0, 'hover:text-[var(--x)] suppresses the colour check')
  r = inspect([{ classes: ['text-xs', 'md:text-[#123456]'], fontSize: '16px' }])
  expect(JSON.stringify(props(r)) === '["text-xs:font-size"]', 'an arbitrary colour variant does not hide the SIZE check')
  r = inspect([{ classes: ['text-ink', 'md:text-[14px]'], color: 'rgb(9, 9, 9)' }])
  expect(JSON.stringify(props(r)) === '["text-ink:color"]', 'an arbitrary size variant does not hide the COLOUR check')
  // ambiguous: an unknown text-* (or arbitrary value that is neither a length nor a colour) hides both
  r = inspect([{ classes: ['text-xs', 'text-ink', 'md:text-[inherit]'], fontSize: '16px' }])
  expect(r.checked === 0, 'md:text-[inherit] is ambiguous: it hides both the size and the colour check')
  r = inspect([{ classes: ['text-xs', 'md:text-fancy'], fontSize: '16px' }])
  expect(r.checked === 0, 'md:text-fancy (an unknown text utility) is ambiguous: it hides the size check')
  r = inspect([{ classes: ['text-ink', 'md:text-fancy'], color: 'rgb(9, 9, 9)' }])
  expect(r.checked === 0, 'md:text-fancy hides the colour check too')
  // positive size / colour that are not identity tokens
  r = inspect([{ classes: ['text-xs', 'md:text-2xl'], fontSize: '24px' }])
  expect(r.checked === 0, 'md:text-2xl (a Tailwind size step that is not an identity token) hides the size check')
  r = inspect([{ classes: ['text-ink', 'md:text-2xl'], color: 'rgb(9, 9, 9)' }])
  expect(JSON.stringify(props(r)) === '["text-ink:color"]', 'md:text-2xl does not hide the colour check')
  r = inspect([{ classes: ['text-ink', 'md:text-red-500'], color: 'rgb(239, 68, 68)' }])
  expect(r.checked === 0, 'md:text-red-500 (a palette shade that is not an identity token) hides the colour check')
  r = inspect([{ classes: ['text-xs', 'md:text-red-500'], fontSize: '16px' }])
  expect(JSON.stringify(props(r)) === '["text-xs:font-size"]', 'md:text-red-500 does not hide the size check')
  r = inspect([{ classes: ['text-ink', 'dark:text-white'], color: 'rgb(255, 255, 255)' }])
  expect(r.checked === 0, 'dark:text-white hides the colour check')
  // known neutral utilities hide nothing
  for (const n of ['text-balance', 'text-ellipsis', 'text-shadow-sm', 'md:text-justify']) {
    r = inspect([{ classes: ['text-xs', 'text-ink', n.includes(':') ? n : `md:${n}`], fontSize: '16px', color: 'rgb(9, 9, 9)' }])
    expect(r.checked === 2 && r.violations.length === 2, `${n} sets neither size nor colour: both checks still run`)
  }
  // trailing /modifier
  for (const [cls, kind] of [['md:text-lg/7', 'size'], ['md:text-ink/50', 'color'], ['md:text-accent/50', 'color'], ['md:text-[14px]/7', 'size'], ['hover:text-[#123]/50', 'color']]) {
    r = inspect([{ classes: [kind === 'size' ? 'text-xs' : 'text-ink', cls], fontSize: '16px', color: 'rgb(9, 9, 9)' }])
    expect(r.checked === 0, `${cls} hides the ${kind} check (the /modifier is stripped)`)
  }
  r = inspect([{ classes: ['text-xs', 'md:text-ink/50'], fontSize: '16px' }])
  expect(JSON.stringify(props(r)) === '["text-xs:font-size"]', 'md:text-ink/50 is a colour: the size check still runs')
  r = inspect([{ classes: ['text-xxs', 'md:!text-lg'], fontSize: '18px' }])
  expect(r.checked === 0, 'an important-marked size variant (md:!text-lg) is still a size variant')
}

// ── 4. a requested render that verified 0 elements ends as no-op → exit 2 ─────────────
console.log('0 elements')
{
  const { summary } = await run([{ path: '/a' }, { path: '/b' }], { '/a': { inspect: { violations: [], checked: 0 } }, '/b': { inspect: { violations: [], checked: 0 } } })
  expect(summary.status === 'no-op' && summary.elements === 0 && summary.reason === 'no-token-classed-elements', `every route with 0 token-classed elements: no-op, reason no-token-classed-elements (${summary.status}/${summary.reason})`)
  const result = { code: summary.code, status: summary.status, elements: summary.elements, reason: summary.reason }
  const asked = checkRunExit([{ id: 'render', result, requested: true }])
  expect(asked.code === 2 && asked.runEmpty && asked.entries[0].reason === 'no-token-classed-elements', `--only=render over that no-op exits 2, naming the reason (code ${asked.code})`)
  expect(checkRunExit([{ id: 'render', result, requested: true }], { allowEmpty: true }).code === 0, '--allow-empty keeps the old exit 0')
  expect(classifyCheckStep('render', result, { requested: false }).state === 'none', 'a render step nobody asked for that checked nothing does not make a plain run exit 2')
  const only404 = await run([{ path: '/x' }], { '/x': { status: 404 } })
  const fail = checkRunExit([{ id: 'render', result: { code: only404.summary.code, status: only404.summary.status }, requested: true }])
  expect(fail.code === 1, 'a 404 route is exit 1 (a failure), not 2')
  const mixed = await run([{ path: '/a' }, { path: '/b' }], { '/a': { inspect: { violations: [], checked: 0 } }, '/b': { inspect: { violations: [], checked: 4 } } })
  expect(mixed.summary.status === 'pass' && mixed.summary.elements === 4, 'one verified route among empty ones is a pass; the empty route is named as not verified')
}

console.log(failures ? `\n${failures} failure(s)` : '\nall rendered-honesty checks passed')
process.exit(failures ? 1 : 0)
