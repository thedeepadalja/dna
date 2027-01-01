#!/usr/bin/env node
/**
 * Issue #301 (first section) — what `dna start`'s file walks read, pinned through the real
 * `dna start` and the identity it writes. Source: core/start-sources.mjs (the walk and the
 * file-type tests) and the scans in core/start.mjs that call them.
 *
 * Which directories are read (decided in #299; the walk is `scanFiles`, core/scope.mjs):
 *   - the stylesheet usage scans (colour, spacing, type, radius), the JS/TS usage scan and
 *     the `var()` consumption scan enter every directory under an `includePaths` entry —
 *     dot-directories, `dist` and `build` included — EXCEPT `node_modules`, which is never
 *     a source for `dna start` or `dna check`;
 *   - the `hsl(var(--x))` composition scan skips all four kinds of directory.
 * Whoever changes that must update the "tool directories" assertions below deliberately —
 * a failure there is the signal to look, not noise to silence.
 *
 * Also pinned: the JS/TS usage scan reads `.js .jsx .ts .tsx` and `.mjs .cjs .mts .cts`
 * (all through the `typescript` peer — a devDependency here, so always present in this
 * suite; the section is skipped, loudly, if it is somehow absent), the consumption scan
 * reads only `.js .jsx .ts .tsx` as text, the composition scan reads `SOURCE_RE` files and
 * the theme config, and the include entries are walked in order, entry by entry, each
 * file read once however many entries reach it (#299).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart } from '../core/index.mjs'
import { resolverFor } from '../core/resolvers.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
// #330 — the readers this file calls directly (outside a command) use the typescript found from here
await loadDefaultTypescript()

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
console.log('\nstart-walks (issue #301) — which directories and files `dna start`\'s scans read')

/** Build a project in a temp dir, run `dna start`, return the identity text and result. */
async function start(name, files, config) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-start-walks-${name}-`))
  try {
    fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify(config))
    for (const [f, c] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
      fs.writeFileSync(path.join(tmp, f), c)
    }
    const { ret } = await capture(() => runStart({ root: tmp }))
    const text = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
    return { text, ret }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) } // also when runStart throws
}
const hasColor = (text, hex) => text.includes(`value: "${hex}"`)
const hasKey = (text, key) => new RegExp(`^\\s+${key}:`, 'm').test(text)
const lineOf = (text, key) => new RegExp(`^\\s+${key}:.*$`, 'm').exec(text)?.[0] ?? null
const seenCount = (text, hex) => {
  const l = text.split('\n').find((x) => x.includes(`value: "${hex}"`))
  return l ? Number(/seen (\d+)×/.exec(l)?.[1] ?? 1) : null
}
const paletteOrder = (text) => [...text.matchAll(/^ {2}([a-z0-9-]+): \{ value: "(#[0-9a-f]{6})"/gm)].map((m) => `${m[1]}=${m[2]}`)

const HAS_TS = resolverFor('x.tsx', { resolvers: 'auto' }) != null
const TOOL_DIRS = ['.hidden', 'node_modules/pkg', 'dist', 'build'] // one fixture each: a mutation to one dir name must not hide behind the others

// ── 1. tool directories: the usage scans enter them (never node_modules), the composition scan does not ──
// Every value below appears ONLY inside one tool directory (under the `app` entry), except
// the `ok/` control values, which prove the fixture itself is read.
{
  const files = {
    'tokens/t.css': ':root { --ink: #111111; --brand-ok: 220 90% 50%; }\n' +
      TOOL_DIRS.map((_, i) => `:root { --brand-tool-${i}: 2${i} 90% 50%; }`).join('\n') + '\n',
    'app/ok/a.css': '.a { color: #aa0001; padding: 13px; font-size: 21px; border-radius: 7px; }\n' +
      '.b { color: hsl(var(--brand-ok)); }\n',
    'app/ok/c.tsx': 'export const C = () => <div className="p-[19px] text-[18px] rounded-[5px] bg-[#0a0001]" />\n',
  }
  TOOL_DIRS.forEach((d, i) => {
    // stylesheet scans: colour, spacing, type, radius — plus an hsl(var()) composition
    files[`app/${d}/s.css`] = `.s { color: #bb000${i}; padding: ${40 + i}px; font-size: ${30 + i}px; border-radius: ${50 + i}px; background: hsl(var(--brand-tool-${i})); }\n`
    // JS/TS usage scan: spacing, type, radius, colour
    files[`app/${d}/c.tsx`] = `export const C = () => <div className="p-[${60 + i}px] text-[${70 + i}px] rounded-[${80 + i}px] bg-[#cc000${i}]" />\n`
  })
  const { text, ret } = await start('tooldirs', files, { includePaths: ['app'], tokenSources: ['tokens/t.css'] })
  expect(hasColor(text, '#aa0001') && hasKey(text, 'spacing-13') && hasKey(text, 'step-21') && hasKey(text, 'radius-7'), '[control] the ok/ stylesheet is read by every stylesheet scan')
  expect(hasColor(text, '#0a0001') && hasKey(text, 'spacing-19') && hasKey(text, 'js-fontSize-18') && hasKey(text, 'radius-5') || !HAS_TS, '[control] the ok/ .tsx is read by the JS/TS usage scan')
  // The usage scans read dot-directories, dist and build. #299: `node_modules` is never a
  // source — these six assertions used to say "enters it" for all four directories; for
  // node_modules/pkg each now says the opposite.
  TOOL_DIRS.forEach((d, i) => {
    const read = d !== 'node_modules/pkg'
    const says = read ? 'enters it' : 'does NOT enter it (#299)'
    expect(hasColor(text, `#bb000${i}`) === read, `[tool dir ${d}] stylesheet colour scan ${says} (#bb000${i})`)
    expect(hasKey(text, `spacing-${40 + i}`) === read, `[tool dir ${d}] stylesheet spacing scan ${says}`)
    expect(hasKey(text, `step-${30 + i}`) === read, `[tool dir ${d}] stylesheet font-size scan ${says}`)
    expect(hasKey(text, `radius-${50 + i}`) === read, `[tool dir ${d}] stylesheet radius scan ${says}`)
    if (HAS_TS) {
      expect(hasColor(text, `#cc000${i}`) === read, `[tool dir ${d}] JS/TS usage scan ${says} (colour)`)
      expect(hasKey(text, `spacing-${60 + i}`) === read && hasKey(text, `js-fontSize-${70 + i}`) === read && hasKey(text, `radius-${80 + i}`) === read, `[tool dir ${d}] JS/TS usage scan ${says} (spacing, type, radius)`)
    }
  })
  // The composition scan skips them: a bare-channel token composed ONLY inside a tool
  // directory is not corroborated, so it stays out of the palette and lands in the skip bucket.
  expect(hasKey(text, 'brand-ok'), '[composition] a token composed in ok/ is corroborated into the palette (control)')
  TOOL_DIRS.forEach((d, i) => {
    expect(!hasKey(text, `brand-tool-${i}`), `[composition, tool dir ${d}] a token composed only there is NOT in the palette`)
  })
  expect(ret.skipped?.byReason?.['unclassified-value'] === TOOL_DIRS.length, `[composition] the ${TOOL_DIRS.length} uncorroborated tokens are named in the skip bucket as unclassified-value (got ${JSON.stringify(ret.skipped?.byReason)})`)
}

// ── 2. the JS/TS usage scan's extensions ──
if (!HAS_TS) console.log('  (skipped — no usable `typescript` peer: the JS/TS usage scan has no resolver here)')
else {
  const EXTS = ['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'mts', 'cts']
  const NOT = ['json', 'md', 'html', 'vue']
  const files = { 'tokens/t.css': ':root { --ink: #111111; }\n' }
  // (#397: a `.ts` / `.mts` / `.cts` file is read as TypeScript, where JSX is a syntax error — it carries its values as a style object.)
  EXTS.forEach((e, i) => { files[`app/x/f.${e}`] = /^[mc]?ts$/.test(e) ? `export const A = { padding: '${31 + i}px', backgroundColor: '#0${i}0001' }\n` : `export const A = () => <div className="p-[${31 + i}px] bg-[#0${i}0001]" />\n` })
  NOT.forEach((e, i) => { files[`app/x/g.${e}`] = `<div className="p-[${91 + i}px] bg-[#0${i}0009]" />\n` })
  const { text, ret } = await start('exts', files, { includePaths: ['app'], tokenSources: ['tokens/t.css'] })
  EXTS.forEach((e, i) => {
    expect(hasColor(text, `#0${i}0001`) && hasKey(text, `spacing-${31 + i}`), `[.${e}] a value used only in a .${e} file reaches the identity`)
  })
  NOT.forEach((e, i) => {
    expect(!hasColor(text, `#0${i}0009`) && !hasKey(text, `spacing-${91 + i}`), `[.${e}] a .${e} file is not read by the JS/TS usage scan`)
  })
  expect((ret.skipped?.count ?? 0) === 0, `[.mts/.cts] no file was skipped as a parse error (got ${JSON.stringify(ret.skipped?.byReason)})`)
}

// ── 3. the composition scan's file tests: SOURCE_RE and THEME_CONFIG_FILE_RE ──
{
  const POS = ['css', 'scss', 'less', 'pcss', 'js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'mts', 'cts']
  const NEG = ['json', 'md', 'html', 'vue', 'styl']
  const files = { 'tokens/t.css': ':root {\n' + [...POS.map((e) => `--c-${e}: 220 90% 50%;`), ...NEG.map((e) => `--n-${e}: 220 90% 50%;`)].join('\n') + '\n}\n' }
  const comp = (n) => `const k = "hsl(var(--${n}))"\n`
  POS.forEach((e) => { files[`app/p/f.${e}`] = /css$|less$/.test(e) ? `.a { color: hsl(var(--c-${e})); }\n` : comp(`c-${e}`) })
  NEG.forEach((e) => { files[`app/p/g.${e}`] = comp(`n-${e}`) })
  const { text, ret } = await start('source-re', files, { includePaths: ['app'], tokenSources: ['tokens/t.css'] })
  POS.forEach((e) => expect(hasKey(text, `c-${e}`), `[SOURCE_RE +] a .${e} file under includePaths corroborates an hsl(var()) composition`))
  NEG.forEach((e) => expect(!hasKey(text, `n-${e}`), `[SOURCE_RE -] a .${e} file does not`))
  expect(ret.skipped?.byReason?.['unclassified-value'] === NEG.length, `[SOURCE_RE -] the uncorroborated tokens are named in the skip bucket (got ${JSON.stringify(ret.skipped?.byReason)})`)
}
{
  // The theme config is read when it is a token source. (Every `tailwind.config.[cm]?[jt]s`
  // also matches SOURCE_RE, so THEME_CONFIG_FILE_RE adds no file today; this pins that the
  // config is read and that a differently-named or JSON config is not.)
  const files = {
    'tokens/t.css': ':root { --cfg-js: 220 90% 50%; --cfg-mts: 220 90% 50%; --cfg-json: 220 90% 50%; --cfg-other: 220 90% 50%; }\n',
    'theme/tailwind.config.cjs': 'const k = "hsl(var(--cfg-js))"\n',
    'theme/tailwind.config.mts': 'const k = "hsl(var(--cfg-mts))"\n',
    'theme/tailwind.config.cjson': '{ "k": "hsl(var(--cfg-json))" }\n',
    'theme/tailwind.config.extra.txt': 'hsl(var(--cfg-other))\n',
    'app/empty.css': '.a { margin: 0; }\n',
  }
  const { text } = await start('theme-config', files, {
    includePaths: ['app'],
    tokenSources: ['tokens/t.css', 'theme/tailwind.config.cjs', 'theme/tailwind.config.mts', 'theme/tailwind.config.cjson', 'theme/tailwind.config.extra.txt'],
  })
  expect(hasKey(text, 'cfg-js') && hasKey(text, 'cfg-mts'), '[theme config +] tailwind.config.cjs and .mts as token sources corroborate a composition')
  expect(!hasKey(text, 'cfg-json') && !hasKey(text, 'cfg-other'), '[theme config -] a .json or .txt config does not')
}

// ── 4. the `var()` consumption scan: VAR_REF_JS_RE reads .js .jsx .ts .tsx as text ──
{
  // `surface-*` is role-prefixed: a literal so named and consumed by component code is a
  // semantic token. Without consumption it carries no tier at all.
  const READ = ['js', 'jsx', 'ts', 'tsx']
  const UNREAD = ['mjs', 'cjs', 'mts', 'cts', 'json', 'md']
  const names = [...READ, ...UNREAD, 'css', 'none', 'tool', 'modules']
  const files = { 'tokens/t.css': ':root {\n' + names.map((n, i) => `--surface-${n}: #1${i.toString(16).padStart(2, '0')}000;`).join('\n') + '\n}\n' }
  const use = (n) => `const s = { color: 'var(--surface-${n})' }\n`
  ;[...READ, ...UNREAD].forEach((e) => { files[`app/u/f.${e}`] = use(e) })
  files['app/u/f.css'] = '.a { color: var(--surface-css); }\n'
  files['app/dist/f.js'] = use('tool') // a tool directory: the consumption scan enters it (#299 kept that)
  files['app/node_modules/pkg/f.js'] = use('modules') // ...but never node_modules (#299)
  const { text } = await start('consume', files, { includePaths: ['app'], tokenSources: ['tokens/t.css'] })
  const tier = (n) => /tier: (\w+)/.exec(lineOf(text, `surface-${n}`) ?? '')?.[1] ?? null
  READ.forEach((e) => expect(tier(e) === 'semantic', `[VAR_REF_JS_RE +] var(--surface-${e}) used in a .${e} file makes it semantic (got ${tier(e)})`))
  expect(tier('css') === 'semantic', '[consumption] var() used in a stylesheet makes it semantic')
  // Pinned as it is: JSTS_USAGE_RE reads .mjs/.cjs/.mts/.cts for usage, VAR_REF_JS_RE does not read them for consumption.
  UNREAD.forEach((e) => expect(tier(e) === null, `[VAR_REF_JS_RE -] var(--surface-${e}) used only in a .${e} file is not seen as consumption (got ${tier(e)})`))
  expect(tier('none') === null, '[control] an unconsumed literal carries no tier')
  expect(tier('tool') === 'semantic', '[tool dir] consumption inside app/dist is seen (the consumption scan enters tool directories)')
  expect(tier('modules') === null, `[tool dir] consumption inside app/node_modules is not (#299; got ${tier('modules')})`) // added with #299
}

// ── 5. walk order: entry by entry, each file read once ──
{
  // The walk order is visible in the order `unnamable-observed-color` skips are reported
  // (one per value, in first-seen order): an rgba() in each entry's file. Observed colours
  // used equally often are NAMED by colour value since #334, whatever the walk order, so
  // the names are the same for both include orders. One file per entry: no dependence on a
  // directory's listing order.
  const files = { 'tokens/t.css': ':root { --ink: #111111; }\n', 'first/x.css': '.a { color: #aa0001; background: rgba(1, 2, 3, 0.5); }\n', 'second/x.css': '.a { color: #aa0002; background: rgba(4, 5, 6, 0.5); }\n' }
  const ab = await start('order-ab', files, { includePaths: ['first', 'second'], tokenSources: ['tokens/t.css'] })
  const ba = await start('order-ba', files, { includePaths: ['second', 'first'], tokenSources: ['tokens/t.css'] })
  const skipOrder = (r) => (r.ret?.skipped?.files ?? []).filter((s) => s.reason === 'unnamable-observed-color').map((s) => s.file)
  const sab = skipOrder(ab), sba = skipOrder(ba)
  expect(JSON.stringify(sab) === JSON.stringify(['rgba(1, 2, 3, 0.5)', 'rgba(4, 5, 6, 0.5)']), `[order] the first-listed entry is read first, each file once (got ${JSON.stringify(sab)})`)
  expect(JSON.stringify(sba) === JSON.stringify(['rgba(4, 5, 6, 0.5)', 'rgba(1, 2, 3, 0.5)']), `[order] reversing includePaths reverses the reading order (got ${JSON.stringify(sba)})`)
  const pab = paletteOrder(ab.text), pba = paletteOrder(ba.text)
  expect(pab.includes('red-dark=#aa0001') && pab.includes('red-dark-2=#aa0002') && JSON.stringify(pab) === JSON.stringify(pba), `[order] #334: both include orders give the same names, by colour value (got ${JSON.stringify(pab)} / ${JSON.stringify(pba)})`)
}
{
  // Overlapping entries. #299 changed both assertions: a file under both a parent and a
  // child entry used to be counted twice, and the same directory named three ways (`b`,
  // `./b`, `b/`) three times. Each file is now read once.
  const files = { 'tokens/t.css': ':root { --ink: #111111; }\n', 'app/top.css': '.a { color: #aa0001; }\n', 'app/sub/in.css': '.a { color: #aa0002; }\n', 'b/x.css': '.a { color: #aa0003; }\n' }
  const nested = await start('nested', files, { includePaths: ['app', 'app/sub'], tokenSources: ['tokens/t.css'] })
  expect(seenCount(nested.text, '#aa0001') === 1 && seenCount(nested.text, '#aa0002') === 1, `[overlap] a file under a parent and a child entry is counted once (top ${seenCount(nested.text, '#aa0001')}, sub ${seenCount(nested.text, '#aa0002')})`)
  const rep = await start('repeat', files, { includePaths: ['b', './b', 'b/'], tokenSources: ['tokens/t.css'] })
  expect(seenCount(rep.text, '#aa0003') === 1, `[overlap] \`b\`, \`./b\` and \`b/\` name one directory, read once (got ${seenCount(rep.text, '#aa0003')})`)
}
{
  // An entry that does not exist is passed over; the others are still read.
  const { text } = await start('missing', { 'tokens/t.css': ':root { --ink: #111111; }\n', 'app/x.css': '.a { color: #aa0001; }\n' }, { includePaths: ['nowhere', 'app'], tokenSources: ['tokens/t.css'] })
  expect(hasColor(text, '#aa0001'), '[missing entry] a nonexistent includePaths entry is skipped and the next one is read')
}

console.log(failures ? `\n✗ start-walks: ${failures} failure(s)\n` : '\n✓ start-walks: all checks passed\n')
process.exit(failures ? 1 : 0)
