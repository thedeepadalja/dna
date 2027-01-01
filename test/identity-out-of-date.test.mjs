#!/usr/bin/env node
/**
 * Issue #664 — say when the identity is out of date after a token/theme change, and how to refresh it.
 *
 * Root cause: the only notice was the commit-count staleness paragraph ("N commit(s) have touched
 * checked source since — findings may be stale. Re-extracting means …", ~1,000 characters), printed
 * after ANY commit to checked source and naming no value. In team-scenario baseline b1 agents saw it
 * (ORB-103) and went on; after a rebrand the old blue was still the token and the new brand "not a
 * token". It also said nothing during the rebrand itself: it counts commits AFTER the identity's, so
 * an uncommitted or staged token edit was invisible to it.
 *
 * Covers:
 *   1. a CSS custom property rebrand (diff mode): ONE line with the count, the example and the
 *      refresh command, in place of the commit-count paragraph; the identity is not rewritten;
 *   2. a Tailwind 3 theme rebrand (theme.colors + theme.borderRadius, #663's entries);
 *   3. a Tailwind 4 `@theme` rebrand (`--color-*`, `--radius-*`);
 *   4. the rebrand commit does not block itself: components changed with it pass, old and learned
 *      engines (the learned engine holds a newly declared raw value at warn, #618);
 *   5. the hook run (`DNA_HOOK=1 dna check --only=lint,cn`, staged) and MCP `dna_check` carry it,
 *      and neither rewrites the identity;
 *   6. after `dna start --force` the line is gone and the new brand resolves (the old one does not);
 *   9. b1-shaped: declarations the identity never recorded are "not recorded" (added), held, refreshed;
 *  10. a staged run: an unstaged token edit never relaxes a staged commit;
 *   8. nothing out of date: the commit count is one short ℹ line; --json `staleness` unchanged; doctor says the same (#723);
 *   7. not compared: an entry with another `from` (kept by --force, #362's line), an observed entry;
 *      the line's text is escaped and capped; the agent block says to refresh.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { identityOutOfDateLine } from '../core/identity-out-of-date.mjs'
import { agentInstructionsBlock } from '../core/agent-instructions.mjs'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, got) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${got !== undefined ? ` (got ${typeof got === 'string' ? got : JSON.stringify(got)})` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nidentity-out-of-date (issue #664) — one line when the declared values moved away from .dna/identity.yaml, with the refresh')

const dirs = []
const git = (root, ...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe', encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } })
function project(name, files, config = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-664-${name}-`)))
  dirs.push(root)
  write(root, files)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['web'], tokenSources: ['web/index.css', 'tailwind.config.*'], ...config }))
  git(root, 'init', '-q')
  git(root, 'config', 'user.email', 'test@example.com'); git(root, 'config', 'user.name', 'test'); git(root, 'config', 'commit.gpgsign', 'false')
  return root
}
function write(root, files) { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) } }
const commitAll = (root, msg) => { git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', msg) }
const dna = (root, args, env = {}) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', ...env } })
  return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout }
}
const identity = (root) => fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8')
const outLines = (out) => out.split('\n').filter((l) => /⚠ identity is out of date:/.test(l))
const REFRESH = 'run `dna start --force` to refresh, read the "would make legal" list it prints, then commit .dna/identity.yaml'
/** start, commit identity + sources: the base every rebrand below is a change against */
function started(root) {
  const s = dna(root, ['start', '--yes'])
  if (s.code !== 0) throw new Error(`dna start failed: ${s.out}`)
  commitAll(root, 'base with identity')
}

// ── 1. CSS custom property rebrand ───────────────────────────────────────────────────────────
{
  const root = project('css', {
    'web/index.css': ':root {\n  --brand: #4f6ef7;\n  --brand-soft: #eef4ff;\n  --ink: #111827;\n}\n',
    'web/A.tsx': 'export const A = () => <div style={{ color: "var(--brand)" }}>a</div>\n',
  })
  started(root)
  const before = dna(root, ['check'])
  expect(outLines(before.out).length === 0, '[css] right after dna start: no out-of-date line (the identity is what the code declares)', before.out)
  const recorded = identity(root)
  // a rebrand: two values change
  write(root, { 'web/index.css': ':root {\n  --brand: #14b8a6;\n  --brand-soft: #f0fdfa;\n  --ink: #111827;\n}\n' })
  const r = dna(root, ['check'])
  const lines = outLines(r.out)
  expect(lines.length === 1, '[css] exactly one out-of-date line', r.out)
  expect(lines[0]?.trim() === `⚠ identity is out of date: 2 declared values changed (palette.brand #4f6ef7 → #14b8a6, palette.brand-soft #eef4ff → #f0fdfa) — ${REFRESH}`, '[css] the line names the count, both changes and the refresh command', lines[0])
  expect(!/findings may be stale/.test(r.out), '[css] the commit-count paragraph is not printed beside it (one notice)', r.out)
  expect(r.code === 0, '[css] the notice never changes the exit code', r.code)
  expect(identity(root) === recorded, '[css] dna check does not rewrite .dna/identity.yaml')
  const j = dna(root, ['check', '--json'])
  let doc = null
  try { doc = JSON.parse(j.stdout) } catch { /* named below */ }
  const o = doc?.identityOutOfDate
  expect(o?.count === 2 && o.changed[0].rule === 'palette.brand' && o.changed[0].recorded === '#4f6ef7' && o.changed[0].declared === '#14b8a6' && o.changed[0].file === 'web/index.css' && o.changed[0].line === 2,
    '[css] --json carries identityOutOfDate { count, changed: [{ rule, recorded, declared, file, line }] }', o)
  expect(Object.keys(doc ?? {}).indexOf('identityOutOfDate') < Object.keys(doc ?? {}).indexOf('steps'), '[css] --json puts it before steps and findings (a cut payload still has it)', Object.keys(doc ?? {}))
  expect(doc?.staleness == null || typeof doc.staleness === 'object', '[css] the staleness field keeps its shape')

  // ── 5. hook run and MCP ──
  git(root, 'add', '-A')
  const hook = dna(root, ['check', '--only=lint,cn'], { DNA_HOOK: '1', DNA_SIMILAR: '1' })
  expect(outLines(hook.out).length === 1 && hook.code === 0, '[hook] the hook run (staged) prints the one line and lets the commit through', hook.out)
  const tools = {}
  checkToolGroup.register({ tool: (name, description, _schema, handler) => { tools[name] = { handler, description } } }, async () => ({ root }))
  const orig = console.log; console.log = () => {}
  let payload
  try { payload = JSON.parse((await tools.dna_check.handler({ cwd: root })).content[0].text) } finally { console.log = orig }
  expect(payload?.identityOutOfDate?.count === 2 && payload.identityOutOfDate.message.includes(REFRESH), '[mcp] dna_check carries identityOutOfDate with the one-line message and the refresh', payload?.identityOutOfDate)
  expect(/"identityOutOfDate" \(/.test(tools.dna_check.description) && /dna start --force/.test(tools.dna_check.description) && /commit \.dna\/identity\.yaml/.test(tools.dna_check.description),
    '[mcp] the dna_check description tells the agent to refresh and commit the identity when it is present')
  expect(identity(root) === recorded, '[mcp] neither the hook run nor dna_check rewrote the identity')

  // committed without a refresh: the commit-count staleness is counted (--json) but the one line printed is the specific one
  commitAll(root, 'rebrand without a refresh')
  const later = dna(root, ['check'])
  let laterDoc = null
  try { laterDoc = JSON.parse(dna(root, ['check', '--json']).stdout) } catch { /* named below */ }
  expect(outLines(later.out).length === 1 && !/findings may be stale|identity last extracted/.test(later.out), '[css] committed without a refresh: still the one line, not the commit-count paragraph beside it', later.out)
  expect(laterDoc?.staleness?.commitsSinceExtraction === 1 && laterDoc.identityOutOfDate?.count === 2, '[css] --json keeps the commit count in "staleness" beside "identityOutOfDate"', laterDoc?.staleness)

  // ── 6. refresh ──
  const f = dna(root, ['start', '--force', '--yes'])
  expect(f.code === 0, '[refresh] dna start --force runs', f.out)
  const after = dna(root, ['check'])
  expect(outLines(after.out).length === 0, '[refresh] after dna start --force the line is gone', after.out)
  const now = dna(root, ['resolve', '#14b8a6']), old = dna(root, ['resolve', '#4f6ef7'])
  expect(/resolves to/.test(now.out) && /\bbrand\b/.test(now.out), '[refresh] the new brand resolves to the token', now.out)
  expect(!/resolves to/.test(old.out), '[refresh] the old brand no longer resolves', old.out)
}

// ── 2. Tailwind 3 theme rebrand (#663's entries) ─────────────────────────────────────────────
{
  const cfg = (c, r) => `export default { content: ['./web/**/*.tsx'], theme: { colors: { white: '#ffffff', primary: { DEFAULT: '${c}', 600: '#3a56e4' } }, borderRadius: { none: '0px', md: '6px', lg: '${r}' } } }\n`
  const root = project('tw3', {
    'tailwind.config.mjs': cfg('#4f6ef7', '8px'),
    'web/index.css': '.x { color: #ffffff; }\n',
    'web/A.tsx': 'export const A = () => <div className="bg-primary rounded-lg text-white">a</div>\n',
  })
  started(root)
  expect(outLines(dna(root, ['check', '--audit']).out).length === 0, '[tw3] right after dna start: no out-of-date line')
  write(root, { 'tailwind.config.mjs': cfg('#14b8a6', '6px'), 'web/A.tsx': 'export const A = () => <div className="bg-primary rounded-md text-white p-4">a</div>\n' })
  const r = dna(root, ['check'])
  const lines = outLines(r.out)
  expect(lines.length === 1 && lines[0].includes('2 declared values changed (palette.primary #4f6ef7 → #14b8a6, scales.radius.lg 8px → 6px)') && lines[0].includes(REFRESH),
    '[tw3] a theme.colors and a theme.borderRadius change are named, with the refresh', lines)
  expect(r.code === 0, '[tw3] the rebrand commit does not block itself (components using the theme classes pass)', r.out)
  const f = dna(root, ['start', '--force', '--yes'])
  expect(f.code === 0 && outLines(dna(root, ['check']).out).length === 0, '[tw3] after dna start --force the line is gone')
  expect(/resolves to/.test(dna(root, ['resolve', '#14b8a6']).out), '[tw3] the new brand resolves after the refresh')
}

// ── 3. Tailwind 4 @theme rebrand ─────────────────────────────────────────────────────────────
{
  const css = (c, r) => `@import "tailwindcss";\n@theme {\n  --color-brand: ${c};\n  --radius-lg: ${r};\n}\n`
  const root = project('tw4', {
    'web/index.css': css('#4f6ef7', '0.5rem'),
    'web/A.tsx': 'export const A = () => <div className="bg-brand rounded-lg">a</div>\n',
  })
  started(root)
  expect(outLines(dna(root, ['check', '--audit']).out).length === 0, '[tw4] right after dna start: no out-of-date line')
  write(root, { 'web/index.css': css('#14b8a6', '0.375rem') })
  const lines = outLines(dna(root, ['check']).out)
  expect(lines.length === 1 && lines[0].includes('2 declared values changed (palette.color-brand #4f6ef7 → #14b8a6, scales.radius.lg 8px → 6px)'), '[tw4] an @theme colour and an @theme radius change are named', lines)
  dna(root, ['start', '--force', '--yes'])
  expect(outLines(dna(root, ['check']).out).length === 0, '[tw4] after dna start --force the line is gone')
}

// ── 4. the rebrand commit does not block itself, old and learned engines ─────────────────────
{
  const root = project('self', {
    'web/index.css': ':root {\n  --brand: #4f6ef7;\n}\n',
    'web/card.css': '.card { color: #4f6ef7; padding: 16px; }\n',
  })
  started(root)
  // the rebrand: the token's value and a use of the new value, in one change
  write(root, { 'web/index.css': ':root {\n  --brand: #14b8a6;\n}\n', 'web/card.css': '.card { color: #14b8a6; padding: 16px; }\n' })
  for (const engine of ['old', 'learned']) {
    const r = dna(root, ['check', '--only=lint', `--engine=${engine}`, '--json'])
    let doc = null
    try { doc = JSON.parse(r.stdout) } catch { /* named below */ }
    const errs = (doc?.findings ?? []).filter((x) => x.severity === 'error')
    expect(doc?.exitCode === 0 && errs.length === 0, `[self, ${engine}] the change's own new value does not block (exit 0, no error)`, doc ? { exitCode: doc.exitCode, errs } : r.out.slice(0, 400))
    expect(doc?.identityOutOfDate?.count === 1, `[self, ${engine}] and the identity is named out of date`, doc?.identityOutOfDate)
  }
  // the old engine's hold is that value only, that rule only, diff mode only
  write(root, { 'web/card.css': '.card { color: #14b8a6; padding: 16px; }\n.other { color: #123456; }\n' })
  const parse = (r) => { try { return JSON.parse(r.stdout) } catch { return null } }
  const doc = parse(dna(root, ['check', '--only=lint', '--json']))
  const held = (doc?.findings ?? []).find((x) => x.value === 'color: #14b8a6')
  const other = (doc?.findings ?? []).find((x) => x.value === 'color: #123456')
  expect(held?.severity === 'warn' && held.identityOutOfDate?.rule === 'palette.brand' && held.identityOutOfDate.at?.file === 'web/index.css' && /the identity is out of date — a warning, not an error, until `dna start --force` records it/.test(held.message),
    '[self, old] the new value\'s finding is held at warn, naming the declaration and the refresh', held)
  expect(other?.severity === 'error' && !other.identityOutOfDate && doc?.exitCode === 1, '[self, old] another off-palette colour in the same change still blocks', other)
  const audit = parse(dna(root, ['check', '--only=lint', '--audit', '--json']))
  const inAudit = (audit?.findings ?? []).find((x) => x.value === 'color: #14b8a6')
  expect(inAudit?.severity === 'error' && !inAudit.identityOutOfDate, '[self, old] an audit holds nothing (it judges the identity as recorded)', inAudit)
}

// ── 8. nothing out of date: the commit count on one short ℹ line, not the paragraph ─────────
{
  const root = project('brief', {
    'web/index.css': ':root {\n  --brand: #4f6ef7;\n}\n',
    'web/A.css': '.a { color: var(--brand); padding: 8px; }\n',
  })
  started(root)
  write(root, { 'web/A.css': '.a { color: var(--brand); padding: 12px; }\n' })
  commitAll(root, 'two')
  write(root, { 'web/index.css': '/* brand */\n:root {\n  --brand: #4f6ef7;\n}\n' }) // a token source commit that declares nothing new
  commitAll(root, 'three')
  const r = dna(root, ['check', '--audit'])
  const brief = r.out.split('\n').filter((l) => /commit\(s\) have touched/.test(l))
  expect(brief.length === 1 && brief[0].trim() === 'ℹ identity: 2 commit(s) have touched checked source since; its declared values match the code — nothing to refresh',
    '[brief] values unchanged: one short ℹ line with the right count', brief)
  expect(!/findings may be stale|identity last extracted|Re-extracting/.test(r.out) && outLines(r.out).length === 0, '[brief] no paragraph and no out-of-date line', r.out)
  let doc = null
  try { doc = JSON.parse(dna(root, ['check', '--audit', '--json']).stdout) } catch { /* named below */ }
  expect(doc?.staleness?.commitsSinceExtraction === 2 && /2 commit\(s\) have touched checked source since — findings may be stale\. Re-extracting means `dna start --force`/.test(doc.staleness.message) && !('brief' in doc.staleness),
    '[brief] --json "staleness" is unchanged: the count and the full message', doc?.staleness)
  // #723 — doctor makes check's staleness test and says check's line (it used to call this "stale")
  const doctor = dna(root, ['doctor']).stdout
  expect(doctor.includes('✓ identity: present; identity: 2 commit(s) have touched checked source since; its declared values match the code — nothing to refresh'), '[brief] dna doctor says what dna check says: ok, the count, nothing to refresh (#723)', doctor.split('\n').find((l) => /identity:/.test(l)))
}

// ── 9. b1-shaped: the identity predates the declarations, and the change adds them ───────────
{
  // `dna start` ran before the project declared its brand (b1: an identity written by an older dna):
  // the tokens are new to the identity, not changed in it
  const root = project('added', {
    'web/index.css': ':root {\n  --ink: #111827;\n}\n',
    'tailwind.config.mjs': `export default { content: ['./web/**/*.tsx'], theme: { borderRadius: { none: '0px' } } }\n`,
    'web/A.tsx': 'export const A = () => <div className="rounded-none">a</div>\n',
  })
  started(root)
  write(root, {
    'web/index.css': ':root {\n  --ink: #111827;\n  --color-accent: #7c3aed;\n  --color-accent-soft: #ede9fe;\n}\n',
    'tailwind.config.mjs': `export default { content: ['./web/**/*.tsx'], theme: { borderRadius: { none: '0px', lg: '12px' } } }\n`,
    'web/B.tsx': 'export const B = () => <p className="text-[#7c3aed]">b</p>\n',
  })
  const r = dna(root, ['check', '--only=lint'])
  const lines = outLines(r.out)
  expect(lines.length === 1 && lines[0].includes('identity is out of date: 3 declared values not recorded (palette.color-accent #7c3aed, palette.color-accent-soft #ede9fe, scales.radius.lg 12px)') && lines[0].includes(REFRESH),
    '[added] names the declarations the identity does not record, with the refresh', lines)
  expect(!/nothing to refresh/.test(r.out), '[added] never "nothing to refresh"', r.out)
  let doc = null
  try { doc = JSON.parse(dna(root, ['check', '--only=lint', '--json']).stdout) } catch { /* named below */ }
  const held = (doc?.findings ?? []).find((x) => x.value === 'text-[#7c3aed]')
  expect(doc?.identityOutOfDate?.count === 3 && doc.identityOutOfDate.added.length === 3 && doc.identityOutOfDate.changed.length === 0 && doc.identityOutOfDate.added[0].file === 'web/index.css',
    '[added] --json identityOutOfDate.added lists them', doc?.identityOutOfDate)
  expect(held?.severity === 'warn' && held.identityOutOfDate?.rule === 'palette.color-accent' && doc?.exitCode === 0, '[added, old] the change\'s use of a token it adds does not block itself', held)
  dna(root, ['start', '--force', '--yes'])
  const after = dna(root, ['check', '--only=lint'])
  expect(outLines(after.out).length === 0 && after.code === 0, '[added] after dna start --force: no line, and the use passes', after.out)
}

// ── 10. a staged run: an unstaged token edit never relaxes a staged commit ───────────────────
{
  const root = project('staged', {
    'web/index.css': ':root {\n  --surface: #ffffff;\n}\n',
    'web/A.tsx': 'export const A = () => <p>a</p>\n',
  })
  started(root)
  const hook = () => { const r = dna(root, ['check', '--only=lint', '--json'], { DNA_HOOK: '1' }); try { return JSON.parse(r.stdout) } catch { return { unparsed: r.out.slice(0, 400) } } }
  // the token edit is NOT staged; the use is
  write(root, { 'web/index.css': ':root {\n  --surface: #ff00aa;\n}\n', 'web/Y.tsx': 'export const Y = () => <p className="text-[#ff00aa]">y</p>\n' })
  git(root, 'add', 'web/Y.tsx')
  const unstaged = hook()
  const f1 = (unstaged.findings ?? []).find((x) => x.value === 'text-[#ff00aa]')
  expect(f1?.severity === 'error' && !f1.identityOutOfDate && unstaged.exitCode === 1, '[staged] an unstaged token edit does not hold the staged use at warn (it blocks)', f1 ?? unstaged)
  // an untracked token-source edit elsewhere blocks the hold too: staged token edit, but the source is dirty again
  git(root, 'add', 'web/index.css')
  const staged = hook()
  const f2 = (staged.findings ?? []).find((x) => x.value === 'text-[#ff00aa]')
  expect(f2?.severity === 'warn' && f2.identityOutOfDate?.rule === 'palette.surface' && staged.exitCode === 0, '[staged] the token edit staged with its use: held at warn', f2 ?? staged)
  write(root, { 'web/index.css': ':root {\n  --surface: #ff00aa;\n  --x: #000000;\n}\n' })
  const dirty = hook()
  const f3 = (dirty.findings ?? []).find((x) => x.value === 'text-[#ff00aa]')
  expect(f3?.severity === 'error' && !f3.identityOutOfDate, '[staged] the same, with an unstaged edit on top of the token source: not held', f3 ?? dirty)
}
{
  const { nothingOutOfDateText } = await import('../core/identity-out-of-date.mjs')
  expect(nothingOutOfDateText({ changed: [], added: [], notCompared: 0, compared: 1 }) === 'its declared values match the code — nothing to refresh', '[brief] compared, nothing differs: nothing to refresh')
  const t = nothingOutOfDateText({ changed: [], added: [], notCompared: 2 })
  expect(!/nothing to refresh/.test(t) && /2 declared values not compared/.test(t), '[brief] a declaration not compared: says so, never "nothing to refresh"', t)
}

// ── 7. not compared; the text ────────────────────────────────────────────────────────────────
{
  const root = project('kept', {
    'web/index.css': ':root {\n  --brand: #4f6ef7;\n  --ink: #111827;\n}\n',
    'web/A.css': '.a { color: #abcdef; }\n',
  })
  started(root)
  // a `from` other than code is kept by --force (#362 names it on its own line); observed entries are declared nowhere
  fs.writeFileSync(path.join(root, '.dna/identity.yaml'), identity(root).replace(/(\n {2}brand: \{ value: "#4f6ef7", )from: code/, '$1from: design'))
  commitAll(root, 'pin brand')
  write(root, { 'web/index.css': ':root {\n  --brand: #14b8a6;\n  --ink: #111827;\n}\n', 'web/A.css': '.a { color: #fedcba; }\n' })
  const r = dna(root, ['check'])
  expect(outLines(r.out).length === 0, '[kept] an entry with `from: design` and an observed value are not called out of date', r.out)
  expect(/pinned identity entry differs/.test(r.out), '[kept] the pinned entry is #362\'s line, as before', r.out)
}
{
  const line = identityOutOfDateLine({ changed: [
    { rule: 'palette.a\u200b', recorded: '#000000', declared: '#ffffff' },
    { rule: 'palette.b', recorded: '#111111', declared: `#${'e'.repeat(60)}` },
    { rule: 'palette.c', recorded: '#222222', declared: '#333333' },
    { rule: 'palette.d', recorded: '#444444', declared: '#555555' },
  ] })
  expect(!/\u200b/.test(line) && line.includes('palette.a\\u200b'), '[text] an invisible character is escaped', line)
  expect(line.includes('…') && !line.includes('e'.repeat(41)), '[text] a long value is cut to 40 characters', line)
  expect(line.includes('4 declared values changed') && line.includes(', … 1 more)') && !line.includes('palette.d'), '[text] three examples, then the rest counted', line)
  expect(!line.includes('\n'), '[text] one line')
  const one = identityOutOfDateLine({ changed: [{ rule: 'scales.radius.lg', recorded: '8px', declared: '6px' }] })
  expect(one === `identity is out of date: 1 declared value changed (scales.radius.lg 8px → 6px) — ${REFRESH}`, '[text] singular', one)
  expect(identityOutOfDateLine({ changed: [] }) === null, '[text] nothing changed: no line')
}
{
  const block = agentInstructionsBlock()
  expect(/identity is out of date/.test(block) && /dna start --force/.test(block) && /commit\s+`\.dna\/identity\.yaml`/.test(block), '[agent block] tells the agent to refresh and commit the identity when dna says it is out of date', block)
}

for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall identity-out-of-date checks passed')
