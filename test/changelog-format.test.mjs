#!/usr/bin/env node
/**
 * Issue #355 — package metadata: the CHANGELOG ships, names its dates honestly, and the
 * package names its licensor.
 *   A. `package.json`: `CHANGELOG.md` is in `files`; `author` is "Deep Adalja" with no email
 *      (the LICENSE's licensor).
 *   B. CHANGELOG headings (no network): every `## X.Y.Z — …` heading is one of
 *        `YYYY-MM-DD`                      the npm publish date, UTC
 *        `YYYY-MM-DD (not published)`      never put on npm: the merge date, marked
 *        `YYYY-MM-DD (not published yet)`  the version being prepared, merged but not on npm
 *        `not published`                   what `scripts/bump-version.mjs` writes
 *      the versions are strictly descending with none repeated, the version in package.json
 *      has a heading, and 0.2.5 (published, never given an entry) has one.
 *      The date line under the title is there.
 *   C. `scripts/bump-version.mjs` writes the `not published` form, below the date line and
 *      above the previous entry, and the result still passes B. (Run on a COPY of the
 *      package files in a scratch directory.)
 *   D. the 0.1.0 entry says "a private consumer's" frontend harness. The consumer's name is
 *      never written here; `npm run check:generic` guards the source tree against it.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nchangelog-format (issue #355) — CHANGELOG ships, dated by npm, author is the licensor')

const pkg = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8'))
const HEADING = /^## (\d+)\.(\d+)\.(\d+) — (\d{4}-\d{2}-\d{2}(?: \(not published(?: yet)?\))?|not published(?: yet)?)$/
const DATES_LINE = /^Dates are npm publish dates \(UTC\) for `@calibrate-ds\/dna`\./

// ── A. package.json ──
expect(pkg.files.includes('CHANGELOG.md'), '[files] CHANGELOG.md is in package.json "files"')
expect(pkg.author === 'Deep Adalja', '[author] package.json author is "Deep Adalja" (no email)', () => JSON.stringify(pkg.author))
expect(!/@|<|>/.test(pkg.author), '[author] ...and carries no email address')
expect(/^Copyright 2026 Deep Adalja/m.test(fs.readFileSync(path.join(PKG, 'LICENSE'), 'utf8')), '[author] ...which is the LICENSE\'s licensor')

// ── B. the headings ──
function headingProblems(text, version) {
  const problems = []
  const lines = text.split('\n')
  if (lines[0] !== '# Changelog') problems.push('does not start with "# Changelog"')
  if (!DATES_LINE.test(lines[2] ?? '')) problems.push('no "Dates are npm publish dates (UTC)" line under the title')
  const seen = []
  for (const line of lines) {
    if (!/^## \d/.test(line)) continue
    const m = HEADING.exec(line)
    if (!m) { problems.push(`heading not in the agreed format: ${JSON.stringify(line)}`); continue }
    const v = [Number(m[1]), Number(m[2]), Number(m[3])]
    const prev = seen[seen.length - 1]
    if (prev && !(prev[0] > v[0] || (prev[0] === v[0] && (prev[1] > v[1] || (prev[1] === v[1] && prev[2] > v[2]))))) problems.push(`${v.join('.')} is not below ${prev.join('.')} (descending, no repeats)`)
    seen.push(v)
  }
  const has = (x) => seen.some((v) => v.join('.') === x)
  if (version && !has(version)) problems.push(`no heading for the package version ${version}`)
  return problems
}
const changelog = fs.readFileSync(path.join(PKG, 'CHANGELOG.md'), 'utf8')
const problems = headingProblems(changelog, pkg.version)
expect(problems.length === 0, '[headings] every heading is a date, "(not published)", or "not published"; descending; has the package version', () => problems.join('; '))
expect(/^## 0\.2\.5 — 2026-08-12$/m.test(changelog), '[headings] 0.2.5 has a heading')
expect(headingProblems(changelog.replace('## 0.2.3 — 2026-08-12', '## 0.2.3 — 12 Aug 2026'), pkg.version).length > 0, '[headings] (checker) a heading in another date format is caught')
expect(headingProblems(changelog.replace(/^Dates are npm publish dates.*\n\n/m, ''), pkg.version).length > 0, '[headings] (checker) a missing date line is caught')
expect(headingProblems(changelog.replace('## 0.2.19 — 2026-10-07', '## 0.2.20 — 2026-10-09'), pkg.version).length > 0, '[headings] (checker) a repeated version is caught')

// ── C. bump-version writes the "not published" form ──
{
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-bump-'))
  try {
    fs.mkdirSync(path.join(scratch, 'scripts'))
    fs.copyFileSync(path.join(PKG, 'scripts', 'bump-version.mjs'), path.join(scratch, 'scripts', 'bump-version.mjs'))
    fs.copyFileSync(path.join(PKG, 'package.json'), path.join(scratch, 'package.json'))
    fs.copyFileSync(path.join(PKG, 'CHANGELOG.md'), path.join(scratch, 'CHANGELOG.md'))
    const next = `${pkg.version.split('.').slice(0, 2).join('.')}.${Number(pkg.version.split('.')[2]) + 1}`
    const r = spawnSync(process.execPath, [path.join(scratch, 'scripts', 'bump-version.mjs'), next, '--note', 'a note', '--yes'], { encoding: 'utf8', cwd: scratch })
    const after = fs.readFileSync(path.join(scratch, 'CHANGELOG.md'), 'utf8')
    const lines = after.split('\n')
    expect(r.status === 0 && lines[4] === `## ${next} — not published`, `[bump] the new entry's heading is "## ${next} — not published", below the date line`, () => `${r.status} ${r.stderr} ${lines.slice(0, 6).join(' | ')}`)
    expect(lines[2].startsWith('Dates are npm publish dates') && after.includes(`## ${pkg.version} — `) && after.indexOf(`## ${next} —`) < after.indexOf(`## ${pkg.version} —`), '[bump] ...above the previous entry, the date line kept')
    const p2 = headingProblems(after, next)
    expect(p2.length === 0, '[bump] ...and the CHANGELOG still passes the heading check', () => p2.join('; '))
  } finally { fs.rmSync(scratch, { recursive: true, force: true }) }
}

// ── D. the shipped CHANGELOG's 0.1.0 entry says "a private consumer's" ──
expect(/Initial extraction from a private consumer's frontend harness, as `ptb-dna`\./.test(changelog), '[0.1.0] the entry says "extracted from a private consumer\'s frontend harness"')

if (failures) { console.log(`\n✗ changelog-format: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ changelog-format: all checks passed')
