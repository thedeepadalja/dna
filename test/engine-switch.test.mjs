#!/usr/bin/env node
/**
 * Issue #544 (M3, ADR-0006 §7) — the engine switch: `"engine": "old" | "learned"` in the config,
 * `--engine=` on the CLI, `engine` on the MCP tools, `doctor` naming the engine, the public
 * `checkDecl` going through judge, and the corpus runner passing the engine through.
 *
 *   [config]   good value, default (none = learned since #694), bad value = a named config error, exit 1
 *   [flag]     --engine overrides the config; a bad flag value is named, exit 1
 *   [same]     `learned` in the config = no engine key (#694); #540 — `learned` judges with its own verdict
 *              (off-system-near-miss / unusual-value), never the old value rules
 *   [mcp]      the `engine` input of dna_check / dna_doctor / dna_resolve / dna_start
 *   [doctor]   the rules line names the engine in use
 *   [library]  checkDecl (core/index.mjs) binds a caller's own declaration and judges it (#536); engine from config / process / call
 *   [corpus]   --engine parses, the snapshot records it, an old snapshot (none recorded) is "old"
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { doctorToolGroup } from '../mcp/tools/doctor-tools.mjs'
import { resolveToolGroup } from '../mcp/tools/resolve-tools.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'
import { checkDecl, currentEngine, loadConfig, EngineError, ConfigInvalidError } from '../core/index.mjs'
import { judge } from '../core/judge.mjs'
import { withEngine, setEngine } from '../core/engine.mjs'
import { parseArgs, engineOf, compareLabels } from './corpus/run.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nengine switch (issue #544)')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const dna = (cwd, args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' }); return { code: r.status, out: r.stdout, err: r.stderr } }
const parse = (r) => JSON.parse(r.content[0].text)

function project(config) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-544-'))
  w(root, '.dna/identity.yaml', 'palette:\n  green: { value: "#2E7D32" }\nscales:\n  spacingScale: [4, 8, 16]\n')
  w(root, 'src/a.css', '.a { color: #123456; padding: 13px; }\n') // generic-ok: test fixture under dna's default includePaths, not a consumer path
  if (config !== undefined) w(root, 'ds-lint.config.json', typeof config === 'string' ? config : JSON.stringify(config))
  return root
}
const check = (root, ...extra) => dna(root, ['check', '--record', '--audit', ...extra])

// ── config ──────────────────────────────────────────────────────────────────────────────────
{
  const none = project(), old = project({ engine: 'old' }), learned = project({ engine: 'learned' }), bad = project({ engine: 'learnd' })
  expect(loadConfig(none).engine === undefined && currentEngine(loadConfig(none)) === 'learned', '[config] no "engine" → learned (the default since #694)')
  expect(currentEngine(loadConfig(old)) === 'old', '[config] "old" → old')
  expect(currentEngine(loadConfig(learned)) === 'learned', '[config] "learned" → learned')
  let err
  try { loadConfig(bad) } catch (e) { err = e }
  expect(err instanceof EngineError && err instanceof ConfigInvalidError, '[config] a bad value throws EngineError (a ConfigInvalidError)')
  expect(/ds-lint\.config\.json: "engine" is "learnd", which is not an engine — write one of "old", "learned"/.test(err?.message ?? ''), '[config] ...naming the value and the allowed values', err?.message)
  for (const v of [null, 1, true, ['old']]) {
    const r = project({ engine: v })
    let e2
    try { loadConfig(r) } catch (e) { e2 = e }
    expect(e2 instanceof EngineError, `[config] engine: ${JSON.stringify(v)} is a config error`)
  }
  const r = check(bad)
  expect(r.code === 1 && /"engine" is "learnd"/.test(r.err) && /nothing was checked/.test(r.err), '[config] dna check → exit 1, named, nothing checked', r.err)
  expect(!fs.existsSync(path.join(bad, '.dna/log.jsonl')) && !fs.existsSync(path.join(bad, '.dna/state.json')), '[config] ...and nothing written')
  const d = parse({ content: [{ text: dna(bad, ['doctor', '--json']).out }] })
  const rules = d.checks.find((c) => c.id === 'rules')
  expect(rules.status === 'unknown' && /"engine" is "learnd"/.test(rules.detail) && /"old" or "learned"/.test(rules.fix), '[config] doctor names the bad engine on the rules line, with the fix')

  // ── same output for old; the learned verdict for learned ─────────────────────────────────
  // #538 — a learned run adds its usage-count lines (`.dna/usage.json` written, the small-repo
  // line); #539 — and its learned-system lines (the tiers, the grid); #540 — and judges with its
  // one verdict: here a small repo (no convention tier), so `#123456` and `13px` (no declared step
  // within 2px) are unusual values — warnings, exit 0 — where the old engine errors
  const USAGE_LINE = /^\s*ℹ (usage counts → \.dna\/usage\.json:|small repo:|learned system:|grid:)/
  const usageLines = (s) => s.split('\n').filter((l) => USAGE_LINE.test(l)).length
  const verdictOf = (s) => ({ unusual: (s.match(/^\s*warn\s+unusual-value /gm) ?? []).length, old: /off-grid-spacing|color-family-allowlist|arbitrary-values/.test(s.split('\n').filter((l) => /^\s*(ERROR|warn)\s/.test(l)).join('\n')) })
  const learnedJudged = (r) => r.code === 0 && verdictOf(r.out).unusual === 2 && !verdictOf(r.out).old && usageLines(r.out) === 4
  const a = check(project({ scale: 4 })), b = check(project({ scale: 4, engine: 'learned' })), c = check(project({ scale: 4, engine: 'old' }))
  expect(a.code === b.code && a.out === b.out, '[same] engine "learned" in config = no engine key (#694: the default)')
  expect(c.code === 1 && /off-grid-spacing/.test(c.out) && learnedJudged(b), `[same] engine "learned" judges with the verdict (exit ${b.code}: two unusual values, no old value rule; its 2 usage-count lines and 2 learned-system lines) — the old engine errors (exit ${c.code})`, b.out)

  // ── flag ──────────────────────────────────────────────────────────────────────────────────
  const a0 = check(project(), '--engine=old') // no config file at all
  const f = check(project(), '--engine=learned'), f2 = check(project(), '--engine', 'learned')
  expect(a0.code === 1 && learnedJudged(f) && f2.out === f.out, '[flag] --engine=learned and --engine learned run the learned verdict, the same output')
  const bf = check(none, '--engine=nope')
  expect(bf.code === 1 && /--engine is "nope", which is not an engine/.test(bf.err) && bf.out === '', '[flag] a bad --engine is named, exit 1, nothing run', bf.err)
  const miss = check(none, '--engine')
  expect(miss.code === 1 && /--engine needs a value/.test(miss.err), '[flag] --engine with no value is named, exit 1')
  const over = check(project({ engine: 'learned' }), '--engine=old')
  expect(over.code === c.code && over.out === c.out, '[flag] --engine=old over a "learned" config runs')
  const docOld = JSON.parse(dna(learned, ['doctor', '--json', '--engine=old']).out).checks.find((x) => x.id === 'rules')
  const docCfg = JSON.parse(dna(learned, ['doctor', '--json']).out).checks.find((x) => x.id === 'rules')
  const docNone = JSON.parse(dna(none, ['doctor', '--json']).out).checks.find((x) => x.id === 'rules')
  expect(/engine: old;/.test(docOld.detail), '[flag] --engine overrides the config for doctor', docOld.detail)
  expect(/engine: learned;/.test(docCfg.detail), '[doctor] a learned config is named', docCfg.detail)
  expect(/engine: learned \(the default\);/.test(docNone.detail), '[doctor] no engine chosen → the default engine is named, as the default (#694)', docNone.detail)
  expect(/engine: old;/.test(JSON.parse(dna(old, ['doctor', '--json']).out).checks.find((x) => x.id === 'rules').detail), '[doctor] "engine": "old" in the config is named')
  expect(/engine: learned/.test(JSON.parse(dna(none, ['doctor', '--json', '--engine=learned']).out).checks.find((x) => x.id === 'rules').detail), '[doctor] --engine=learned names learned')
  expect(dna(none, ['resolve', '#2E7D32', '--engine=learned']).code === 0 && dna(none, ['resolve', '#2E7D32', '--engine=x']).code === 1, '[flag] resolve takes --engine')
  expect(dna(none, ['start', '--engine=x']).code === 1, '[flag] start takes --engine (a bad one is exit 1)')
  expect(/--engine=old\|learned/.test(dna(none, ['check', '--help']).out), '[flag] check --help documents it')

  // ── mcp ───────────────────────────────────────────────────────────────────────────────────
  const tools = {}
  const server = { tool: (name, _d, _s, handler) => { tools[name] = handler } }
  for (const g of [checkToolGroup, doctorToolGroup, resolveToolGroup, startToolGroup]) g.register(server, async () => ({ root: none }))
  const p1 = project(), p2 = project()
  const mOld = parse(await tools.dna_check({ cwd: p1, engine: 'old' })), mLearned = parse(await tools.dna_check({ cwd: p2, engine: 'learned' }))
  expect(mOld.findings?.some((f) => f.rule === 'off-grid-spacing') && mLearned.findings?.length === 2 && mLearned.findings.every((f) => f.rule === 'unusual-value'), '[mcp] dna_check engine:"learned" runs the learned verdict', JSON.stringify(mLearned.findings))
  for (const name of ['dna_check', 'dna_doctor', 'dna_resolve', 'dna_start_preview']) {
    const bad2 = parse(await tools[name]({ cwd: none, value: '#2E7D32', engine: 'nope' }))
    expect(bad2.status === 'error' && /engine is "nope", which is not an engine/.test(bad2.message) && /nothing was run/.test(bad2.message), `[mcp] ${name} names a bad engine`)
  }
  const md = parse(await tools.dna_doctor({ cwd: learned, engine: 'old' })).checks.find((x) => x.id === 'rules')
  expect(/engine: old;/.test(md.detail), '[mcp] dna_doctor engine overrides the config', md.detail)
  expect(/engine: learned/.test(parse(await tools.dna_doctor({ cwd: none, engine: 'learned' })).checks.find((x) => x.id === 'rules').detail), '[mcp] dna_doctor engine:"learned" is named')
  expect(parse(await tools.dna_resolve({ cwd: none, value: '#2E7D32', engine: 'learned' })).status === 'resolved', '[mcp] dna_resolve takes engine')
  expect(parse(await tools.dna_doctor({ cwd: learned })).checks.find((x) => x.id === 'rules').detail.includes('engine: learned'), '[mcp] no engine input → the config')
  for (const name of ['dna_check', 'dna_doctor', 'dna_resolve', 'dna_start_preview']) expect(true, `[mcp] ${name} registered`) // handlers above would have thrown otherwise

  // ── library ───────────────────────────────────────────────────────────────────────────────
  // #536 — the public checkDecl binds a caller's own declaration (its variants read off its label), then judges it
  {
    const cfgL = { typographyAllow: [], allowedFamilies: new Set(), offGridSpacingExceptions: new Set([0, 1, 2]) }
    const sys = { scale: 4, radiusIdioms: new Set() }
    const decl = { kind: 'spacing', px: 0, isLiteral: true, origin: 'class', raw: 'md:-m-[0px]', file: 'a.tsx', line: 1 }
    const viaLib = checkDecl(decl, sys, cfgL), viaJudge = judge({ ...decl }, sys, cfgL)
    expect(JSON.stringify(viaLib) === '[{"rule":"prefer-token-class","value":"md:-m-[0px] → use the plain zero utility (md:m-0) instead of the arbitrary class"}]', '[library] the public checkDecl judges a caller\'s own declaration, its variants kept', JSON.stringify(viaLib))
    expect(JSON.stringify(withEngine('learned', () => checkDecl(decl, sys, cfgL))) === JSON.stringify(viaLib) && viaJudge.length === 1 && viaJudge[0].rule === viaLib[0].rule, '[library] the public checkDecl goes through judge, on either engine')
  }
  expect(currentEngine({ engine: 'old' }) === 'old' && currentEngine({}) === 'learned' && currentEngine(null) === 'learned' && currentEngine({ engine: 'x' }) === 'learned', '[library] currentEngine: config, default learned (#694), a bad value never reaches it')
  expect(withEngine('learned', () => currentEngine({ engine: 'old' })) === 'learned', '[library] a call\'s engine beats the config')
  setEngine('learned')
  expect(currentEngine({ engine: 'old' }) === 'learned' && withEngine('old', () => currentEngine({ engine: 'learned' })) === 'old', '[library] the process engine beats the config; a call beats the process')
  setEngine(undefined)
  expect(currentEngine({ engine: 'old' }) === 'old', '[library] cleared')
}

// ── corpus ──────────────────────────────────────────────────────────────────────────────────
{
  expect(parseArgs([]).engine === 'old' && parseArgs(['--engine', 'learned']).engine === 'learned', '[corpus] --engine parses, default old')
  let e
  try { parseArgs(['--engine', 'x']) } catch (err) { e = err }
  expect(/not an engine/.test(e?.message ?? ''), '[corpus] a bad --engine is refused')
  expect(engineOf({}) === 'old' && engineOf({ engine: 'learned' }) === 'learned' && engineOf(null) === 'old', '[corpus] a snapshot with no engine is "old"')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-544-corpus-'))
  const snap = (label, extra) => w(root, `${label}/r.json`, JSON.stringify({ schema: 1, slug: 'r', category: 'c', status: 'ok', steps: {}, check: { findings: [] }, ...extra }))
  snap('base', {}) // from before the switch: no engine
  snap('same', { engine: 'old' })
  snap('learned', { engine: 'learned' })
  const same = compareLabels(root, 'base', 'same'), cross = compareLabels(root, 'base', 'learned')
  expect(same.differences === 0 && !/engine:/.test(same.text), '[corpus] old baseline (no engine) vs an old run: no engine line, no differences', same.text)
  expect(cross.differences === 0 && /^engine: old → learned$/m.test(cross.text), '[corpus] labels of two engines compare, and say so', cross.text)
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall engine-switch checks passed\n')
process.exit(failures ? 1 : 0)
