#!/usr/bin/env node
/**
 * check:generic — the acceptance bar, made mechanical.
 *
 * We committed to "could this run unchanged on another project by editing only config?"
 * and then the next two checks leaked project-specifics anyway. A bar that lives in prose
 * doesn't enforce. This greps the tooling (scripts/*.mjs, NOT config/data files) for
 * project-specific patterns and fails — so the bar stops depending on anyone remembering it.
 *
 * Project specifics belong in *.config.json (data), never in the .mjs logic. Escape a
 * genuinely-unavoidable line with a trailing `// generic-ok: <reason>`.
 *
 *   node scripts/check-generic.mjs            # diff-default (changed tooling only)
 *   node scripts/check-generic.mjs --audit    # all tooling
 */
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const AUDIT = process.argv.includes('--audit')
const BASE = (process.argv.find((a) => a.startsWith('--base=')) || '').split('=')[1] || 'HEAD'
const SELF = 'scripts/check-generic.mjs'

// what counts as a leak. Names are the project's; paths assume its tree; build-config
// files assume its stack — all three should come from config, not be baked into logic.
// Consumer/project names are config, not code. Reads check-generic.config.json
// ({ "projectNames": ["myapp", ...] }) or DNA_GENERIC_FORBID_NAMES (comma-separated)
// when present; defaults to an empty list in the public repository.
const cgConfigPath = path.join(ROOT, 'check-generic.config.json')
const envNames = (process.env.DNA_GENERIC_FORBID_NAMES || '').split(',').map((s) => s.trim()).filter(Boolean)
const cfgNames = fs.existsSync(cgConfigPath) ? (JSON.parse(fs.readFileSync(cgConfigPath, 'utf8')).projectNames || []) : []
const projectNames = [...new Set([...cfgNames, ...envNames])].filter(Boolean)
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const PATTERNS = [
  ...(projectNames.length ? [{ name: 'project-name', re: new RegExp('\\b(' + projectNames.map(escapeRe).join('|') + ')\\b', 'i') }] : []),
  // app-source leak = a cwd-relative "src/…" or a "../src" that escapes the package.
  // A package's OWN "./src/…" is its internal layout, not a leak.
  { name: 'source-path', re: /["'`]src\/|["'`][^"'`\n]*\.\.\/src\// },
  { name: 'build-config-file', re: /["'`][^"'`\n]*\.config\.[jt]s["'`]/ },
]

// tooling = .mjs/.js under scripts/ AND packages/ (the wall: packages must stay
// project-agnostic), excluding data (*.json), config (*.config.*), and self.
const isTooling = (f) => /^(core|render|figma|bin|test|scripts|mcp)\/.*\.[cm]?js$/.test(f) && !/\.config\./.test(f) && f !== SELF

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const fp = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(fp, out) }
    else out.push(path.relative(ROOT, fp))
  }
  return out
}

const git = (cmd) => { try { return execSync(cmd, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }) } catch { return '' } }
let files
if (AUDIT) files = ['core','render','figma','bin','test','scripts','mcp'].flatMap((d) => walk(path.join(ROOT, d))).filter(isTooling)
else files = (git(`git diff --name-only ${BASE} -- core render figma bin test scripts mcp`) + git('git ls-files --others --exclude-standard -- core render figma bin test scripts mcp'))
  .split('\n').filter(Boolean).filter(isTooling).filter((f) => fs.existsSync(path.join(ROOT, f)))

const hits = []
for (const f of files) {
  const lines = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n')
  lines.forEach((line, i) => {
    if (/\/\/\s*generic-ok/.test(line)) return
    for (const p of PATTERNS) if (p.re.test(line)) hits.push({ f, line: i + 1, pattern: p.name, text: line.trim().slice(0, 90) })
  })
}

if (hits.length) {
  console.log(`\n✗ check:generic — ${hits.length} project-specific leak(s) in tooling logic (move to *.config.json):`)
  for (const h of hits) console.log(`  ${h.pattern.padEnd(18)} ${h.f}:${h.line}  ${h.text}`)
  console.log(`\n  escape a genuinely-unavoidable line with a trailing // generic-ok: <reason>`)
  process.exit(1)
}
// a ✓ is a claim that something was verified — an empty scan is not a pass.
if (!files.length) {
  console.log(`check:generic — nothing to check (no tooling files ${AUDIT ? 'found' : `changed vs ${BASE}; run --audit for a full scan`})`)
  process.exit(0)
}
console.log(`✓ check:generic — tooling is project-agnostic (${files.length} file(s) scanned${AUDIT ? '' : ', changed only'})`)
