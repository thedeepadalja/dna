#!/usr/bin/env node
/**
 * Issue #558 (M4, ADR-0006 §4) — under the learned engine an ignore comment naming one of the old
 * value rules also suppresses `off-system-near-miss` / `unusual-value` findings of the matching
 * axis. The table is core/judge.mjs `OLD_RULE_AXES`. The old engine is the default and unchanged.
 *
 *   [axis]    each old name suppresses the verdict's findings on its axes — and only those; a name on
 *             another axis suppresses nothing (the matrix: spacing, fontSize, radius, color, fontFamily)
 *   [forms]   next-line, line and block comments all honour the alias; a verdict rule name still does
 *   [notice]  `dna check` says the old name is honoured as an alias; the result names each comment
 *   [doctor]  an alias comment that covers nothing is still listed (idle), not as an unknown rule
 *   [rose]    an aliased-ignored use is not counted by count-rose (#554/#555), base or head
 *   [old]     the old engine: no alias, no notice
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runLint } from '../core/index.mjs'
import { runDoctor } from '../core/doctor.mjs'
import { NEAR_MISS, UNUSUAL, OLD_RULE_AXES, ignoreNames } from '../core/judge.mjs'
import { OLD_ENGINE_RULES } from '../core/lint.mjs'
// #658 — this file tests another mechanism on near misses that block: the pre-0.2.40 block policy ("block": "all")
const pre658 = (c) => (c?.engine === 'learned' && !c.rules?.['off-system-near-miss'] ? { ...c, rules: { ...(c.rules ?? {}), 'off-system-near-miss': { block: 'all' } } } : c)

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nignore alias: an old rule name in an ignore comment covers the verdict rules of its axis (issue #558)')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const git = (root, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' })
const dna = (root, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8' })
async function lint(opts) {
  const log = console.log, err = console.error
  console.log = () => {}; console.error = () => {}
  try { return await runLint(opts) } finally { console.log = log; console.error = err }
}
const all = (r) => [...r.errors, ...r.warnings, ...(r.existing ?? [])]
const CONFIG = ['ds-lint', 'config', 'json'].join('.') // the fixture's dna config file name
const IDENTITY = `palette:
  brand: { value: "#0055aa", from: code }
scales:
  spacing: 8
  type:
    small: { value: "12", from: code }
    body: { value: "14", from: code }
    large: { value: "20", from: code }
fonts:
  inter: { value: "Inter", from: code }
families:
  allowed: []
`
/** A plain-CSS project with a convention tier (10 files); `extra` → more files. Its type scale is
 *  12/14/20px: three steps, so 15px is a near miss of 14px (no sparse axis, #617). */
function project(config = { engine: 'learned' }, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-558-'))
  w(root, '.dna/identity.yaml', IDENTITY)
  w(root, 'app/tokens.css', ':root { --brand: #0055aa; --spacing-1: 8px; --spacing-2: 16px; --spacing-3: 24px; --font-size-small: 12px; --font-size-body: 14px; --font-size-large: 20px; --radius-sm: 4px; }\n')
  for (let i = 0; i < 10; i++) w(root, `app/f${i}.css`, '.f { padding: 16px; margin: 8px; gap: 24px; color: #0055aa; font-size: 14px; border-radius: 4px; }\n')
  for (const [f, c] of Object.entries(extra)) w(root, f, c)
  w(root, CONFIG, JSON.stringify(pre658({ includePaths: ['app'], tokenSources: ['app/**/*.css'], ...config })))
  return root
}

// one finding per axis (the verdict's rule in brackets)
const AXES = {
  spacing: ['padding: 17px', NEAR_MISS],
  fontSize: ['font-size: 15px', NEAR_MISS],
  radius: ['border-radius: 10px', UNUSUAL],
  color: ['color: #0055ab', NEAR_MISS],
  fontFamily: ['font-family: Other, serif', UNUSUAL],
}
const probe = (comment) => Object.values(AXES).map(([decl], i) => `${comment}\n.a${i} { ${decl}; }\n`).join('')
const rest = (r) => Object.entries(AXES).filter(([, [decl]]) => all(r).some((f) => f.value.startsWith(decl))).map(([axis]) => axis)

// ── the table ───────────────────────────────────────────────────────────────────────────────
{
  expect(JSON.stringify(Object.keys(OLD_RULE_AXES).sort()) === JSON.stringify(Object.keys(OLD_ENGINE_RULES).filter((r) => r !== 'ghost-tokens').sort()), '[axis] the table has every old value rule (ghost-tokens is information, not a value rule)', Object.keys(OLD_RULE_AXES).join(', '))
  expect(ignoreNames('padding-x', 'spacing') === 'padding-x' && ignoreNames(NEAR_MISS, 'ref') === NEAR_MISS && JSON.stringify(ignoreNames(UNUSUAL, 'color')) === JSON.stringify([UNUSUAL, 'color-family-allowlist']), '[axis] a rule other than the verdict\'s, or an axis with no old rule, has no alias')
}

// ── each old name, on each axis ─────────────────────────────────────────────────────────────
{
  const root0 = project(undefined, { 'app/zz.css': probe('') })
  const base = await lint({ root: root0, audit: true })
  expect(rest(base).length === 5 && Object.entries(AXES).every(([, [decl, rule]]) => all(base).some((f) => f.value.startsWith(decl) && f.rule === rule)), '[axis] fixture: with no comment, all five axes raise their finding', JSON.stringify(all(base).map((f) => `${f.rule} ${f.value}`)))
  // written out, not read from OLD_RULE_AXES: a test built from the table cannot catch a wrong table
  const COVERS = {
    'off-grid-spacing': ['spacing'],
    'prefer-scale-step': ['spacing'],
    'arbitrary-values': ['spacing', 'fontSize', 'radius'],
    'color-family-allowlist': ['color'],
    'font-family-allowlist': ['fontFamily'],
    'builtin-type-size': ['fontSize'],
  }
  expect(JSON.stringify(Object.keys(COVERS).sort()) === JSON.stringify(Object.keys(OLD_RULE_AXES).sort()), '[axis] the matrix below covers every name of the table')
  for (const [name, axes] of Object.entries(COVERS)) {
    const root = project(undefined, { 'app/zz.css': probe(`/* ds-lint-ignore-next-line ${name} -- legacy */`) })
    const r = await lint({ root, audit: true })
    const want = Object.keys(AXES).filter((a) => !axes.includes(a))
    expect(JSON.stringify(rest(r)) === JSON.stringify(want), `[axis] ${name} suppresses ${axes.join(' + ')} and nothing else (still raised: ${want.join(', ') || 'none'})`, `raised: ${rest(r).join(', ')}`)
  }
}

// ── every comment form ──────────────────────────────────────────────────────────────────────
{
  const run = async (css, cfg) => lint({ root: project(cfg, { 'app/zz.css': css }), audit: true })
  const raised = (r) => all(r).filter((f) => f.file === 'app/zz.css').map((f) => f.value.split(' ')[0] + ' ' + f.value.split(' ')[1])
  let r = await run('/* ds-lint-ignore-next-line off-grid-spacing -- legacy */\n.a { padding: 17px; }\n.b { padding: 50px; }\n')
  expect(raised(r).join() === 'padding: 50px', '[forms] next-line: the 17px near miss is suppressed, the next unrelated line is not', raised(r).join())
  r = await run('.a { padding: 17px; } /* ds-lint-ignore-line off-grid-spacing -- legacy */\n.b { padding: 50px; }\n')
  expect(raised(r).join() === 'padding: 50px', '[forms] line: the same-line unusual/near miss is suppressed', raised(r).join())
  r = await run('.a { padding: 50px; } /* ds-lint-ignore-line arbitrary-values -- legacy */\n.b { padding: 52px; }\n')
  expect(all(r).filter((f) => f.file === 'app/zz.css').map((f) => f.rule).join() === UNUSUAL && all(r).some((f) => f.value.startsWith('padding: 52px')), '[forms] line: an unusual-value is aliased too (arbitrary-values), only on its own line')
  r = await run('/* ds-lint-ignore-start off-grid-spacing, color-family-allowlist -- legacy block */\n.a { padding: 17px; color: #0055ab; }\n.b { padding: 50px; }\n/* ds-lint-ignore-end off-grid-spacing, color-family-allowlist */\n.c { padding: 51px; }\n.d { font-size: 15px; }\n')
  expect(raised(r).join() === 'font-size: 15px,padding: 51px', '[forms] block: every use inside is covered, per axis; a line after the block and another axis are not', raised(r).join())
  expect(r.ignoreBlocks?.length === 1 && r.ignoreBlocks[0].suppressed === 3, '[forms] ...and the block counts what it suppressed', JSON.stringify(r.ignoreBlocks))
  r = await run('/* ds-lint-ignore-next-line unusual-value -- x */\n.a { padding: 50px; }\n/* ds-lint-ignore-next-line off-system-near-miss -- x */\n.b { padding: 17px; }\n')
  expect(raised(r).join() === '', '[forms] the verdict\'s own rule names still suppress', raised(r).join())
  r = await run('/* ds-lint-ignore-next-line color-family-allowlist -- wrong axis */\n.a { padding: 17px; }\n/* ds-lint-ignore-line font-family-allowlist -- wrong axis */\n.b { color: #0055ab; }\n')
  expect(raised(r).length === 2, '[axis] a name on the wrong axis (colour name on a spacing value, font name on a colour) suppresses nothing', raised(r).join())
  const rr = await lint({ root: project(undefined, { 'app/zz.css': '.a { padding: 17px; } /* ds-lint-ignore-line off-grid-spacing */\n' }), audit: true })
  expect((rr.unreasonedIgnores ?? []).length === 1 && rr.unreasonedIgnores[0].suppressed === 1, '[forms] a reasonless alias ignore is counted as suppressing (the unreasoned account sees it)', JSON.stringify(rr.unreasonedIgnores))
}

// ── the notice ──────────────────────────────────────────────────────────────────────────────
{
  const root = project(undefined, { 'app/ign.css': '/* ds-lint-ignore-next-line off-grid-spacing -- legacy */\n.i { padding: 17px; }\n.j { padding: 50px; } /* ds-lint-ignore-line arbitrary-values, unusual-value -- hero */\n.k { padding: 51px; } /* ds-lint-ignore-line -- every rule */\n' })
  const out = dna(root, 'check', '--audit').stdout
  expect(/⚠ 2 ignore comments name rules the learned engine does not run \(off-grid-spacing ×1, arbitrary-values ×1\) — honoured as an alias: the old name also suppresses off-system-near-miss \/ unusual-value on the same axis; write the new rule name in its place to stop seeing this; `dna doctor` lists each \(learned engine\)/.test(out) && !/suppresses nothing/.test(out), '[notice] check says the old name is honoured as an alias, and names the new rules', out)
  const r = await lint({ root, audit: true })
  expect(all(r).filter((f) => f.file === 'app/ign.css').length === 0, '[notice] ...and all three are quiet (alias, alias + verdict name, ALL)', JSON.stringify(all(r).map((f) => f.value)))
  expect(r.learnedSystem.ignoresNamingOldRules?.length === 2, '[notice] ...the result still names each comment (ignoresNamingOldRules)')
}

// ── doctor ──────────────────────────────────────────────────────────────────────────────────
{
  const root = project(undefined, { 'app/ign.css': '/* ds-lint-ignore-next-line off-grid-spacing -- legacy */\n.i { padding: 17px; }\n/* ds-lint-ignore-next-line off-grid-spacing -- stale */\n.j { padding: 8px; }\n' })
  await lint({ root, audit: true })
  const d = (await runDoctor({ root })).checks.find((c) => c.id === 'decisions')
  const idle = (d?.decisions?.items ?? []).filter((i) => i.kind === 'idle-ignore')
  expect(idle.length === 1 && idle[0].line === 3 && /honoured as an alias/.test(idle[0].what) && !/no such rule/.test(idle[0].what), '[doctor] the alias comment that covers a finding is not idle; the one that covers none is still listed, as an alias with nothing to cover', JSON.stringify(idle))
}

// ── count-rose: an aliased-ignored use is not counted ───────────────────────────────────────
{
  const X = 'app/x.css'
  const rec = async (x) => {
    const root = project(undefined, { [X]: x })
    await lint({ root, audit: true })
    git(root, 'init', '-q', '-b', 'main'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'init')
    return root
  }
  // base: one 17px use; head: a second use carrying the alias ignore → nothing new
  let root = await rec('.x { padding: 17px; }\n')
  w(root, X, '.x { padding: 17px; }\n/* ds-lint-ignore-next-line off-grid-spacing -- legacy */\n.z { padding: 17px; }\n')
  let r = await lint({ root, base: 'HEAD' })
  expect(r.code === 0 && !r.errors.length && (r.existing ?? []).length === 0 && (r.countRose?.new ?? 0) === 0, '[rose] a second use ignored through the alias is not a new finding and is not counted', JSON.stringify({ code: r.code, errors: r.errors.map((f) => f.value), existing: r.existing?.length, rose: r.countRose }))
  // the same second use without the comment blocks (the fixture works)
  w(root, X, '.x { padding: 17px; }\n.z { padding: 17px; }\n')
  r = await lint({ root, base: 'HEAD' })
  expect(r.code === 1 && r.errors.length === 1 && r.errors[0].line === 2, '[rose] ...and without the comment it blocks', JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.line} ${f.value}`) }))
  // base holds the use ignored by alias (not counted there); head adds an unignored second one →
  // the count of findings rose from 0 to 1: it blocks (base and head are read alike)
  root = await rec('/* ds-lint-ignore-next-line off-grid-spacing -- legacy */\n.x { padding: 17px; }\n')
  w(root, X, '/* ds-lint-ignore-next-line off-grid-spacing -- legacy */\n.x { padding: 17px; }\n.z { padding: 17px; }\n')
  r = await lint({ root, base: 'HEAD' })
  expect(r.code === 1 && r.errors.length === 1 && r.errors[0].line === 3, '[rose] an alias-ignored use at the base is read as ignored there too: the unignored second use blocks', JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.line} ${f.value}`), existing: r.existing?.map((f) => f.value) }))
}

// ── count-rose: the alias reads exactly as the verdict rule's own name, at the base and the head ──
// Review of #558. Two moves: (S1) in one file, an old use gains the comment and a new use is added;
// (S2) the comment goes on an old use in one file and a new use is added in another (#555 `fellBy`:
// a use that only gained an ignore did not move, so it never nets a use added elsewhere).
{
  const scenario = async (name) => {
    const C = `/* ds-lint-ignore-next-line ${name} -- legacy */\n`
    const out = []
    for (const [base, head] of [
      [{ 'app/x.css': '.x { padding: 17px; }\n' }, { 'app/x.css': `${C}.x { padding: 17px; }\n.z { padding: 17px; }\n` }],
      [{ 'app/x.css': '.x { padding: 17px; }\n', 'app/y.css': '.y { margin: 8px; }\n' }, { 'app/x.css': `${C}.x { padding: 17px; }\n`, 'app/y.css': '.y { margin: 8px; }\n.z { padding: 17px; }\n' }],
    ]) {
      const root = project(undefined, base)
      await lint({ root, audit: true })
      git(root, 'init', '-q', '-b', 'main'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'init')
      for (const [f, c] of Object.entries(head)) w(root, f, c)
      const r = await lint({ root, base: 'HEAD' })
      out.push({ code: r.code, errors: r.errors.map((f) => `${f.file}:${f.line}`), existing: (r.existing ?? []).map((f) => `${f.file}:${f.line}`) })
    }
    return out
  }
  const own = await scenario(NEAR_MISS)
  expect(own[1].code === 1 && own[1].errors.join() === 'app/y.css:2', '[rose] fixture: with the verdict rule\'s own name, a use that only gained the comment nets nothing elsewhere (S2 blocks)', JSON.stringify(own))
  for (const name of ['off-grid-spacing', 'arbitrary-values']) {
    const got = await scenario(name)
    expect(JSON.stringify(got) === JSON.stringify(own), `[rose] ${name}: the same moves give the same result as ${NEAR_MISS} (same file, and across files — no laundering)`, `${JSON.stringify(got)} vs ${JSON.stringify(own)}`)
  }
}

// ── the ledger and doctor ───────────────────────────────────────────────────────────────────
// Review of #558. A finding suppressed through the alias is recorded under the name the comment
// holds: doctor finds a ledger entry's comment by its rule, so an entry under the verdict rule's name
// was reported as "the comment is gone" while the comment was right there. And doctor keeps listing
// each comment that applies only through an old name (as it did before #558, when it suppressed nothing).
{
  const root = project(undefined, { 'app/ign.css': '.i { padding: 17px; } /* ds-lint-ignore-line off-grid-spacing -- legacy */\n.j { border-radius: 10px; } /* ds-lint-ignore-line arbitrary-values -- bezel */\n/* ds-lint-ignore-next-line off-system-near-miss -- own name */\n.k { padding: 18px; }\n' })
  await lint({ root, audit: true })
  const ledger = fs.readFileSync(path.join(root, '.dna/decisions.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((d) => d.type === 'ignore')
  expect(JSON.stringify(ledger.map((d) => `${d.rule}|${d.reason}`).sort()) === JSON.stringify(['arbitrary-values|bezel', 'off-grid-spacing|legacy', `${NEAR_MISS}|own name`]), '[ledger] each ignore decision is recorded under the name its comment holds (the alias, or the verdict rule\'s own)', JSON.stringify(ledger))
  const log = fs.readFileSync(path.join(root, '.dna/log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.type === 'ignored')
  expect(JSON.stringify(log.map((e) => e.rule).sort()) === JSON.stringify([NEAR_MISS, NEAR_MISS, UNUSUAL].sort()), '[ledger] ...while the log still names the finding\'s own rule', JSON.stringify(log.map((e) => e.rule)))
  const d = (await runDoctor({ root })).checks.find((c) => c.id === 'decisions')
  const its = d?.decisions?.items ?? []
  expect(!its.some((i) => i.kind === 'orphaned-ignore'), '[ledger] doctor: no ledger entry is called "the comment is gone"', JSON.stringify(its))
  const alias = its.filter((i) => i.kind === 'alias-ignore')
  expect(alias.length === 2 && alias[0].line === 1 && JSON.stringify(alias[0].oldRules) === '["off-grid-spacing"]' && /honoured as an alias of off-system-near-miss \/ unusual-value on spacing/.test(alias[0].what) && alias[1].line === 2 && /on spacing, fontSize, radius/.test(alias[1].what), '[doctor] each comment that applies through an old name is listed, with the rule to write in its place; the own-name one is not', JSON.stringify(its))
  const old = project({ engine: 'old' }, { 'app/ign.css': '.i { padding: 17px; } /* ds-lint-ignore-line off-grid-spacing -- legacy */\n' })
  await lint({ root: old, audit: true })
  const od = (await runDoctor({ root: old })).checks.find((c) => c.id === 'decisions')
  expect(!(od?.decisions?.items ?? []).some((i) => i.kind === 'alias-ignore'), '[doctor] the old engine lists no alias (it runs the rule the comment names)', JSON.stringify(od?.decisions?.items))
}

// ── the unreviewed-values backlog reads the alias too ───────────────────────────────────────
// Review of #558. `makeSiteReader` (core/lint.mjs) asks whether a usage of a value `dna start`
// recorded from usage is decided by a reasoned ignore; an old name covering it decides it, as the
// verdict rule's own name does.
{
  const backlog = async (comment) => {
    const root = project(undefined, { 'app/zz.css': `.a { border-radius: 10px; }${comment}\n` })
    dna(root, 'start', '--yes', '--force')
    return (await lint({ root, audit: true })).unreviewedValues?.counts ?? {}
  }
  const none = await backlog('')
  const own = await backlog(` /* ds-lint-ignore-line ${UNUSUAL} -- bezel */`)
  const alias = await backlog(' /* ds-lint-ignore-line arbitrary-values -- bezel */')
  const wrong = await backlog(' /* ds-lint-ignore-line color-family-allowlist -- bezel */')
  expect(JSON.stringify(none) !== JSON.stringify(own), '[backlog] fixture: a reasoned ignore with the verdict rule\'s name decides the recorded value', JSON.stringify({ none, own }))
  expect(JSON.stringify(alias) === JSON.stringify(own) && JSON.stringify(wrong) === JSON.stringify(none), '[backlog] the old name of its axis decides it the same way; one of another axis does not', JSON.stringify({ none, own, alias, wrong }))
}

// ── old engine ──────────────────────────────────────────────────────────────────────────────
{
  const root = project({ engine: 'old' }, { 'app/ign.css': '/* ds-lint-ignore-next-line color-family-allowlist, arbitrary-values -- legacy */\n.i { padding: 17px; }\n/* ds-lint-ignore-next-line off-grid-spacing -- legacy */\n.j { padding: 50px; }\n' })
  const r = await lint({ root, audit: true })
  const fs_ = all(r).filter((f) => f.file === 'app/ign.css')
  expect(fs_.length === 1 && fs_[0].rule === 'off-grid-spacing' && fs_[0].line === 2, '[old] the old engine: rules are matched by exact name — off-grid-spacing is suppressed by its own name, not by arbitrary-values / color-family-allowlist', JSON.stringify(fs_.map((f) => `${f.rule} ${f.line}`)))
  expect(!/honoured as an alias/.test(dna(root, 'check', '--audit').stdout), '[old] and prints no alias notice')
}

if (failures) { console.log(`\n✗ ignore alias — ${failures} failure(s).`); process.exit(1) }
console.log('\n✓ ignore alias — each old value rule\'s ignore covers the verdict on its axis only; forms, notice, doctor and count-rose agree; the old engine is unchanged.')
