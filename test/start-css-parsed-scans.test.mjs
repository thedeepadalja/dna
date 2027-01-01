#!/usr/bin/env node
/**
 * Issue #238 — four `.css` scans in `dna start` and the token model still ran a regex
 * over raw file text after #234 (kept then for byte-identity): the font-size usage
 * count, token-source discovery, the `var(--x)` consumption scan, and `model.varDefs`.
 * A regex over raw text cannot tell a declaration from a comment or a quoted string, so
 * `/* .legacy { font-size: 99px } *\/` became a `step-99` type entry and a commented-out
 * `--old: …` became a declared palette entry. CLAUDE.md: "structured source is read
 * through its parser" and "information must never be invented". Every one of these scans
 * now reads parsed declarations (`parseStylesheet` + `walkDecls`).
 *
 *   1. font-size text in a comment or a quoted string is not usage; a real declaration
 *      (including a `--h1-font-size` custom property, as before) still is;
 *   2. `--token: value` text in a comment or a string is not a declared custom property
 *      (`model.varDefs`, the palette) and does not make a file a token source;
 *   3. `var(--x)` text in a comment or a string is not consumption (tier inference);
 *   4. `--force` over an identity that holds a comment-derived palette entry names the
 *      removed entry in the identity diff;
 *   5. a `.css` file the parser rejects is ONE named `parse-error` skip, however many
 *      scans reach it, and contributes nothing.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { computeIdentity, runStart } from '../core/index.mjs'
import { buildModel } from '../core/model.mjs'

async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nstart-css-parsed-scans (issue #238) — .css usage and token scans read parsed declarations')

function project(name, files, config) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-css-parsed-${name}-`))
  if (config) fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify(config))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
    fs.writeFileSync(path.join(tmp, f), c)
  }
  return tmp
}
const typePx = (r) => new Set((r.structured?.typeScale || []).map((t) => t.px))
const paletteOf = (r) => new Map((r.structured?.palette || []).map((p) => [p.name, p]))
const skipsOf = (r, reason) => (r.skipped?.files || []).filter((s) => s.reason === reason)

// ── 1. font-size usage count ──
{
  const tmp = project('fontsize', {
    'components/a.css': [
      '/* .legacy { font-size: 99px } */ .a { font-size: 16px; }',
      '.b { content: "font-size: 77px"; }',
      '.c { background: url("data:image/svg+xml,<svg style=\'font-size:55px\'/>"); }',
      '.d { --h1-font-size: 2rem; }',
    ].join('\n') + '\n',
  })
  const r = await computeIdentity({ root: tmp })
  const px = typePx(r)
  expect(px.has(16), `[font-size] a real declaration is usage (got ${JSON.stringify([...px])})`)
  expect(px.has(32), `[font-size] a --*-font-size custom property still counts, as before (got ${JSON.stringify([...px])})`)
  expect(!px.has(99), `[font-size] a commented-out declaration is not usage (got ${JSON.stringify([...px])})`)
  expect(!px.has(77), `[font-size] font-size text inside a quoted string is not usage (got ${JSON.stringify([...px])})`)
  expect(!px.has(55), `[font-size] font-size text inside a url() is not usage (got ${JSON.stringify([...px])})`)
}

// ── 2. --token: value — model.varDefs, palette, token-source discovery ──
{
  const files = {
    'styles/tokens.css': ':root {\n  --brand: #0a66c2;\n  /* --old-brand: #ff0000; */\n}\n.x { content: "--quoted: #00ff00"; }\n',
    // a stylesheet whose ONLY `--x:` text is in a comment and a string — not a token source
    'styles/notes.css': '/* --retired: #123456; */\n.n { content: "--fake: 1px"; color: #222222; }\n',
  }
  const tmp = project('tokens', files)
  const model = await buildModel({ tokenSources: ['styles/tokens.css'] }, tmp)
  expect(model.varDefs.has('brand'), `[varDefs] a real custom property is declared (got ${JSON.stringify([...model.varDefs])})`)
  expect(!model.varDefs.has('old-brand'), `[varDefs] a commented-out custom property is not declared (got ${JSON.stringify([...model.varDefs])})`)
  expect(!model.varDefs.has('quoted'), `[varDefs] --x: text in a quoted string is not declared (got ${JSON.stringify([...model.varDefs])})`)

  const r = await computeIdentity({ root: tmp })
  const pal = paletteOf(r)
  expect(pal.has('brand'), `[palette] the real token is a declared entry (got ${JSON.stringify([...pal.keys()])})`)
  for (const n of ['old-brand', 'quoted', 'retired', 'fake'])
    expect(!pal.has(n), `[palette] no entry for "${n}", which only appears in a comment or a string (got ${JSON.stringify([...pal.keys()])})`)
  const sources = r.starterConfig?.tokenSources || []
  expect(sources.includes('styles/tokens.css'), `[token source] a file with a real declaration is a token source (got ${JSON.stringify(sources)})`)
  expect(!sources.includes('styles/notes.css'), `[token source] a file whose --x: text is only in a comment/string is not a token source (got ${JSON.stringify(sources)})`)
}

// ── 3. var(--x) consumption (tier inference for role-prefixed literals) ──
{
  const tokens = ':root {\n  --text-ink: #111111;\n  --text-ghost: #eeeeee;\n}\n'
  const tmp = project('consume', {
    'styles/tokens.css': tokens,
    'components/a.css': [
      '.a { color: var(--text-ink); }',
      '/* .old { color: var(--text-ghost); } */',
      '.b { content: "var(--text-ghost)"; }',
      '.c { background: url("var(--text-ghost)"); }',
    ].join('\n') + '\n',
  }, { includePaths: ['components'], tokenSources: ['styles/**/*.css'] })
  const r = await computeIdentity({ root: tmp })
  const pal = paletteOf(r)
  expect(pal.get('text-ink')?.tier === 'semantic', `[consumption] var() in a real declaration is consumption → tier semantic (got ${JSON.stringify(pal.get('text-ink'))})`)
  expect(pal.has('text-ghost') && !pal.get('text-ghost').tier, `[consumption] var() only in a comment, string or url() is not consumption → no tier (got ${JSON.stringify(pal.get('text-ghost'))})`)
}

// ── 4. --force names a removed comment-derived entry ──
{
  const tmp = project('force', {
    'styles/tokens.css': ':root {\n  --brand: #0a66c2;\n  /* --old-brand: #ff0000; */\n}\n',
    'components/a.css': '.a { color: var(--brand); }\n',
  }, { includePaths: ['components'], tokenSources: ['styles/**/*.css'] })
  await capture(() => runStart({ root: tmp }))
  // The identity a pre-#238 `dna start` wrote for this project: the commented-out
  // declaration was a declared palette entry with a self-referential value.
  const idPath = path.join(tmp, '.dna/identity.yaml')
  const prior = fs.readFileSync(idPath, 'utf8')
  const brandLine = prior.split('\n').find((l) => /^ {2}brand: /.test(l))
  expect(!!brandLine, '[force] setup: the fresh identity has the real brand entry')
  fs.writeFileSync(idPath, prior.replace(brandLine, `${brandLine}\n  old-brand: { value: "var(--old-brand)", from: code, at: 2026-01-01 }   # declared`))
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  const counted = /palette: 0 added, 1 removed/.test(out)
  const named = /^\s+- old-brand: var\(--old-brand\)/m.test(out)
  expect(counted, '[force] the identity diff counts the removed palette entry')
  expect(named, '[force] the identity diff names the removed entry')
  if (!counted || !named) console.log(out)
  const after = fs.readFileSync(idPath, 'utf8')
  expect(!/old-brand/.test(after), '[force] the rewritten identity no longer holds the comment-derived entry')
}

// ── 5. an unparseable .css file: one named parse-error skip, no data ──
{
  const tmp = project('broken', {
    'styles/tokens.css': ':root { --brand: #0a66c2; }\n',
    'components/ok.css': '.a { font-size: 16px; color: var(--brand); }\n',
    'components/broken.css': '.b { font-size: 41px; color: var(--brand);\n',
  })
  const r = await computeIdentity({ root: tmp })
  const pe = skipsOf(r, 'parse-error')
  expect(pe.length === 1 && pe[0].file === path.join('components', 'broken.css'), `[parse-error] the unparseable file is one named parse-error skip (got ${JSON.stringify(r.skipped)})`)
  expect(!typePx(r).has(41), `[parse-error] nothing from the unparseable file reaches the identity (got ${JSON.stringify([...typePx(r)])})`)
  expect(typePx(r).has(16), '[parse-error] the parseable files are still read')
  // the token model names a token source it cannot parse to its caller, and takes nothing from it
  fs.writeFileSync(path.join(tmp, 'styles/broken-tokens.css'), ':root { --lost: #ff0000;\n')
  const reported = []
  const model = await buildModel({ tokenSources: ['styles/*.css'] }, tmp, { onParseError: (f) => reported.push(path.relative(tmp, f)) })
  expect(reported.length === 1 && reported[0] === path.join('styles', 'broken-tokens.css'), `[parse-error] buildModel reports the unparseable token source (got ${JSON.stringify(reported)})`)
  expect(!model.varDefs.has('lost') && model.varDefs.has('brand'), `[parse-error] buildModel takes no names from it (got ${JSON.stringify([...model.varDefs])})`)
}

if (failures) { console.log(`\n✗ start-css-parsed-scans: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ start-css-parsed-scans: all checks passed')
