#!/usr/bin/env node
/**
 * Issue #61 — `dna start` writes/appends a generic agent-instruction block into the
 * CONSUMER project's CLAUDE.md/AGENTS.md so a coding agent self-enforces
 * dna_inventory/dna_similar/dna_check without the user running anything.
 *
 * Three fixtures per the acceptance criteria:
 *   1. no existing CLAUDE.md/AGENTS.md → a new CLAUDE.md is created with the block
 *   2. existing CLAUDE.md with unrelated content → block appended, original content
 *      untouched (both before AND after the appended block, byte-for-byte)
 *   3. existing CLAUDE.md that already has the block (simulating `dna start --force`
 *      re-run) → the delimited region is replaced in place, not duplicated, and
 *      content outside the delimiters is preserved
 *
 * Plus a direct unit check of withAgentInstructions' delimiter math, and a
 * check:generic-style scan of the block's own wording (no consumer-specific strings).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart } from '../core/index.mjs'
import { agentInstructionsBlock, withAgentInstructions, MARKER_START, MARKER_END } from '../core/agent-instructions.mjs'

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
console.log('\nagent-instructions fixture — dna start self-enforcement block in consumer CLAUDE.md/AGENTS.md')

const seedCss = (dir) => {
  fs.mkdirSync(path.join(dir, 'components'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'components/app.css'), `
:root { --ink: #14141a; --paper: #fbfbf9; }
.page { color: var(--ink); background: var(--paper); padding: 16px; font-size: 16px; }
`)
}

// --- Fixture 1: no existing CLAUDE.md/AGENTS.md -----------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-agent-instr-fresh-'))
  seedCss(tmp)
  const start = await capture(() => runStart({ yes: true, root: tmp }))
  expect(start.ret.status === 'pass', 'fixture 1: start succeeds')
  const claudePath = path.join(tmp, 'CLAUDE.md')
  expect(fs.existsSync(claudePath), 'fixture 1: CLAUDE.md created')
  expect(!fs.existsSync(path.join(tmp, 'AGENTS.md')), 'fixture 1: AGENTS.md NOT created (CLAUDE.md is the default)')
  const content = fs.readFileSync(claudePath, 'utf8')
  expect(content.includes(MARKER_START) && content.includes(MARKER_END), 'fixture 1: block delimiters present')
  expect(content.includes('dna_inventory') && content.includes('dna_similar') && content.includes('dna_check'), 'fixture 1: real MCP tool names referenced')
  expect(content.includes('dna_resolve'), 'fixture 1: dna_resolve nudge present (author with the token before writing a raw value)')
  expect(content.includes('dna mcp'), 'fixture 1: mentions dna mcp must be configured as an MCP server')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Fixture 2: existing CLAUDE.md with unrelated content --------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-agent-instr-existing-'))
  seedCss(tmp)
  const claudePath = path.join(tmp, 'CLAUDE.md')
  const original = '# Project Notes\n\nSome existing guidance a human wrote by hand.\n'
  fs.writeFileSync(claudePath, original)
  const start = await capture(() => runStart({ yes: true, root: tmp }))
  expect(start.ret.status === 'pass', 'fixture 2: start succeeds')
  const content = fs.readFileSync(claudePath, 'utf8')
  expect(content.startsWith('# Project Notes'), 'fixture 2: original content preserved at the top, untouched')
  expect(content.includes('Some existing guidance a human wrote by hand.'), 'fixture 2: original body text preserved verbatim')
  expect(content.includes(MARKER_START) && content.includes(MARKER_END), 'fixture 2: block appended with delimiters')
  expect(content.indexOf(MARKER_START) > content.indexOf('Some existing guidance'), 'fixture 2: block appended AFTER existing content, not overwriting it')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Fixture 2b (#329): the default run, not interactive — CLAUDE.md untouched -------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-agent-instr-default-'))
  seedCss(tmp)
  const claudePath = path.join(tmp, 'CLAUDE.md')
  const original = '# Project Notes\n\nSome existing guidance a human wrote by hand.\n'
  fs.writeFileSync(claudePath, original)
  const start = await capture(() => runStart({ root: tmp }))
  expect(start.ret.status === 'pass' && fs.readFileSync(claudePath, 'utf8') === original, 'fixture 2b (#329): without --yes and not interactive, CLAUDE.md is byte-identical')
  expect(start.out.includes('CLAUDE.md (edit)') && start.out.includes(`+ ${MARKER_START}`) && start.out.includes('apply: dna agent-block') && !start.out.includes('agent instructions written'), 'fixture 2b (#329): the block is printed as a proposal with `dna agent-block`, not claimed as written')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Fixture 3: existing CLAUDE.md that already has the block (force re-run) -------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-agent-instr-force-'))
  // A pre-existing .dna/identity.yaml (with no ds-lint.config.json) makes loadConfig()
  // treat identity as an implicit config and fall back to DEFAULT_CONFIG.includePaths
  // (['src']) — so the re-extractable CSS must live under the default dir name, not
  // `components/`, for this fixture to genuinely exercise a `pass`-path re-run rather
  // than no-op. // generic-ok: fixture prose describing the default config, not a leak
  const defaultDir = 'src' // generic-ok: this package's own DEFAULT_CONFIG.includePaths value, not a consumer path
  fs.mkdirSync(path.join(tmp, defaultDir), { recursive: true })
  fs.writeFileSync(path.join(tmp, defaultDir, 'app.css'), `
:root { --ink: #14141a; --paper: #fbfbf9; }
.page { color: var(--ink); background: var(--paper); padding: 16px; font-size: 16px; }
`)
  const claudePath = path.join(tmp, 'CLAUDE.md')
  const before = '# Project Notes\n\nHand-written intro.\n'
  const stale = before + '\n' + MARKER_START + '\nSTALE CONTENT FROM AN OLDER VERSION\n' + MARKER_END + '\n'
  fs.writeFileSync(claudePath, stale)
  // A pre-existing identity.yaml + --force so the write step (and thus the agent-
  // instructions write, which rides along with the `pass` path) genuinely re-runs.
  fs.mkdirSync(path.join(tmp, '.dna'), { recursive: true })
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), '# pre-existing identity\npalette: {}\n')
  const start = await capture(() => runStart({ yes: true, root: tmp, force: true }))
  expect(start.ret.status === 'pass', 'fixture 3: start --force succeeds')
  const content = fs.readFileSync(claudePath, 'utf8')
  expect(content.startsWith('# Project Notes'), 'fixture 3: pre-block content preserved')
  expect(content.includes('Hand-written intro.'), 'fixture 3: hand-written intro preserved')
  expect(!content.includes('STALE CONTENT FROM AN OLDER VERSION'), 'fixture 3: stale delimited content replaced, not kept')
  const occurrences = content.split(MARKER_START).length - 1
  expect(occurrences === 1, 'fixture 3: block appears exactly once — no duplication on --force re-run')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Unit: withAgentInstructions delimiter math -------------------------------------
{
  const fresh = withAgentInstructions(null)
  expect(/Allow a whole colour family[^]*only when the design[^]*really uses that family[^]*never to make one value pass/.test(agentInstructionsBlock().replace(/\n\s*'?\s*/g, ' ')) , '[679] the agent block allows a whole family only when the design uses it, never to fit one value')
  expect(fresh === agentInstructionsBlock() + '\n', 'unit: null input yields just the block')

  const appended = withAgentInstructions('hello\n')
  expect(appended.startsWith('hello\n'), 'unit: existing content preserved when appending')
  expect(appended.includes(MARKER_START), 'unit: block appended')

  const replaced = withAgentInstructions(`pre\n${MARKER_START}\nold\n${MARKER_END}\npost\n`)
  expect(replaced === `pre\n${agentInstructionsBlock()}\npost\n`, 'unit: delimited region replaced in place, surrounding content untouched')
}

// --- check:generic-style scan of the block's own wording ---------------------------
{
  const block = agentInstructionsBlock()
  expect(!/\b(?:acme|myapp)\b/i.test(block), 'generic: no sample consumer-project names in the block')
  expect(!/["'`]src\//.test(block), 'generic: no hardcoded app-source path in the block')
  expect(!/\.config\.[jt]s/.test(block), 'generic: no hardcoded build-config filename in the block')
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall agent-instructions checks passed\n')
process.exit(failures ? 1 : 0)
