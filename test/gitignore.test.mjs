#!/usr/bin/env node
/**
 * Issue #93 — `dna start` writes/appends a `.gitignore` covering exactly the two
 * local-only `.dna/*` files (`log.jsonl`, `state.json`), never the whole `.dna/`
 * directory — `identity.yaml` and `decisions.jsonl` are meant to be committed.
 *
 * Fixtures per the acceptance criteria:
 *   1. no existing `.gitignore` → one is created covering both entries specifically
 *   2. existing `.gitignore` with unrelated content → entries appended, original
 *      content untouched (both before AND after the appended lines, byte-for-byte)
 *   3. existing `.gitignore` that already has both entries (simulating `dna start
 *      --force` re-run) → no duplication, file left as-is
 *
 * Plus a direct unit check of withGitignoreEntries' line-presence math (including a
 * partial case — one entry already present, one missing).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart } from '../core/index.mjs'
import { GITIGNORE_ENTRIES, withGitignoreEntries } from '../core/gitignore.mjs'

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
console.log('\ngitignore fixture — dna start .gitignore writer for local-only .dna/* files')

const seedCss = (dir) => {
  fs.mkdirSync(path.join(dir, 'components'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'components/app.css'), `
:root { --ink: #14141a; --paper: #fbfbf9; }
.page { color: var(--ink); background: var(--paper); padding: 16px; font-size: 16px; }
`)
}

// --- Fixture 1: no existing .gitignore ----------------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-gitignore-fresh-'))
  seedCss(tmp)
  const start = await capture(() => runStart({ yes: true, root: tmp }))
  expect(start.ret.status === 'pass', 'fixture 1: start succeeds')
  const gitignorePath = path.join(tmp, '.gitignore')
  expect(fs.existsSync(gitignorePath), 'fixture 1: .gitignore created')
  const content = fs.readFileSync(gitignorePath, 'utf8')
  expect(content.includes('.dna/log.jsonl'), 'fixture 1: .dna/log.jsonl ignored')
  expect(content.includes('.dna/state.json'), 'fixture 1: .dna/state.json ignored')
  expect(!/^\.dna\/?\s*$/m.test(content), 'fixture 1: whole .dna/ directory is NOT ignored')
  expect(!content.includes('.dna/identity.yaml'), 'fixture 1: identity.yaml not mentioned as ignored')
  expect(!content.includes('.dna/decisions.jsonl'), 'fixture 1: decisions.jsonl not mentioned as ignored')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Fixture 1b (#329): the default run, not interactive — .gitignore untouched --------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-gitignore-default-'))
  seedCss(tmp)
  const gitignorePath = path.join(tmp, '.gitignore')
  fs.writeFileSync(gitignorePath, 'node_modules/\n')
  const start = await capture(() => runStart({ root: tmp }))
  expect(start.ret.status === 'pass' && fs.readFileSync(gitignorePath, 'utf8') === 'node_modules/\n', 'fixture 1b (#329): without --yes and not interactive, .gitignore is byte-identical')
  expect(start.out.includes('+ .dna/log.jsonl') && start.out.includes('+ .dna/state.json') && start.out.includes('apply: add the lines above to .gitignore') && !start.out.includes('.gitignore updated'), 'fixture 1b (#329): the two lines are printed with how to add them, not claimed as written')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Fixture 2: existing .gitignore with unrelated content ---------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-gitignore-existing-'))
  seedCss(tmp)
  const gitignorePath = path.join(tmp, '.gitignore')
  const original = 'node_modules/\ndist/\n'
  fs.writeFileSync(gitignorePath, original)
  const start = await capture(() => runStart({ yes: true, root: tmp }))
  expect(start.ret.status === 'pass', 'fixture 2: start succeeds')
  const content = fs.readFileSync(gitignorePath, 'utf8')
  expect(content.startsWith('node_modules/\ndist/\n'), 'fixture 2: original content preserved at the top, untouched')
  expect(content.includes('.dna/log.jsonl'), 'fixture 2: .dna/log.jsonl appended')
  expect(content.includes('.dna/state.json'), 'fixture 2: .dna/state.json appended')
  expect(content.indexOf('.dna/log.jsonl') > content.indexOf('dist/'), 'fixture 2: entries appended AFTER existing content, not overwriting it')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Fixture 3: existing .gitignore that already has both entries (force re-run) -----
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-gitignore-force-'))
  // Same default-dir trick as agent-instructions.test.mjs fixture 3: a pre-existing
  // .dna/identity.yaml with no ds-lint.config.json makes loadConfig() fall back to
  // DEFAULT_CONFIG.includePaths (['src']), so the re-extractable CSS must live under
  // 'src' for --force to genuinely re-run the `pass` path rather than no-op.
  const defaultDir = 'src' // generic-ok: this package's own DEFAULT_CONFIG.includePaths value, not a consumer path
  fs.mkdirSync(path.join(tmp, defaultDir), { recursive: true })
  fs.writeFileSync(path.join(tmp, defaultDir, 'app.css'), `
:root { --ink: #14141a; --paper: #fbfbf9; }
.page { color: var(--ink); background: var(--paper); padding: 16px; font-size: 16px; }
`)
  const gitignorePath = path.join(tmp, '.gitignore')
  const before = 'node_modules/\n\n.dna/log.jsonl\n.dna/state.json\n'
  fs.writeFileSync(gitignorePath, before)
  fs.mkdirSync(path.join(tmp, '.dna'), { recursive: true })
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), '# pre-existing identity\npalette: {}\n')
  const start = await capture(() => runStart({ yes: true, root: tmp, force: true }))
  expect(start.ret.status === 'pass', 'fixture 3: start --force succeeds')
  const content = fs.readFileSync(gitignorePath, 'utf8')
  expect(content === before, 'fixture 3: file left byte-identical — no duplication on --force re-run')
  const occurrences = content.split('.dna/log.jsonl').length - 1
  expect(occurrences === 1, 'fixture 3: .dna/log.jsonl appears exactly once')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Unit: withGitignoreEntries line-presence math ------------------------------------
{
  const fresh = withGitignoreEntries(null)
  for (const e of GITIGNORE_ENTRIES) expect(fresh.includes(e), `unit: fresh file includes ${e}`)

  const unchanged = withGitignoreEntries('node_modules/\n.dna/log.jsonl\n.dna/state.json\n')
  expect(unchanged === 'node_modules/\n.dna/log.jsonl\n.dna/state.json\n', 'unit: no-op when both entries already present')

  // partial case: one entry present, one missing — only the missing one is appended
  const partial = withGitignoreEntries('node_modules/\n.dna/log.jsonl\n')
  expect(partial.includes('.dna/log.jsonl'), 'unit: partial — existing entry retained')
  expect(partial.includes('.dna/state.json'), 'unit: partial — missing entry appended')
  expect(partial.split('.dna/log.jsonl').length - 1 === 1, 'unit: partial — existing entry not duplicated')
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall gitignore checks passed\n')
process.exit(failures ? 1 : 0)
