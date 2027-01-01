#!/usr/bin/env node
/**
 * Issue #411 (part 1) — a change in an entry's REVIEW STATE is an annotation change, not a
 * "review count re-derived". `dna start --force` printed `identity unchanged (2 review counts
 * re-derived)` over a file whose entries had moved from declared to needing review, or had
 * their REVIEW note put back. Now each such entry is an annotation change in its axis line,
 * with one `~` line, and the run is not "identity unchanged".
 *
 *   [fonts]      the issue's repro 1: the custom property moves, declared and REVIEW flip
 *   [families]   repro 2: bare `- white` / `- blue` get their REVIEW notes back
 *   [count]      a change in the `seen N×` count alone is still a re-derived count
 *   [fixed]      a second --force over either prints `identity unchanged` exactly as before
 *   [count-review] values cut to one use: REVIEW named, count re-derived
 *   [axes]       every axis that carries a REVIEW note: palette, type, radius, spacingObserved,
 *                fontSizeObserved, families, fonts, radiusIdioms — added, removed, declared <-> seen,
 *                decided; and a count moving REVIEW with it stays a count
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { identityDiff, formatIdentityDiff } from '../core/start.mjs'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = (v) => JSON.stringify(v)
console.log('\nreview-state-diff (issue #411) — a review-state change is an annotation change, not a re-derived count')

const tmps = []
const w = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
function project(name, files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-review-state-${name}-`)))
  tmps.push(root)
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['ui/tokens.css'] }))
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  return root
}
const dna = (root, args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: root, encoding: 'utf8' })
  return { out: r.stdout + r.stderr, code: r.status }
}
const idText = (root) => fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8')
const headline = (out) => out.split('\n').filter((l) => /identity (unchanged|rewritten|diff)/.test(l))
const tildes = (out) => out.split('\n').filter((l) => /^ {6}~ /.test(l)).map((l) => l.replace(/ — line \d+ on disk$/, ''))

// ── [fonts] ───────────────────────────────────────────────────────────────────────────────
{
  const root = project('fonts', {
    'ui/tokens.css': ':root{--font-sans: Inter, sans-serif}\n',
    'ui/a.css': '.a{font-family: var(--font-sans); padding:8px}\n.b{font-family: Roboto, sans-serif}\n.c{font-family: Inter, sans-serif}\n',
  })
  dna(root, ['start', '--yes'])
  expect(/inter: .*# declared · seen 2×/.test(idText(root)) && /roboto: .*# seen 1× in usage — REVIEW: keep or drop/.test(idText(root)), '[fonts] setup: inter declared, roboto REVIEW')
  w(root, 'ui/tokens.css', ':root{--font-sans: Roboto, sans-serif}\n')
  const { out } = dna(root, ['start', '--force'])
  expect(J(tildes(out)) === J(['      ~ inter: declared → seen in usage, REVIEW (a font family used in code and declared nowhere)', '      ~ roboto: seen in usage, REVIEW → declared']), `[fonts] both entries' change is named (got ${J(tildes(out))})`)
  expect(/fonts: 0 added, 0 removed, 0 value changed, 0 value reformatted, 0 provenance changed, 2 annotation changed/.test(out), '[fonts] and counted in the axis line')
  expect(!/identity unchanged/.test(out) && !/review counts? re-derived/.test(out), `[fonts] the run is not "identity unchanged" and counts nothing as re-derived (got ${J(headline(out))})`)
  expect(/identity unchanged — this re-extraction reproduced/.test(dna(root, ['start', '--force']).out), '[fixed] a second --force prints `identity unchanged`')
}

// ── [families] ────────────────────────────────────────────────────────────────────────────
{
  const root = project('families', { 'ui/A.tsx': 'export const A = () => <div className="bg-slate-100 text-white bg-blue-200 p-2" />\n' })
  dna(root, ['start', '--yes'])
  fs.writeFileSync(path.join(root, '.dna/identity.yaml'), idText(root).replace(/ {4}- white\s+#.*\n/, '    - white\n').replace(/ {4}- blue\s+#.*\n/, '    - blue\n'))
  const { out } = dna(root, ['start', '--force'])
  expect(J(tildes(out)) === J(['      ~ white: REVIEW note added (a Tailwind colour family the config does not list)', '      ~ blue: REVIEW note added (a Tailwind colour family the config does not list)']), `[families] the two families' added REVIEW notes are named (got ${J(tildes(out))})`)
  expect(/families: 0 added, 0 removed, 0 value changed, 0 value reformatted, 0 provenance changed, 2 annotation changed/.test(out) && !/identity unchanged/.test(out), '[families] counted in the axis line; not "identity unchanged"')
  expect(/identity unchanged — this re-extraction reproduced/.test(dna(root, ['start', '--force']).out), '[fixed] a second --force prints `identity unchanged`')
}

// ── [count] ───────────────────────────────────────────────────────────────────────────────
{
  const root = project('count', {
    'ui/tokens.css': ':root{--font-sans: Inter, sans-serif}\n',
    'ui/a.css': '.a{font-family: var(--font-sans)}\n.b{font-family: Roboto, sans-serif}\n.c{font-family: Inter, sans-serif}\n',
  })
  dna(root, ['start', '--yes'])
  w(root, 'ui/d.css', '.d{font-family: Inter, sans-serif}\n')
  const { out } = dna(root, ['start', '--force'])
  expect(/identity unchanged \(1 review count re-derived\)/.test(out) && tildes(out).length === 0, `[count] a count moving alone is still "N review counts re-derived" (got ${J(headline(out))})`)
}

// ── [count-review] values cut to a single use: the count is re-derived, REVIEW is named
{
  const root = project('cut', { 'ui/a.css': '.a{font-size:16px}.a2{font-size:16px}.b{margin:13px}.b2{margin:13px}.c{padding:8px}.c2{padding:8px}\n' })
  dna(root, ['start', '--yes'])
  w(root, 'ui/a.css', '.a{font-size:16px}.b{margin:13px}.c{padding:8px}\n')
  const { out } = dna(root, ['start', '--force'])
  expect(/^ {6}~ step-16: REVIEW note added/m.test(out) && !/identity unchanged/.test(out) && /review counts? re-derived/.test(out), `[count-review] a REVIEW note gained as the count falls is named, and the count is still re-derived (got ${J(tildes(out))} / ${J(headline(out))})`)
}

// ── [axes] the differ on every axis that carries a REVIEW note ───────────────────────────
{
  const head = '# .dna/identity.yaml — generated by `dna start` on 2026-01-15\n'
  const prov = (v) => `{ value: "${v}", from: code, at: 2026-01-15 }`
  // [axis, before note, after note, expected line] on the entry `x`
  const E = {
    palette: (note) => `palette:\n  x: ${prov('#111111')}   # ${note}\n`,
    type: (note) => `scales:\n  type:\n    x: ${prov('16')}   # ${note}\n`,
    radius: (note) => `scales:\n  radius:\n    x: ${prov('8')}   # ${note}\n`,
    spacingObserved: (note) => `scales:\n  spacingObserved:\n    x: ${prov('13')}   # ${note}\n`,
    fontSizeObserved: (note) => `scales:\n  fontSizeObserved:\n    x: ${prov('15')}   # ${note}\n`,
    fonts: (note) => `fonts:\n  x: ${prov('Alpha')}   # ${note}\n`,
    families: (note) => `families:\n  allowed:\n    - x${note ? `   # ${note}` : ''}\n`,
    radiusIdioms: (note) => `scales:\n  radiusIdioms:\n    - x${note ? `   # ${note}` : ''}\n`,
  }
  const R = { palette: 'REVIEW: token or delete', type: 'REVIEW: delete if outlier, keep if real step', radius: 'REVIEW: delete if outlier, keep if real step', spacingObserved: 'REVIEW: delete if outlier, keep if real step', fontSizeObserved: 'REVIEW: delete if outlier, keep if real step', fonts: 'REVIEW: keep or drop', families: 'REVIEW: keep or drop', radiusIdioms: 'REVIEW: delete if outlier, keep if real idiom' }
  const seen = (axis) => (axis === 'radiusIdioms' ? 'seen once' : axis === 'palette' ? 'seen 3× in usage, declared nowhere' : axis === 'fonts' || axis === 'families' ? 'seen 3× in usage' : 'seen 3×')
  const review = (axis) => `${seen(axis)} — ${R[axis]}`
  const diffOf = (axis, a, b) => {
    const d = identityDiff(head + E[axis](a), head + E[axis](b))
    return { items: d.axes[axis].annotationChanged.filter((c) => c.kind === 'review'), changed: d.changed, lines: formatIdentityDiff(d).filter((l) => /^ {6}~ /.test(l)) }
  }
  for (const axis of Object.keys(E)) {
    const added = diffOf(axis, seen(axis), review(axis).replace(/seen 3×/, 'seen 3×'))
    // a REVIEW note appearing beside an unchanged count
    expect(added.items.length === 1 && /^ {6}~ x: REVIEW note added/.test(added.lines[0]), `[axes] ${axis}: a REVIEW note added is named (got ${J(added.lines)})`)
    const removed = diffOf(axis, review(axis), seen(axis))
    expect(removed.items.length === 1 && /^ {6}~ x: REVIEW note removed/.test(removed.lines[0]), `[axes] ${axis}: a REVIEW note removed is named (got ${J(removed.lines)})`)
    // the count alone
    if (axis !== 'radiusIdioms') {
      const counted = diffOf(axis, seen(axis), seen(axis).replace('3×', '4×'))
      expect(!counted.changed, `[axes] ${axis}: a count alone is not a change the diff names`)
    }
    // a count that moves REVIEW with it (a step now seen once) is named: the REVIEW note changed
    if (axis !== 'radiusIdioms') {
      const both = diffOf(axis, seen(axis), review(axis).replace('3×', '1×'))
      expect(both.items.length === 1 && /^ {6}~ x: REVIEW note added/.test(both.lines[0]), `[axes] ${axis}: a REVIEW note added is named even when the count moved with it (got ${J(both.lines)})`)
    }
    // a decision made
    const decided = diffOf(axis, review(axis), `${seen(axis)} — decided by ds-lint-ignore: "why"`)
    expect(decided.items.length === 1 && /^ {6}~ x: REVIEW → decided by a ds-lint-ignore/.test(decided.lines[0]), `[axes] ${axis}: REVIEW replaced by a decision is named (got ${J(decided.lines)})`)
  }
  for (const axis of ['palette', 'fonts']) {
    const flip = diffOf(axis, 'declared', review(axis))
    expect(flip.items.length === 1 && /^ {6}~ x: declared → seen in usage, REVIEW/.test(flip.lines[0]), `[axes] ${axis}: declared → seen in usage, REVIEW is named (got ${J(flip.lines)})`)
    const back = diffOf(axis, review(axis), 'declared')
    expect(back.items.length === 1 && /^ {6}~ x: seen in usage, REVIEW → declared/.test(back.lines[0]), `[axes] ${axis}: seen in usage, REVIEW → declared is named (got ${J(back.lines)})`)
  }
  // a hand-written note is never read as a review state
  const hand = identityDiff(head + E.palette('keep this · declared'), head + E.palette('keep this · declared'))
  expect(!hand.changed, '[axes] identical text, hand note beside the generated one: no change')
}

// ── [mcp] the dna_start_preview description names the new item kind
expect(/kind: "review"[^\n]*`from`, `to`, `text`, `rule`/.test(fs.readFileSync(path.join(path.dirname(DNA_BIN), '../mcp/tools/start-tools.mjs'), 'utf8')), '[mcp] dna_start_preview documents the `kind: "review"` annotationChanged items')

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `\n✗ review-state-diff: ${failures} failure(s).` : '\n✓ review-state-diff: all checks pass.')
process.exit(failures ? 1 : 0)
