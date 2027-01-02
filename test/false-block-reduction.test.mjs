#!/usr/bin/env node
/**
 * Issue #4: near misses that are no drift do not block on the learned engine, and drift still does.
 *   [nudge]     spacing under 1px, or 1.5px, is an optical nudge: a warning
 *   [pair]      a negative margin and a padding that cancel each other out on one class string
 *   [frequent]  a value the recorded usage shows often is held on every axis, at the project root, in
 *               a package and from a workspace root, also when only another theme declares its neighbour
 *   [strict]    "block": "all", a closed axis and the old engine are as before
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { markSelfCanceling, nearMissPolicy, blockNote, OPTICAL_NUDGE, SELF_CANCELING, FREQUENT } from '../core/block-policy.mjs'
import { BOUND, FACT } from '../core/fact.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-false-blocks-')))
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))
let failures = 0
const check = async (name, fn) => {
  try { await fn(); console.log(`  ✓ ${name}`) } catch (e) { failures++; console.log(`  ✗ ${name}\n      ${String(e.message).split('\n').slice(0, 30).join('\n      ')}`) }
}
const CONFIG = ['ds-lint', 'config', 'json'].join('.')
const THEME = '@theme { --spacing-hair: 1px; --spacing-a: 4px; --spacing-b: 8px; --spacing-c: 12px; --spacing-d: 16px; --text-xs: 12px; --text-sm: 14px; --text-lg: 18px; --text-xl: 24px; --radius-sm: 4px; --radius-md: 8px; --radius-lg: 12px; --radius-xl: 16px; --color-brand: #3b82f6; }\n'
const git = (dir, ...args) => { const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr) }
const commit = (dir) => { git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'x') }
const write = (dir, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text) } }
const dna = (dir, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8', maxBuffer: 2 ** 26 })
const page = (name, ...classes) => `export const ${name} = () => <div>\n${classes.map((c) => `  <i className="${c}">x</i>\n`).join('')}</div>\n`
let n = 0
/** A committed project; `at` the folder its files are in, `from` the one dna runs in. */
function project({ at = '.', from = at, files = {}, config = {}, theme = THEME } = {}) {
  const top = path.join(tmp, `p${n++}`)
  const dir = path.join(top, at), cwd = path.join(top, from)
  const app = path.relative(cwd, path.join(dir, 'app')).split(path.sep).join('/')
  write(dir, { 'app/theme.css': theme, ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`app/Page${i}.tsx`, page(`Page${i}`, 'p-[16px] m-[8px]', 'gap-[12px] text-[14px]')])), ...files })
  write(cwd, { [CONFIG]: JSON.stringify({ includePaths: [app], tokenSources: [`${app}/**/*.css`], ...config }) })
  git(top, 'init', '-q')
  const s = dna(cwd, 'start', '--yes')
  assert.equal(s.status, 0, s.stdout + s.stderr)
  commit(top)
  return { top, dir, cwd }
}
/** What `dna check` says of the new file `app/New.tsx`: class → its level and block policy. */
function judge({ dir, cwd, top }, source, mode = '--staged') {
  write(dir, typeof source === 'string' ? { 'app/New.tsx': source } : source)
  git(top, 'add', '-A')
  const r = dna(cwd, 'check', mode, '--json', '--only=lint')
  const doc = JSON.parse(r.stdout)
  const found = {}
  for (const f of doc.findings) if (/New/.test(f.file) && f.rule !== 'prefer-token-class') (found[f.value.split(' ')[0]] ??= []).push(`${f.severity}${f.blockPolicy ? ` ${f.blockPolicy}` : ''}`)
  for (const k of Object.keys(found)) found[k] = [...new Set(found[k])].join(', ')
  return { found, doc, code: r.status }
}

console.log('\nfewer false blocks on the learned engine (#4)')

// ── [nudge] ──────────────────────────────────────────────────────────────────
await check('[nudge] spacing under 1px or 1.5px is held at warn; longer spacing, a type size and a radius are not', () => {
  const p = project()
  const { found, doc } = judge(p, page('New', 'mt-[0.5px] mb-[-0.5px] -ml-[0.75px] pt-[1.5px] mr-[-1.5px] gap-[0.03125rem]', 'p-[13px] m-[13.5px] pl-[2.5px] text-[11.5px] rounded-[3.5px] rounded-[15px]'))
  assert.deepEqual(found, {
    'mt-[0.5px]': 'warn optical-nudge', 'mb-[-0.5px]': 'warn optical-nudge', '-ml-[0.75px]': 'warn optical-nudge', 'pt-[1.5px]': 'warn optical-nudge', 'mr-[-1.5px]': 'warn optical-nudge', 'gap-[0.03125rem]': 'warn optical-nudge',
    'p-[13px]': 'error', 'm-[13.5px]': 'error', 'pl-[2.5px]': 'error', 'text-[11.5px]': 'error', 'rounded-[3.5px]': 'error', 'rounded-[15px]': 'error',
  })
  assert.equal(doc.blockPolicy.opticalNudge, 6)
  const printed = dna(p.cwd, 'check', '--staged', '--only=lint').stdout
  assert.match(printed, /mt-\[0\.5px\].*\(warning: an optical nudge, under 1px or 1\.5px\)/)
  assert.match(printed, /ℹ block policy \(#658\): 6 near miss\(es\) at warn, an optical nudge/)
})

// ── [pair] ───────────────────────────────────────────────────────────────────
await check('[pair] a negative margin and a padding of one length, side and variants are held at warn', () => {
  const p = project()
  const { found, doc } = judge(p, page('New', '-mr-[7px] flex pr-[7px]', 'mx-[-6.5px] px-[6.5px]', '-m-[11px] p-[0.6875rem]', 'md:hover:-mt-[9px] md:hover:pt-[9px]', '!-mb-[13px] !pb-[13px]'))
  assert.deepEqual([...new Set(Object.values(found))], ['warn self-canceling'], JSON.stringify(found))
  assert.equal(Object.keys(found).length, 10)
  assert.equal(doc.blockPolicy.selfCanceling, 10)
  const printed = dna(p.cwd, 'check', '--staged', '--only=lint').stdout
  assert.match(printed, /10 near miss\(es\) at warn, half of a margin and padding/)
  assert.match(printed, /-mr-\[7px\].*\(warning: this margin and padding cancel each other out\)/)
})
await check('[pair] half a pair, another length, side, sign or variant, and a pair on two elements still block', () => {
  const p = project()
  for (const classes of [['-mr-[7px]'], ['mr-[-7px] pr-[9px]'], ['md:-mr-[7px] pr-[7px]'], ['-mr-[7px] pl-[7px]'], ['-mx-[7px] pr-[7px]'], ['mr-[7px] pr-[7px]'], ['-mr-[7px] gap-[7px]'], ['-mr-[7px]', 'pr-[7px]']]) {
    const { found } = judge(p, page('New', ...classes))
    assert.deepEqual([...new Set(Object.values(found))], ['error'], `${classes}: ${JSON.stringify(found)}`)
  }
  // two elements on one line: the class that is alone in one of them is not excused by the other
  const { found } = judge(p, 'export const New = () => <div><i className="-mr-[7px] pr-[7px]">x</i><i className="-mr-[7px]">x</i></div>\n')
  assert.deepEqual(found, { '-mr-[7px]': 'error', 'pr-[7px]': 'warn self-canceling' })
  // the same pair twice on one line: every copy is held
  const twice = ['<div><i className="-mr-[7px] pr-[7px]">x</i><i className="-mr-[7px] pr-[7px]">x</i></div>', "<i className={on ? '-mr-[7px] pr-[7px] flex' : '-mr-[7px] pr-[7px] grid'}>x</i>", '<i className="-mr-[7px] pr-[7px] -mr-[7px]">x</i>']
  for (const jsx of twice) {
    const r = judge(p, `export const New = ({ on }) => ${jsx}\n`)
    assert.deepEqual(r.found, { '-mr-[7px]': 'warn self-canceling', 'pr-[7px]': 'warn self-canceling' }, jsx)
    assert.equal(r.code, 0, jsx)
  }
})
await check('[pair] in a stylesheet: @apply pairs, and a margin and padding declaration never blocked', () => {
  const { found } = judge(project(), { 'app/New.css': '.a { @apply -mr-[7px] pr-[7px]; }\n.b { @apply -ml-[7px]; }\n.c { margin-right: -7px; padding-right: 7px; }\n' })
  assert.deepEqual(found, { '-mr-[7px]': 'warn self-canceling', 'pr-[7px]': 'warn self-canceling', '-ml-[7px]': 'error', 'margin-right:': 'warn not-confident', 'padding-right:': 'warn not-confident' })
})
await check('[pair] the class prefix of a project, and the property names of CSS', () => {
  const item = (raw, prop, px, variants = '') => ({ raw, px, line: 1, kind: 'spacing', isLiteral: true, [BOUND]: { variants }, [FACT]: { source: 'class', prop } })
  const policy = (...items) => { markSelfCanceling(items, [{ line: 1, tokens: items.map((d) => d.raw) }]); return items.map((d) => nearMissPolicy(d, d[FACT], 'confident')) }
  assert.deepEqual(policy(item('a', 'margin-inline', -7), item('b', 'padding-inline', 7)), [SELF_CANCELING, SELF_CANCELING])
  assert.deepEqual(policy(item('a', 'margin', -7), item('b', 'p', 7)), [SELF_CANCELING, SELF_CANCELING])
  assert.deepEqual(policy(item('a', 'mask', -7), item('b', 'perspective', 7), item('c', 'min-width', -7)), [null, null, null])
  assert.deepEqual(policy(item('a', 'mr', -7), item('b', 'pr', 7), item('c', 'mr', 7), item('d', 'pr', -7)), [SELF_CANCELING, SELF_CANCELING, null, null])
  // the same classes on another line, whose string dna did not read: not excused by this one
  const below = { ...item('a', 'mr', -7), line: 2 }
  assert.deepEqual(policy(item('a', 'mr', -7), item('b', 'pr', 7), below), [SELF_CANCELING, SELF_CANCELING, null])
  assert.equal(nearMissPolicy({ ...item('a', 'rounded', 1.5), kind: 'radius' }, { source: 'class' }, 'confident'), null)
  const both = item('a', 'm', -0.5)
  assert.deepEqual(policy(both, item('b', 'p', 0.5)), [SELF_CANCELING, SELF_CANCELING])
  assert.equal(nearMissPolicy(both, both[FACT], 'confident', { uses: 9, files: 4, near: '1px' }), FREQUENT)
  assert.equal(nearMissPolicy(item('a', 'm', 0.5), { source: 'class' }, 'confident'), OPTICAL_NUDGE)
  assert.equal(nearMissPolicy(both, both[FACT], 'all'), null)
  assert.match(blockNote(OPTICAL_NUDGE, 'confident'), /optical nudge/)
})

// ── [frequent] ───────────────────────────────────────────────────────────────
// text-[11px] 19 times in 16 files, rounded-[3px] 12 times in 5, and the same on the other axes
const USED = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`app/Used${i}.tsx`, page(`Used${i}`, 'text-[11px]', ...(i < 3 ? ['text-[11px]'] : []), ...(i < 5 ? ['rounded-[3px] bg-[#3b82f5] p-[15px]', 'rounded-[3px] bg-[#3b82f5] p-[15px]'] : []), ...(i < 2 ? ['rounded-[3px]'] : []))]))
await check('[frequent] held on every axis in the root, a package and a workspace root; the same values used once block', () => {
  const values = page('New', 'text-[11px]', 'text-[0.6875rem]', 'md:text-[11px]/4', 'rounded-[3px]', 'rounded-t-[0.1875rem]', 'bg-[#3B82F5]', 'border-[rgb(59,130,245)]', '-mt-[15px]', 'gap-[0.9375rem]')
  for (const where of [{}, { at: 'packages/ui' }, { at: 'packages/ui', from: '.' }]) {
    const p = project({ ...where, files: USED })
    for (const mode of ['--staged', '--audit']) {
      const { found, doc } = judge(p, values, mode)
      assert.deepEqual([Object.keys(found).length, [...new Set(Object.values(found))]], [9, ['warn frequent']], `${JSON.stringify(where)} ${mode} ${JSON.stringify(found)}`)
      const use = (re) => doc.findings.find((f) => /New/.test(f.file) && re.test(f.value)).frequentUse
      assert.deepEqual([use(/^text-\[11px\]/), use(/^rounded-\[3px\]/)], [{ uses: 19, files: 16, near: '12px' }, { uses: 12, files: 5, near: '4px' }])
    }
  }
  assert.deepEqual([...new Set(Object.values(judge(project(), values).found))], ['error'])
})
await check('[frequent] a change that repeats a new value in many files still blocks', () => {
  const p = project()
  const files = Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`app/New${i}.tsx`, page(`New${i}`, ...Array(3).fill('text-[11px]'))]))
  for (const mode of ['--staged', '--audit']) assert.deepEqual(judge(p, files, mode).found, { 'text-[11px]': 'error' })
})
await check('[frequent] kept out of the conventions by another theme\'s step, and nearest to a convention: held', () => {
  const theme = (sizes) => `export const theme = { colors: { ink: '#101010' }, fontSizes: ${JSON.stringify(sizes)} }\n`
  const files = { 'app/one/theme.ts': theme({ big: '30px', huge: '40px', vast: '50px' }), 'app/two/theme.ts': theme({ small: '13px', big: '32px', huge: '42px' }) }
  for (let i = 0; i < 12; i++) files[`app/one/Used${i}.tsx`] = page(`Used${i}`, 'text-[11px]', 'text-[10px]', 'text-[10px]')
  const p = project({ files, theme: '@theme { --spacing-a: 4px; --spacing-b: 8px; }\n', config: { tokenSources: ['app/**/*.css', 'app/**/theme.ts'] } })
  const { found, doc } = judge(p, { 'app/one/New.tsx': page('New', 'text-[11px]') })
  assert.deepEqual(found, { 'text-[11px]': 'warn frequent' }, JSON.stringify(doc.findings.map((f) => [f.value, f.nearMatch])))
  const f = doc.findings.find((x) => x.frequentUse)
  assert.deepEqual(f.frequentUse, { uses: 12, files: 12, near: '13px' })
  assert.match(f.nearMatch, /did you mean 10px/)
})

// ── [strict] ─────────────────────────────────────────────────────────────────
const ALL = page('New', 'mt-[0.5px]', '-mr-[7px] pr-[7px]', 'text-[11px]')
await check('[strict] "block": "all" and closed axes block every case; "none" blocks none', () => {
  for (const config of [{ rules: { 'off-system-near-miss': { block: 'all' } } }, { learn: { closed: true } }]) {
    assert.deepEqual([...new Set(Object.values(judge(project({ files: USED, config }), ALL).found))], ['error'], JSON.stringify(config))
  }
  assert.deepEqual([...new Set(Object.values(judge(project({ files: USED, config: { rules: { 'off-system-near-miss': { block: 'none' } } } }), ALL).found))], ['warn not-confident'])
})
await check('[strict] the old engine holds none of them', () => {
  const { found, doc } = judge(project({ files: USED, config: { engine: 'old' } }), ALL)
  assert.equal(doc.blockPolicy, undefined)
  assert.deepEqual([found['mt-[0.5px]'], found['-mr-[7px]'], found['pr-[7px]']], ['error', 'error', 'error'], JSON.stringify(found))
})

console.log(failures ? `\n✗ false-block-reduction: ${failures} check(s) failed` : '\n✓ false-block-reduction: all checks passed')
process.exit(failures ? 1 : 0)
