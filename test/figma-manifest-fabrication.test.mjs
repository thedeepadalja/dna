#!/usr/bin/env node
/**
 * Issue #117 — two confirmed bugs in figma/manifest.mjs.
 *
 * Bug 1 (fabrication): `runCheckManifest`'s `builtSections()` used to regex-scan the
 * raw page source text for `data-section="…"`, with no awareness of JS/JSX comments —
 * a commented-out, dead marker (`{/* <div data-section="footer">...</div> *\/}`) got
 * harvested as if it were live structure. The issue's original text speculated a fix
 * via render/rendered.mjs's Puppeteer/headless-Chrome infrastructure — corrected in a
 * follow-up comment: this module's own doc comment says the check is deliberately
 * based on the page's SOURCE declaration order, not rendered output, so render.mjs is
 * NOT touched. Fixed instead by parsing the page with the TypeScript compiler (same
 * infra as core/resolvers.mjs/core/inventory.mjs/core/similar.mjs) and walking real JSX
 * attribute AST nodes named `data-section` — a comment's text never becomes a real JSX
 * attribute node. Since this now goes through a real TS parse, the same
 * `parseDiagnostics` check used in #105/#111/#118 applies: a page that fails to parse
 * is reported with a `parse-error` reason, not silently treated as zero sections.
 *
 * Bug 2 (omission): `runGenManifest` sorted frame-dump children by
 * `.sort((a, b) => a.y - b.y)` with no validation that `y` is present/numeric — a NaN
 * comparator result effectively no-ops for that pair, silently producing a wrong-order
 * manifest with no error signal, `dna gen-manifest` reporting success regardless. Fixed
 * by validating every child has a numeric `y` before sorting; a missing/non-numeric `y`
 * fails the whole screen loudly (`invalid-frame-data`) rather than silently including
 * the child in a wrong-order manifest — this package's convention is to never let a
 * structural defect through as if nothing happened.
 *
 * All fixtures are run against the REAL binaries (`bin/dna.mjs check --only=manifest`
 * and `bin/dna.mjs gen-manifest`), not just the internal functions.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

function runBin(args, cwd) {
  try {
    const out = execFileSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' })
    return { code: 0, stdout: out, stderr: '' }
  } catch (e) {
    return { code: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }
  }
}

function mktmp(name) { return fs.mkdtempSync(path.join(os.tmpdir(), `dna-manifest-${name}-`)) }

console.log('\nfigma-manifest-fabrication (issue #117) — commented-out data-section markers are never fabricated as real structure; malformed frame-dump y is never silently mis-sorted')

// ── Bug 1a: a data-section marker inside a JS/JSX comment → excluded ─────────────────
{
  const tmp = mktmp('commented')
  fs.writeFileSync(path.join(tmp, 'manifest.config.json'), JSON.stringify({ manifestDir: 'manifests', cacheDir: '.dna/figma' }))
  fs.mkdirSync(path.join(tmp, 'manifests'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'manifests', 'home.json'), JSON.stringify({ screen: 'home', figma: 'x', page: 'pages/Home.tsx', sections: ['hero'] }))
  fs.mkdirSync(path.join(tmp, 'pages'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'pages', 'Home.tsx'), `
export function Home() {
  return (
    <div>
      <div data-section="hero">Hero</div>
      {/* <div data-section="footer">dead code, not live structure</div> */}
    </div>
  )
}
`)
  const r = runBin(['check', '--only=manifest'], tmp)
  expect(r.code === 0, `[commented] exits clean, no fabricated 'footer' section (code=${r.code})\n${r.stdout}${r.stderr}`)
  expect(!/footer/.test(r.stdout), `[commented] 'footer' never appears in output\n${r.stdout}`)
  expect(/hero/.test(r.stdout), '[commented] real "hero" section still detected')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── Bug 1b: a real, live data-section marker → still detected (regression) ───────────
{
  const tmp = mktmp('live')
  fs.writeFileSync(path.join(tmp, 'manifest.config.json'), JSON.stringify({ manifestDir: 'manifests', cacheDir: '.dna/figma' }))
  fs.mkdirSync(path.join(tmp, 'manifests'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'manifests', 'home.json'), JSON.stringify({ screen: 'home', figma: 'x', page: 'pages/Home.tsx', sections: ['hero', 'footer'] }))
  fs.mkdirSync(path.join(tmp, 'pages'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'pages', 'Home.tsx'), `
export function Home() {
  return (
    <div>
      <div data-section="hero">Hero</div>
      <div data-section="footer">Footer</div>
    </div>
  )
}
`)
  const r = runBin(['check', '--only=manifest'], tmp)
  expect(r.code === 0, `[live] exits clean when both real markers present in order (code=${r.code})\n${r.stdout}${r.stderr}`)
  expect(/hero/.test(r.stdout) && /footer/.test(r.stdout), '[live] both real sections detected')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── Bug 1c: a page that fails to parse → reported with parse-error, not empty/wrong ──
{
  const tmp = mktmp('parse-error')
  fs.writeFileSync(path.join(tmp, 'manifest.config.json'), JSON.stringify({ manifestDir: 'manifests', cacheDir: '.dna/figma' }))
  fs.mkdirSync(path.join(tmp, 'manifests'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'manifests', 'home.json'), JSON.stringify({ screen: 'home', figma: 'x', page: 'pages/Home.tsx', sections: ['hero'] }))
  fs.mkdirSync(path.join(tmp, 'pages'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'pages', 'Home.tsx'), `
export function Home() {
  const x = ;
  return <div data-section="hero">Hero</div>
}
`)
  const r = runBin(['check', '--only=manifest'], tmp)
  expect(r.code === 1, `[parse-error] exits non-zero, never silently empty/wrong (code=${r.code})`)
  expect(/parse-error|failed to parse/i.test(r.stdout), `[parse-error] reported as a parse failure, not silently\n${r.stdout}`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── Bug 2a: a frame-dump child missing `y` → reported, never silently included ───────
{
  const tmp = mktmp('missing-y')
  fs.writeFileSync(path.join(tmp, 'manifest.config.json'), JSON.stringify({ manifestDir: 'manifests', cacheDir: '.dna/figma', screens: { home: { figma: 'x', page: 'pages/Home.tsx' } } }))
  fs.mkdirSync(path.join(tmp, '.dna', 'figma'), { recursive: true })
  fs.writeFileSync(path.join(tmp, '.dna', 'figma', 'home.figma.json'), JSON.stringify([
    { name: 'Sec-Hero', y: 0 },
    { name: 'Sec-Footer' }, // missing y
  ]))
  const r = runBin(['gen-manifest', 'home'], tmp)
  expect(r.code === 1, `[missing-y] exits non-zero (code=${r.code})`)
  expect(/invalid-frame-data/.test(r.stdout + r.stderr), `[missing-y] reported via invalid-frame-data reason\n${r.stdout}${r.stderr}`)
  expect(!fs.existsSync(path.join(tmp, 'manifests', 'home.json')), '[missing-y] no manifest written — never a silent wrong-order result')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── Bug 2b: a frame-dump child with a non-numeric `y` (string) → same treatment ──────
{
  const tmp = mktmp('nonnumeric-y')
  fs.writeFileSync(path.join(tmp, 'manifest.config.json'), JSON.stringify({ manifestDir: 'manifests', cacheDir: '.dna/figma', screens: { home: { figma: 'x', page: 'pages/Home.tsx' } } }))
  fs.mkdirSync(path.join(tmp, '.dna', 'figma'), { recursive: true })
  fs.writeFileSync(path.join(tmp, '.dna', 'figma', 'home.figma.json'), JSON.stringify([
    { name: 'Sec-Hero', y: 0 },
    { name: 'Sec-Footer', y: 'not-a-number' },
  ]))
  const r = runBin(['gen-manifest', 'home'], tmp)
  expect(r.code === 1, `[nonnumeric-y] exits non-zero (code=${r.code})`)
  expect(/invalid-frame-data/.test(r.stdout + r.stderr), `[nonnumeric-y] reported via invalid-frame-data reason\n${r.stdout}${r.stderr}`)
  expect(!fs.existsSync(path.join(tmp, 'manifests', 'home.json')), '[nonnumeric-y] no manifest written — never a silent wrong-order result')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── Bug 2c: all children have valid numeric `y` → unchanged output (regression) ──────
{
  const tmp = mktmp('valid-y')
  fs.writeFileSync(path.join(tmp, 'manifest.config.json'), JSON.stringify({ manifestDir: 'manifests', cacheDir: '.dna/figma', screens: { home: { figma: 'x', page: 'pages/Home.tsx' } } }))
  fs.mkdirSync(path.join(tmp, '.dna', 'figma'), { recursive: true })
  fs.writeFileSync(path.join(tmp, '.dna', 'figma', 'home.figma.json'), JSON.stringify([
    { name: 'Sec-Footer', y: 400 },
    { name: 'Sec-Hero', y: 0 },
    { name: 'Sec-Body', y: 120 },
  ]))
  const r = runBin(['gen-manifest', 'home'], tmp)
  expect(r.code === 0, `[valid-y] exits clean (code=${r.code})\n${r.stdout}${r.stderr}`)
  const written = JSON.parse(fs.readFileSync(path.join(tmp, 'manifests', 'home.json'), 'utf8'))
  expect(JSON.stringify(written.sections) === JSON.stringify(['hero', 'body', 'footer']), `[valid-y] sections in correct y-order (got ${JSON.stringify(written.sections)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ figma-manifest-fabrication: ${failures} failure(s)\n` : '\n✓ figma-manifest-fabrication: all checks passed\n')
process.exit(failures ? 1 : 0)
