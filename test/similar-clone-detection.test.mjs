#!/usr/bin/env node
/**
 * Issue #143 — clone / all-pairs detection pass for `dna similar`.
 *
 * The existing pass only scores scanned subtrees against the INVENTORY library, so it
 * catches "you rebuilt an existing component" but is structurally blind to "you cloned a
 * net-new shape across two+ files where no component backs it" — neither copy has anything
 * on the reference side to match against, and the two copies are never compared to each
 * other. This adds a second, ADVISORY (exit 0) pass that clusters near-identical subtrees
 * candidate↔candidate, reusing the same feature-bag/containment scorer, and reports any
 * cluster of ≥2 with no backing component.
 *
 * Every case below asserts the exit code stays 0 (non-negotiable #2 regression check).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runSimilar } from '../core/index.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dna-similar-clone-'))
const w = (tmp, f, c) => { fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true }); fs.writeFileSync(path.join(tmp, f), c) }
const cfgJson = (dirs = ['app/components']) => JSON.stringify({
  includePaths: ['app'],
  tokenSources: ['app/tokens.css'],
  inventory: { dirs },
  rules: {},
})

// An unrelated inventory component so the library is non-empty (a real app always has some
// components — the report's app had components, just not one for the cloned card).
const SIDEBAR = `
export function Sidebar() {
  return (
    <nav className="sidebar flex flex-col gap-2 w-64 border-r p-4">
      <a href="/" className="nav-link block px-2 py-1 rounded">Home</a>
      <a href="/about" className="nav-link block px-2 py-1 rounded">About</a>
    </nav>
  )
}
`
// The cloned net-new shape — a property card, no component backs it.
const CARD = `      <div className="property-card rounded-xl border p-4 shadow-sm">
        <div className="card-media aspect-video rounded-lg bg-gray-100"></div>
        <div className="card-title text-lg font-semibold mt-3">Ocean View</div>
        <div className="card-price text-xl font-bold text-emerald-600">$2,400</div>
      </div>`
const LIST_PAGE = `
export function ListPage() {
  return (
    <main className="list-page">
      <header className="list-header flex justify-between items-center mb-6">
        <h1 className="text-2xl font-bold">Listings</h1>
        <button type="button" className="btn-filter px-3 py-1">Filter</button>
      </header>
${CARD}
    </main>
  )
}
`
const MAP_PAGE = `
export function MapPage() {
  return (
    <main className="map-page">
      <div className="map-canvas h-96 w-full rounded-lg bg-blue-50"></div>
${CARD}
    </main>
  )
}
`
// Same card shape, but a real component now backs it → rebuild pass's job, not clone's.
const CARD_COMPONENT = `
export function PropertyCard() {
  return (
    <div className="property-card rounded-xl border p-4 shadow-sm">
      <div className="card-media aspect-video rounded-lg bg-gray-100"></div>
      <div className="card-title text-lg font-semibold mt-3">Ocean View</div>
      <div className="card-price text-xl font-bold text-emerald-600">$2,400</div>
    </div>
  )
}
`
const BROKEN = `
export function Broken() {
  return (
    <div className="property-card rounded-xl border p-4 shadow-sm"
      <div className="card-media aspect-video rounded-lg bg-gray-100"></div>
      <div className="card-title text-lg font-semibold mt-3">oops</div>
    </div>
  )
}
`

async function runAudit(files, dirs = ['app/components']) {
  const tmp = mk()
  w(tmp, 'ds-lint.config.json', cfgJson(dirs))
  w(tmp, 'app/tokens.css', ':root { --ink: 0 0% 0%; }\n')
  for (const [f, c] of Object.entries(files)) w(tmp, f, c)
  let out = ''
  const orig = console.log
  console.log = (...a) => { out += a.join(' ') + '\n' }
  const ret = await runSimilar({ root: tmp, audit: true })
  console.log = orig
  fs.rmSync(tmp, { recursive: true, force: true })
  return { out, ret }
}

console.log('\nsimilar-clone-detection (issue #143) — clone/all-pairs pass, advisory (exit 0)')

// ── 1. Two files, near-identical card, NO backing component → clone cluster reported ──
{
  const { out, ret } = await runAudit({
    'app/components/Sidebar.tsx': SIDEBAR,
    'app/pages/ListPage.tsx': LIST_PAGE,
    'app/pages/MapPage.tsx': MAP_PAGE,
  })
  expect(ret.status === 'findings', '[net-new clone] status is findings')
  expect((ret.cloneFindings || []).length === 1, '[net-new clone] exactly one clone cluster reported')
  const cf = (ret.cloneFindings || [])[0]
  expect(cf && cf.size === 2, '[net-new clone] cluster names both copies')
  expect(cf && cf.occurrences.some((o) => o.file === 'app/pages/ListPage.tsx') && cf.occurrences.some((o) => o.file === 'app/pages/MapPage.tsx'), '[net-new clone] both page files named')
  expect((ret.findings || []).length === 0, '[net-new clone] no rebuild finding (no component backs it)')
  expect(/clone cluster/.test(out) && /extract one/.test(out), '[net-new clone] human output names the class and the fix')
  expect(ret.code === 0, '[net-new clone] EXIT 0 (advisory)')
}

// ── 2. Same shape WITH a backing component → rebuild pass reports, clone does NOT ──
{
  const { ret } = await runAudit({
    'app/components/Sidebar.tsx': SIDEBAR,
    'app/components/PropertyCard.tsx': CARD_COMPONENT,
    'app/pages/ListPage.tsx': LIST_PAGE,
    'app/pages/MapPage.tsx': MAP_PAGE,
  })
  expect((ret.findings || []).some((f) => f.name === 'PropertyCard'), '[backed] rebuild pass flags the copies against <PropertyCard>')
  expect((ret.cloneFindings || []).length === 0, '[backed] clone pass does NOT double-report a backed shape')
  expect(ret.code === 0, '[backed] EXIT 0')
}

// ── 3. Coincidentally similar but below minEvidence → NOT reported (precision) ──
{
  const SMALL_A = `
export function A() {
  return (<div className="row flex gap-2"><span className="dot">x</span></div>)
}
`
  const SMALL_B = `
export function B() {
  return (<div className="row flex gap-2"><span className="dot">y</span></div>)
}
`
  const { ret } = await runAudit({
    'app/components/Sidebar.tsx': SIDEBAR,
    'app/pages/A.tsx': SMALL_A,
    'app/pages/B.tsx': SMALL_B,
  })
  expect((ret.cloneFindings || []).length === 0, '[precision] tiny coincidental shapes below minEvidence are not clustered')
  expect(ret.code === 0, '[precision] EXIT 0')
}

// ── 4. A shape appearing 3× across 3 files → ONE cluster naming all three ──
{
  const { ret } = await runAudit({
    'app/components/Sidebar.tsx': SIDEBAR,
    'app/pages/ListPage.tsx': LIST_PAGE,
    'app/pages/MapPage.tsx': MAP_PAGE,
    'app/pages/GridPage.tsx': MAP_PAGE.replace('MapPage', 'GridPage').replace('map-page', 'grid-page').replace('map-canvas h-96 w-full rounded-lg bg-blue-50', 'grid-toolbar flex gap-3 py-2'),
  })
  const cf = (ret.cloneFindings || [])
  expect(cf.length === 1, '[3x] a single cluster, not N pairwise findings')
  expect(cf[0] && cf[0].size === 3, '[3x] the one cluster names all three occurrences')
  expect(ret.code === 0, '[3x] EXIT 0')
}

// ── 5. A broken/unparseable candidate file → reported skipped, not clustered (reuse #118) ──
{
  const { ret } = await runAudit({
    'app/components/Sidebar.tsx': SIDEBAR,
    'app/pages/ListPage.tsx': LIST_PAGE,
    'app/pages/MapPage.tsx': MAP_PAGE,
    'app/pages/Broken.tsx': BROKEN,
  })
  expect(ret.skipped?.byReason?.['parse-error'] >= 1, '[broken] broken candidate reported skipped with reason parse-error')
  expect(ret.skipped?.files?.some((s) => s.file === 'app/pages/Broken.tsx'), '[broken] the broken file path is named in the skip report')
  // still exactly the 2-copy cluster from the two well-formed pages — the broken file's
  // degraded AST was never clustered into a fabricated third copy.
  const cf = (ret.cloneFindings || [])
  expect(cf.length === 1 && cf[0].size === 2, '[broken] broken file is not clustered on a degraded AST')
  expect(ret.code === 0, '[broken] EXIT 0')
}

// ── 6. Diff-default: a clone only in UNCHANGED (committed) files → not on default, yes on --audit ──
// Real binary against a real git repo, in a scratch dir.
function git(cmd, cwd) { return execSync(cmd, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }) }
function runBin(args, cwd) {
  try { return { code: 0, stdout: execFileSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' }) } }
  catch (e) { return { code: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' } }
}
{
  const tmp = mk()
  w(tmp, 'ds-lint.config.json', cfgJson())
  w(tmp, 'app/tokens.css', ':root { --ink: 0 0% 0%; }\n')
  w(tmp, 'app/components/Sidebar.tsx', SIDEBAR)
  git('git init -q && git config maintenance.auto false && git config gc.auto 0', tmp)
  git('git config user.email test@example.com', tmp)
  git('git config user.name "Test"', tmp)
  git('git add -A', tmp)
  git('git commit -q -m base', tmp)

  // The report's EXACT scenario: two cloned card shapes across two page files, no backing
  // component, arriving as new/untracked files → a default (diff) run must catch them.
  w(tmp, 'app/pages/ListPage.tsx', LIST_PAGE)
  w(tmp, 'app/pages/MapPage.tsx', MAP_PAGE)
  const untracked = runBin(['similar'], tmp)
  expect(untracked.code === 0, '[diff] real `dna similar` exits 0 on the untracked clone')
  expect(/clone cluster/.test(untracked.stdout), '[diff] report repro: two untracked cloned cards are caught on a default run')

  // Now commit them — they become UNCHANGED. A default run must go quiet…
  git('git add -A', tmp)
  git('git commit -q -m pages', tmp)
  const committed = runBin(['similar'], tmp)
  expect(committed.code === 0, '[diff] exit 0 when nothing changed')
  expect(!/clone cluster/.test(committed.stdout), '[diff] a clone only in UNCHANGED files is NOT reported on a default run')

  // …but --audit still finds it.
  const audit = runBin(['similar', '--audit'], tmp)
  expect(audit.code === 0, '[audit] exit 0')
  expect(/clone cluster/.test(audit.stdout), '[audit] the same clone IS reported under --audit')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 7. EMPTY library + cloned shape → clone STILL reported (issue #143 revision) ──
// The bug: `runSimilar` early-returned "nothing to check" whenever the inventory library was
// empty, which gated the clone pass behind a library it does NOT need. Greenfield surfaces —
// an inventory dir with nothing structural enough to form a library — are exactly where the
// clone pass matters most. Here inventory.dirs is configured but the only "component" is too
// trivial to enter the library (empty `lib`), yet the two cloned cards MUST still be caught.
{
  const TRIVIAL = `
export function Spacer() {
  return <div className="spacer" />
}
`
  const { out, ret } = await runAudit({
    'app/components/Spacer.tsx': TRIVIAL, // too thin to form a library → lib is empty
    'app/pages/ListPage.tsx': LIST_PAGE,
    'app/pages/MapPage.tsx': MAP_PAGE,
  })
  expect(ret.status === 'findings', '[empty-lib clone] status is findings (not the old no-op early return)')
  const cf = (ret.cloneFindings || [])
  expect(cf.length === 1 && cf[0].size === 2, '[empty-lib clone] the cloned card is clustered across both pages with no library present')
  expect((ret.findings || []).length === 0, '[empty-lib clone] no rebuild finding (nothing in the library to rebuild against)')
  expect(/clone cluster/.test(out) && !/nothing to check/.test(out), '[empty-lib clone] reports the clone, does NOT say "nothing to check"')
  expect(ret.code === 0, '[empty-lib clone] EXIT 0 (advisory)')
}

// ── 8. EMPTY library + NO cloned shape → honest "nothing to check" no-op still fires ──
// The no-op must reflect "nothing to do at all," not merely "no library" — it may only fire
// once the clone pass has ALSO come up empty. Two unrelated, non-cloned page shapes here.
{
  const SOLO_A = `
export function AboutPage() {
  return (
    <main className="about-page">
      <section className="hero rounded-xl border p-6 shadow">
        <h1 className="hero-title text-3xl font-bold">About us</h1>
        <p className="hero-copy text-base text-gray-600 mt-2">We build things.</p>
        <button type="button" className="cta px-4 py-2 rounded bg-black text-white">Contact</button>
      </section>
    </main>
  )
}
`
  const SOLO_B = `
export function PricingPage() {
  return (
    <main className="pricing-page">
      <table className="rate-table w-full border-collapse text-sm">
        <thead className="table-head bg-gray-50"><tr><th className="px-3 py-2">Tier</th><th className="px-3 py-2">Price</th></tr></thead>
        <tbody><tr className="table-row"><td className="px-3 py-2">Basic</td><td className="px-3 py-2">$9</td></tr></tbody>
      </table>
    </main>
  )
}
`
  const TRIVIAL = `
export function Spacer() {
  return <div className="spacer" />
}
`
  const { out, ret } = await runAudit({
    'app/components/Spacer.tsx': TRIVIAL, // empty library again
    'app/pages/AboutPage.tsx': SOLO_A,
    'app/pages/PricingPage.tsx': SOLO_B,
  })
  expect(ret.status === 'no-op', '[empty-lib nothing] genuine empty-library-and-no-clone is a no-op')
  expect((ret.cloneFindings || []).length === 0, '[empty-lib nothing] no clone cluster fabricated from unrelated shapes')
  expect(/nothing to check/.test(out), '[empty-lib nothing] honest "nothing to check" message still fires')
  expect(ret.code === 0, '[empty-lib nothing] EXIT 0')
}

console.log(failures ? `\n✗ similar-clone-detection: ${failures} failure(s)\n` : '\n✓ similar-clone-detection: all checks passed\n')
process.exit(failures ? 1 : 0)
