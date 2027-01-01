#!/usr/bin/env node
/**
 * Issue #754 — learned engine, closed type-size axis: a built-in size class is a finding also when one
 * of the project's own type tokens holds its px, and the finding names the token.
 *
 *   [found]     text-sm (body, 14px) and md:text-lg (display-xs, 18px) are errors that name the token,
 *               with no `dna allow type` command; text-xl (no token) is worded as on 0.2.45
 *   [tokens]    two tokens at the px are both named; a token the identity does not record is named; an
 *               observed step's made-up name never is
 *   [level]     warn at warn; the same findings from `learn.closed` alone
 *   [legal]     a type primitive, the token's own class, a size name the theme declares (as a length, or
 *               as a var() dna does not read), a guessed px, an open axis
 *   [config4]   Tailwind 4 with a JS config (`@config`): a size `@theme` sets, read or not, is legal;
 *               one it does not set is found
 *   [forms]     variants, `!`, a line-height modifier, `@apply`
 *   [allow]     `dna allow type` keeps the class, in the files it covers
 *   [ignore]    a ds-lint-ignore naming builtin-type-size covers the finding
 *   [names]     a radius or spacing step named `sm` does not make text-sm a declared size
 *   [diff]      a class the change adds blocks; one already there does not; a change that adds the token too still blocks
 *   [old]       the old engine is untouched
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runLint } from '../core/index.mjs'
import { SHOWN_VALUE } from '../core/rules.mjs'
import { themeSizeUnread } from '../core/source-tailwind-theme.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail !== undefined) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\na built-in size class at a type token\'s px, on a closed type axis (issue #754)')

const CONFIG = ['ds-lint', 'config', 'json'].join('.') // the fixture's dna config file name
const TW = ['tailwind', 'config', 'js'].join('.') // the fixture's theme config file name
const tmps = []
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const run = (cmd, args, cwd) => { const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); return { code: r.status, out: r.stdout, err: r.stderr } }
const dna = (cwd, ...args) => run(process.execPath, [BIN, ...args], cwd)
async function lint(root) {
  const log = console.log, err = console.error, write = process.stderr.write
  console.log = () => {}; console.error = () => {}; process.stderr.write = () => true
  let r
  try { r = await runLint({ root, audit: true }) } finally { console.log = log; console.error = err; process.stderr.write = write }
  return [...r.errors.map((f) => ({ ...f, severity: 'error' })), ...r.warnings.map((f) => ({ ...f, severity: 'warn' }))]
    .map((f) => ({ severity: f.severity, rule: f.rule, file: f.file, value: f.value, shown: f[SHOWN_VALUE] ?? f.value }))
}
const of = (fs_, raw) => fs_.filter((f) => f.value.startsWith(raw))
const show = (fs_) => fs_.map((f) => `${f.severity} ${f.rule} ${f.file} ${f.shown}`).join('\n')

const theme = (fontSize, extra = '') => `module.exports = { content: ['./app/**/*.{ts,tsx}'], theme: { extend: { ${extra}fontSize: { ${fontSize} } } } }\n`
const TOKENS = "'display-xs': ['18px', { lineHeight: '26px' }], body: ['14px', { lineHeight: '22px' }]"
const identity = (type, extra = '') => `palette:\n  brand: { value: "#e8f1eb", from: code }\nscales:\n  type:\n${type.map((l) => `    ${l}\n`).join('')}${extra}  spacing: { value: "4", from: code }\nfamilies:\n  allowed: []\n`
const TYPE = ['display-xs: { value: "18", from: code }', 'body: { value: "14", from: code }']
const PROBE = 'app/pages/Probe.tsx'
const FILES = {
  'package.json': JSON.stringify({ name: 'probe-app', private: true, dependencies: { react: '18.3.1', tailwindcss: '3.4.17' } }),
  [TW]: theme(TOKENS),
  'app/styles/globals.css': '@tailwind base;\n@tailwind utilities;\n',
  'app/components/Note.tsx': 'export const Note = () => <p className="text-sm">a type primitive</p>\n',
  [PROBE]: `export function Probe() {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">built-in size at the body token's value</p>
      <p className="hover:bg-brand md:text-lg">built-in size at the display-xs token's value</p>
      <p className="text-xl">built-in size no token holds (control)</p>
      <p className="text-body">the token's class</p>
    </div>
  )
}
`,
  '.dna/identity.yaml': identity(TYPE),
}
const UTIL_OFF = { 'unknown-utility': { severity: 'off' }, 'contradicting-utilities': { severity: 'off' } }
const BASE = { includePaths: ['app'], excludePaths: [], tokenSources: ['app/styles/globals.css', 'tailwind.config.*'], scale: 4 }
const ROLE = { 'typography-role': { severity: 'off', allowFiles: ['app/components'] } }
const rules = (severity) => ({ ...BASE, rules: { ...(severity ? { 'builtin-type-size': { severity } } : {}), ...ROLE, ...UTIL_OFF } })
const CLOSED = rules('error')
function project(tag, { files = {}, config = CLOSED } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dna-754-${tag}-`))
  tmps.push(root)
  for (const [f, c] of Object.entries({ ...FILES, ...files })) if (c != null) w(root, f, c)
  w(root, CONFIG, JSON.stringify(config, null, 2))
  return root
}
const page = (cls) => ({ [PROBE]: `export const P = () => <p className="${cls}">p</p>\n` })
const audit = (tag, opts) => lint(project(tag, opts))

try {
  // ── [found] ──────────────────────────────────────────────────────────────────────────────────
  const XL_0245 = 'text-xl (20px) → unusual value; to keep it: dna allow type 20 --why "…" (a framework default, which the config does not take as the project\'s own here (a closed axis, or an old-engine rule it turns on): legal only when the project declares or adopts it, never by use alone; 1 use in 1 file)'
  {
    const r = await audit('found')
    const sm = of(r, 'text-sm'), lg = of(r, 'md:text-lg')
    expect(sm.length === 1 && sm[0].rule === 'unusual-value' && sm[0].severity === 'error' && sm[0].file === PROBE, '[found] text-sm at the body token\'s 14px is an unusual-value error', show(r))
    expect(lg.length === 1 && lg[0].rule === 'unusual-value' && lg[0].severity === 'error', '[found] ...and so is md:text-lg at the display-xs token\'s 18px', show(r))
    expect(/use the "body" type token/.test(sm[0]?.shown) && /use the "display-xs" type token/.test(lg[0]?.shown), '[found] each message names the token to use', show([...sm, ...lg]))
    expect(sm.length && lg.length && [...sm, ...lg].every((f) => !/dna allow/.test(f.shown)), '[found] neither offers `dna allow`', show([...sm, ...lg]))
    expect(of(r, 'text-xl')[0]?.shown === XL_0245, '[found] text-xl, which no token holds, is worded as on 0.2.45', of(r, 'text-xl')[0]?.shown)
    expect(r.length === 3, '[found] nothing else is a finding: the token\'s own class, and text-sm in a type primitive (allowFiles), are legal', show(r))
    const json = JSON.parse(dna(tmps.at(-1), 'check', '--audit', '--only=lint', '--json').out)
    const f = JSON.stringify(json)
    expect(/use the \\"body\\" type token/.test(f), '[found] --json carries the message with the token')
  }

  // ── [tokens] ─────────────────────────────────────────────────────────────────────────────────
  {
    const two = of(await audit('two', { files: { ...page('text-sm'), [TW]: theme(`${TOKENS}, caption: '14px'`), '.dna/identity.yaml': identity([...TYPE, 'caption: { value: "14", from: code }']) } }), 'text-sm')
    expect(two.length === 1 && two[0].shown.includes('use one of your type tokens ("body", "caption")'), '[tokens] two tokens at the px are both named', show(two))
    const tw4 = await audit('tw4', { files: { [TW]: null, ...page('text-sm text-body'), 'package.json': JSON.stringify({ name: 'tw4', private: true, dependencies: { tailwindcss: '4.1.0' } }), 'app/styles/globals.css': '@import "tailwindcss";\n@theme { --text-body: 14px; }\n', '.dna/identity.yaml': 'palette:\n  brand: { value: "#e8f1eb", from: code }\nscales:\n  spacing: 4\nfamilies:\n  allowed: []\n' } })
    expect(tw4.length === 1 && tw4[0].value.startsWith('text-sm') && tw4[0].shown.includes('use the "body" type token'), '[tokens] Tailwind 4: a token @theme declares and the identity does not record is named', show(tw4))
    const seen = of(await audit('seen', { files: { ...page('text-sm'), [TW]: theme("lead: '18px'"), 'app/styles/tokens.scss': '$font-size-note: 14px;\n', '.dna/identity.yaml': identity(['lead: { value: "18", from: code }', 'step-14: { value: "14", from: code }   # seen 42×']) } }), 'text-sm')
    expect(seen.length === 1 && !seen[0].shown.includes('step-14') && seen[0].shown.includes('use a type token from your scale'), '[tokens] a size only an SCSS variable declares: a finding, and an observed step\'s made-up name is not offered', show(seen))
  }

  // ── [level] ──────────────────────────────────────────────────────────────────────────────────
  {
    const warn = await audit('warn', { config: rules('warn') })
    expect(of(warn, 'text-sm')[0]?.severity === 'warn' && of(warn, 'md:text-lg')[0]?.severity === 'warn', '[level] builtin-type-size at warn: both are warnings', show(warn))
    const err = (await audit('rule')).map((f) => f.shown).join('\n')
    const learn = await audit('learn', { config: { ...rules(null), learn: { closed: ['fontSize'] } } })
    expect(learn.length === 3 && learn.every((f) => f.severity === 'error') && learn.map((f) => f.shown).join('\n') === err, '[level] "learn": { "closed": ["fontSize"] } with no builtin-type-size entry: the same findings, at error', show(learn))
  }

  // ── [legal] ──────────────────────────────────────────────────────────────────────────────────
  {
    for (const [tag, config] of [['open', rules(null)], ['opened', { ...CLOSED, learn: { closed: { fontSize: false } } }]]) {
      const r = await audit(tag, { config })
      expect(!r.length, `[legal] ${tag}: an open type axis has no finding`, show(r))
    }
    for (const [what, sm] of [['14px', "'14px'"], ['a [size, line height] pair', "['14px', '20px']"], ['var(--fs-sm), which dna does not read', "'var(--fs-sm)'"]]) {
      const r = await audit('override', { files: { ...page('text-sm'), [TW]: theme(`${TOKENS}, sm: ${sm}`), 'app/styles/globals.css': ':root { --font-size-note: 14px; --fs-sm: 14px; }\n' } })
      expect(!r.length, `[legal] the theme declares fontSize.sm as ${what}: text-sm is its own size`, show(r))
    }
    for (const [what, css] of [['14px', '--text-sm: 14px;'], ['var(--fs-sm)', '--text-sm: var(--fs-sm);']]) {
      const r = await audit('override4', { files: { ...page('text-sm'), [TW]: null, 'app/styles/globals.css': `@import "tailwindcss";\n:root { --fs-sm: 14px; }\n@theme { --text-body: 14px; ${css} }\n` } })
      expect(!r.length, `[legal] Tailwind 4: @theme declares --text-sm as ${what}: text-sm is its own size`, show(r))
    }
    const unread = await audit('section', { files: { ...page('text-sm'), [TW]: `module.exports = { content: ['./app/**/*.{ts,tsx}'], theme: { extend: { fontSize: async () => ({ sm: '14px' }) } } }\n` } })
    expect(!of(unread, 'text-sm').length, '[legal] a theme.fontSize dna does not read may declare sm: nothing is accused', show(unread))
    const preset = await audit('preset', { files: { ...page('text-sm'), [TW]: theme(TOKENS).replace('content:', 'presets: [{}], content:') } })
    expect(!preset.length, '[legal] a preset whose theme is not read: the 14px of text-sm is a guess, and accuses nothing', show(preset))
  }

  // ── [config4] ────────────────────────────────────────────────────────────────────────────────
  {
    const TW4 = JSON.stringify({ name: 'tw4', private: true, dependencies: { tailwindcss: '4.1.0' } })
    const css = (sm) => `@import "tailwindcss";\n@config "../../${TW}";\n@theme { --text-body: 14px; ${sm} }\n:root { --fs: 13px; }\n`
    const at = (sm, fontSize = '') => audit('config4', { files: { ...page('text-sm'), 'package.json': TW4, [TW]: theme(fontSize), 'app/styles/globals.css': css(sm) } })
    for (const sm of ['--text-sm: var(--fs);', '--text-sm: calc(1rem - 1px);', '--text-sm: clamp(12px, 1vw, 14px);', '--text-sm: 14px; } @theme inline { --text-sm: var(--fs);', '--text-*: initial; --text-sm: var(--fs);', '--text-sm: 14px;']) {
      const r = await at(sm)
      expect(!r.length, `[config4] ${sm} text-sm is the project's own size`, show(r))
    }
    const own = await at('--text-sm: var(--fs);', TOKENS)
    expect(!own.length, '[config4] ...also with the type tokens in the JS config', show(own))
    const unset = await at('--text-lg: var(--fs);')
    expect(unset.length === 1 && unset[0].severity === 'error' && unset[0].value.startsWith('text-sm') && unset[0].shown.includes('use the "body" type token'), '[config4] a size @theme does not set is found, and names the token', show(unset))
    const plain = await at('} :root { --text-sm: var(--fs);')
    expect(of(plain, 'text-sm').length === 1, '[config4] ...nor does a --text-sm outside @theme, which Tailwind does not read, declare the size', show(plain))
    const defs = (...ds) => new Map([['text-sm', ds.map((d) => ({ segments: ['@theme'], ...d }))]])
    expect(!themeSizeUnread(defs({ value: '14px' }), 'sm') && themeSizeUnread(defs({ value: 'var(--fs)' }), 'sm') && themeSizeUnread(defs({ value: '14px', interpolated: true }), 'sm') && !themeSizeUnread(defs({ value: 'var(--fs)' }), 'lg'), '[config4] themeSizeUnread: a length is read; var() and an interpolated value are not')
  }

  // ── [forms] ──────────────────────────────────────────────────────────────────────────────────
  {
    const r = await audit('forms', { files: { ...page('text-sm/6 dark:hover:text-sm data-[state=open]:text-sm !text-sm'), 'app/styles/note.css': '.note { @apply text-sm; }\n' } })
    for (const raw of ['text-sm', 'dark:hover:text-sm', 'data-[state=open]:text-sm', '!text-sm']) expect(of(r, `${raw} (14px)`).some((f) => f.file === PROBE && f.shown.includes('"body"')), `[forms] ${raw === 'text-sm' ? 'text-sm/6' : raw} is found`, show(r))
    expect(r.some((f) => f.file === 'app/styles/note.css' && f.value.startsWith('text-sm') && f.shown.includes('"body"')), '[forms] @apply text-sm in a stylesheet is found', show(r))
  }

  // ── [allow] ──────────────────────────────────────────────────────────────────────────────────
  {
    const root = project('allow')
    w(root, '.dna/decisions.jsonl', '')
    const a = dna(root, 'allow', 'type', '14', '--in', PROBE, '--why', 'legacy page')
    const b = dna(root, 'allow', 'type', '20', '--everywhere', '--why', 'hero')
    w(root, 'app/pages/Other.tsx', 'export const O = () => <p className="text-sm text-xl">o</p>\n')
    const r = await lint(root)
    expect(a.code === 0 && b.code === 0 && !r.some((f) => f.file === PROBE && /^text-(sm|xl)/.test(f.value)), '[allow] a size kept with dna allow type is legal where the allow holds, beside a token of the same px too', a.out + a.err + b.out + b.err + show(r))
    const other = of(r, 'text-sm')
    expect(other.length === 1 && other[0].file === 'app/pages/Other.tsx' && other[0].shown.includes('use the "body" type token'), '[allow] ...and a finding that names the token in a file it does not cover (the adopted entry is no token to use)', show(r))
  }

  // ── [ignore] ─────────────────────────────────────────────────────────────────────────────────
  {
    const src = (rule) => ({ [PROBE]: `export const P = () => (\n  // ds-lint-ignore-next-line ${rule} — legacy\n  <p className="text-sm">p</p>\n)\n` })
    for (const rule of ['builtin-type-size', 'unusual-value']) { const r = await audit('ignore', { files: src(rule) }); expect(!r.length, `[ignore] an ignore naming ${rule} covers it`, show(r)) }
    const other = await audit('ignore-other', { files: src('off-grid-spacing') })
    expect(of(other, 'text-sm').length === 1, '[ignore] one naming another axis\'s rule does not', show(other))
  }

  // ── [names] ──────────────────────────────────────────────────────────────────────────────────
  {
    const r = await audit('names', { files: { ...page('text-sm'), [TW]: theme(TOKENS, "borderRadius: { sm: '4px' }, spacing: { sm: '8px' }, "), '.dna/identity.yaml': identity(TYPE, '  radius:\n    sm: { value: "4", from: code }\n') } })
    expect(of(r, 'text-sm').length === 1, '[names] radius and spacing steps named sm do not declare the size text-sm', show(r))
  }

  // ── [diff] ───────────────────────────────────────────────────────────────────────────────────
  {
    const root = project('diff')
    const git = (...a) => run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], root)
    git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'base')
    const src = fs.readFileSync(path.join(root, PROBE), 'utf8')
    w(root, PROBE, src.replace('<p className="text-sm">', '<p id="note" className="text-sm">'))
    const kept = dna(root, 'check', '--only=lint')
    expect(kept.code === 0 && !/ERROR/.test(kept.out), '[diff] a changed line that already had the class: an existing finding, not blocking', kept.out + kept.err)
    w(root, PROBE, src)
    w(root, 'app/pages/New.tsx', 'export const N = () => <p className="text-sm">n</p>\n')
    git('add', '-A')
    const added = dna(root, 'check', '--only=lint')
    expect(added.code === 1 && /ERROR\s+unusual-value.*New\.tsx.*text-sm \(14px\).*use the "body" type token/.test(added.out), '[diff] a class the change adds is an error', added.out + added.err)
    // the change that declares the token beside a use of the class does not make the class legal
    git('reset', '-q', '--hard')
    w(root, TW, theme(`${TOKENS}, hero: '20px'`)); w(root, '.dna/identity.yaml', identity([...TYPE, 'hero: { value: "20", from: code }']))
    w(root, 'app/pages/New.tsx', 'export const N = () => <p className="text-xl">n</p>\n')
    git('add', '-A')
    const both = dna(root, 'check', '--only=lint')
    expect(both.code === 1 && /ERROR\s+unusual-value.*text-xl \(20px\).*use the "hero" type token/.test(both.out), '[diff] a change that adds the token too: the class is still an error, and names it', both.out + both.err)
  }

  // ── [old] ────────────────────────────────────────────────────────────────────────────────────
  {
    const r = await audit('old', { config: { ...CLOSED, engine: 'old' } })
    expect(r.length === 3 && r.every((f) => f.rule === 'builtin-type-size') && of(r, 'text-sm')[0]?.shown === 'text-sm (Tailwind default 14px) bypasses your type scale — use the "body" type token instead', '[old] the old engine\'s findings are unchanged', show(r))
  }
} finally { for (const t of tmps) fs.rmSync(t, { recursive: true, force: true }) }
console.log(failures ? `\n✗ builtin-size-token-754 — ${failures} failure(s)` : '\n✓ builtin-size-token-754 — all checks passed')
process.exit(failures ? 1 : 0)
