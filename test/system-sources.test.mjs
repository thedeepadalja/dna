#!/usr/bin/env node
/**
 * Issue #520 (M2-3, ADR-0006 §1) — the system sources: every place dna gets DECLARED values is
 * a source `{ id, detect(root, opts), load(root, opts) → { declared[], modes[], notes[] } }`,
 * in one registry (core/system-sources.mjs).
 *
 *   1. the registry, in its fixed order; `buildModel` loads it, and `dna start` and `dna check`
 *      build their model with `buildModel`;
 *   2. nothing outside the sources calls the Tailwind config, `@theme` or DTCG loaders: no
 *      module of the package but a source (or the loader's own module) names them;
 *   3. the code that runs a project's config (core/theme-isolate*.mjs,
 *      core/theme-config-process*.mjs, core/theme-sections.mjs) is reached only through the
 *      Tailwind source: following imports from any module of the package, directly or through
 *      others, every chain to it passes core/source-tailwind-config.mjs;
 *   4–7. one contract test per source, on a fixture: CSS custom properties, the Tailwind config
 *      (its #502 gate and disclosure line included, and no Tailwind default declared), Tailwind 4
 *      `@theme`, DTCG;
 *   8. `dna doctor` reads the Tailwind loader's outcome without the theme, as before: a theme
 *      whose values throw when read changes none of its output (pinned to dev's).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { systemSources, systemSource, loadSystemSources } from '../core/system-sources.mjs'
import { expandTokenSources } from '../core/model.mjs'
import { withExecConfig, EXEC_DISABLED_DETAIL } from '../core/exec-config.mjs'

const TW_JS = 'tailwind.config.js' // generic-ok: the theme config file the Tailwind source reads, as a fixture
const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = JSON.stringify
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-system-sources-'))
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))
const project = (name, files) => {
  const root = path.join(tmp, name)
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true })
    if (text === null) fs.mkdirSync(path.join(root, f), { recursive: true }) // a directory: unreadable as a file
    else fs.writeFileSync(path.join(root, f), text)
  }
  return root
}
const optsFor = (root, tokenSources, cfg = {}) => {
  const { files, configs } = expandTokenSources(tokenSources, root)
  return { cfg: { ...cfg, tokenSources }, files, configs, loaded: new Map() }
}

// every package module (root-relative, forward slashes) and the relative modules each imports:
// static `import … from`, `export … from`, a bare `import '…'` and a dynamic `import('…')`
// (as test/reader-contract.test.mjs and test/bind-judge.test.mjs read them)
const MODULE_DIRS = ['core', 'bin', 'mcp', 'render', 'figma', 'scripts']
const modules = ['index.mjs']
for (const d of MODULE_DIRS) {
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(PKG, dir), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const rel = `${dir}/${e.name}`
      if (e.isDirectory()) walk(rel)
      else if (/\.[cm]?js$/.test(e.name)) modules.push(rel)
    }
  }
  if (fs.existsSync(path.join(PKG, d))) walk(d)
}
const importsOf = (file) => {
  const src = fs.readFileSync(path.join(PKG, file), 'utf8')
  const out = new Set()
  for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"]+)\1/g)) out.add(path.relative(PKG, path.resolve(PKG, path.dirname(file), m[2])).split(path.sep).join('/'))
  return [...out]
}
// a module's text without its comments (a loader named in a comment is no call)
const code = (file) => fs.readFileSync(path.join(PKG, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')

// ── 1. the registry ──
{
  const ids = systemSources().map((s) => s.id)
  expect(J(ids) === J(['css-custom-properties', 'tailwind-config', 'tailwind-theme', 'dtcg', 'ts-theme', 'style-variables']), `[1] the registry, in its fixed order: CSS custom properties, the Tailwind config, @theme, DTCG, a TS/JS theme object (#570), SCSS/Less variables (#599) (both learned engine only) (got ${J(ids)})`)
  expect(Object.isFrozen(systemSources()) && systemSources() === systemSources(), '[1] one registry, frozen')
  expect(systemSources().every((s) => typeof s.id === 'string' && typeof s.detect === 'function' && typeof s.load === 'function' && Object.isFrozen(s)), '[1] every source is a frozen { id, detect, load }')
  expect(systemSource('dtcg') === systemSources()[3], '[1] systemSource(id) is the registry entry')
  const model = code('core/model.mjs')
  expect(/\bimport\s*\{[^}]*\bloadSystemSources\b[^}]*\}\s*from\s*'\.\/system-sources\.mjs'/.test(model) && /\bawait loadSystemSources\(/.test(model), '[1] buildModel loads the registry (core/model.mjs → loadSystemSources)')
  for (const f of ['core/start.mjs', 'core/lint.mjs']) expect(/\bbuildModel\(/.test(code(f)), `[1] ${f} builds its model with buildModel (${f === 'core/start.mjs' ? 'dna start' : 'dna check'})`)
}

// ── 2. nothing outside the sources calls the Tailwind, @theme or DTCG loaders ──
{
  // loader → the modules that may name it: the source, and the loader's own implementation
  const TW_OWN = ['core/source-tailwind-config.mjs', 'core/theme-isolate.mjs', 'core/theme-isolate-worker.mjs', 'core/theme-config-process.mjs', 'core/theme-config-process-child.mjs']
  const LOADERS = {
    loadTokenConfig: TW_OWN, // the Tailwind config (its child process runs it in the project's root)
    loadTokenConfigInDir: TW_OWN,
    evaluateThemeSections: TW_OWN,
    resolveThemeSections: [...TW_OWN, 'core/theme-sections.mjs'],
    readDtcgSources: ['core/source-dtcg.mjs', 'core/dtcg.mjs'], // DTCG
    THEME_COLOR_PREFIX: ['core/source-tailwind-theme.mjs'], // the @theme colour map
  }
  // core/model.mjs keeps exporting the names it exported: an `import { … } from './source-…'` and
  // an `export { … }` of them are allowed there, and nothing else
  const reexportsOnly = (file, text) => (file === 'core/model.mjs' ? text.replace(/\bimport\s*\{[^}]*\}\s*from\s*'\.\/source-[\w-]+\.mjs'/g, '').replace(/\bexport\s*\{[^}]*\}(?!\s*from)/g, '') : text)
  const hits = []
  for (const f of modules) {
    const text = reexportsOnly(f, code(f))
    for (const [name, own] of Object.entries(LOADERS)) if (!own.includes(f) && new RegExp(`\\b${name}\\b`).test(text)) hits.push(`${f} names ${name}`)
  }
  expect(!hits.length, `[2] only the sources name the Tailwind config, @theme and DTCG loaders${hits.length ? ` (got: ${hits.join('; ')})` : ''}`)
}

// ── 3. the code that runs a project's config is reached only through the Tailwind source ──
{
  const RUNS_CONFIG = new Set(['core/theme-isolate.mjs', 'core/theme-isolate-worker.mjs', 'core/theme-config-process.mjs', 'core/theme-config-process-child.mjs', 'core/theme-sections.mjs'])
  const GATE = 'core/source-tailwind-config.mjs'
  const hits = []
  for (const start of modules) {
    if (start === GATE || RUNS_CONFIG.has(start)) continue
    const seen = new Map([[start, [start]]])
    const queue = [start]
    while (queue.length) {
      const f = queue.shift()
      for (const dep of importsOf(f)) {
        if (seen.has(dep) || dep === GATE) continue // through the source: the gate is its business
        seen.set(dep, [...seen.get(f), dep])
        if (RUNS_CONFIG.has(dep)) hits.push(seen.get(dep).join(' → '))
        else if (fs.existsSync(path.join(PKG, dep))) queue.push(dep)
      }
    }
  }
  expect(!hits.length, `[3] every import chain to the config-running modules passes ${GATE}${hits.length ? ` (got: ${[...new Set(hits)].join('; ')})` : ''}`)
}

// ── 4. CSS custom properties ──
{
  const CSS = [
    ':root { --bg: #ffffff; --space-md: 16px; --a\\:b: red; }',
    '.dark { --bg: #000000; }',
    '@custom-variant dark (&:where(.dark, .dark *));',
    '@theme inline { --color-bg: var(--bg); }',
  ].join('\n') + '\n'
  const root = project('css', { 'styles/tokens.css': CSS, 'styles/broken.css': ':root { --lost: red;\n.a { color: blue\n', 'styles/dir.css': null, 'styles/notes.txt': 'x' })
  const src = systemSource('css-custom-properties')
  const opts = optsFor(root, ['styles/broken.css', 'styles/tokens.css', 'styles/notes.txt'])
  opts.files.splice(1, 0, path.join(root, 'styles/dir.css')) // a directory: a glob lists no such file, so it is handed over as one
  expect(src.detect(root, opts) && !src.detect(root, optsFor(root, ['styles/notes.txt'])), '[4] detect: a stylesheet among the token sources (a .txt alone is not)')
  const r = src.load(root, opts)
  expect(Array.isArray(r.declared) && Array.isArray(r.modes) && Array.isArray(r.notes), '[4] load → { declared[], modes[], notes[] }')
  const decl = r.declared.map((d) => `${d.name}=${d.value} @${d.context} ${d.file}:${d.line}${d.interpolated ? ' interpolated' : ''}`)
  const wantDecl = ['bg=#ffffff @:root styles/tokens.css:1', 'space-md=16px @:root styles/tokens.css:1', 'bg=#000000 @.dark styles/tokens.css:2', 'color-bg=var(--bg) @@theme inline styles/tokens.css:4']
  expect(J(decl) === J(wantDecl), `[4] declared: every definition, in source order, with where it is (got ${J(decl)})`)
  expect(J(r.modes) === J([{ text: '@custom-variant dark (&:where(.dark, .dark *))', file: 'styles/tokens.css', line: 3 }]), `[4] modes: the @custom-variant dark at-rule, named (got ${J(r.modes)})`)
  const notes = r.notes.map((n) => `${n.reason} ${n.file ?? n.prop}${n.names ? ` [${n.names}]` : ''}`)
  expect(J(notes) === J(['parse-error styles/broken.css [lost]', 'unreadable styles/dir.css', 'unsupported-token-name --a\\:b']), `[4] notes: an unparsable file (with the names it seems to declare), an unreadable one, an unsupported name (got ${J(notes)})`)
}

// ── 5. the Tailwind config ──
{
  const CONFIG = `module.exports = {
  darkMode: 'class',
  theme: {
    colors: { brand: { DEFAULT: '#123456', 600: '#0000ff' }, white: '#fff' },
    fontSize: { sm: '14px', lg: ['18px', { lineHeight: '28px' }], fluid: 'calc(1rem + 1px)' },
    spacing: { 1: '4px', 2: '0.5rem' },
    fontFamily: { sans: ['Inter', 'sans-serif'] },
    extend: { colors: { accent: '#ff00aa' }, spacing: { 7: '28px', pct: '10%' } },
  },
}
`
  const root = project('tw', { [TW_JS]: CONFIG, 'tailwind.config.cjs': 'module.exports = {}\n', 'package.json': '{}' })
  const src = systemSource('tailwind-config')
  const opts = optsFor(root, ['tailwind.config.*'])
  expect(src.detect(root, opts) && !src.detect(root, optsFor(root, ['package.json'])), '[5] detect: a theme config among the token sources')
  const r = await src.load(root, opts)
  const decl = r.declared.map((d) => `${d.kind} ${d.name}${d.px != null ? `=${d.px}` : ''}${d.stack ? `=${d.stack.items.map((i) => i.name).join(',')}` : ''}`)
  const wantDecl = ['color brand-600', 'color brand', 'color white', 'color accent', 'fontSize sm=14', 'fontSize lg=18', 'spacing 1=4', 'spacing 2=8', 'spacing 7=28', 'fontFamily sans=Inter,sans-serif']
  expect(J(decl) === J(wantDecl), `[5] declared: the theme's colours (names), type and spacing steps and font stacks, extend merged in (got ${J(decl)})`)
  expect(!r.declared.some((d) => ['red-500', 'gray-100', 'xl', 'base', '4'].includes(d.name)), '[5] declared: no Tailwind default (only what the config lists; defaults are M3)')
  expect(J(r.modes) === J([{ kind: 'darkMode', file: TW_JS, setting: { set: true, value: 'class', presets: false } }]), `[5] modes: the config's darkMode setting (got ${J(r.modes)})`)
  const notes = r.notes.map((n) => `${n.reason} ${n.file}${n.section ? ` ${n.section}` : ''}${n.key ? `.${n.key}` : ''}`)
  expect(J(notes) === J(['config-not-read tailwind.config.cjs', 'unclassified-value tailwind.config.js theme.fontSize.fluid', 'unclassified-value tailwind.config.js theme.spacing.pct']), `[5] notes: the further config not run, the values that are not lengths (got ${J(notes)})`)
  expect(r.outcome?.loaded === true && r.outcome.file === TW_JS, '[5] outcome: the loader\'s record (loaded)')

  // a config that does not load: a note, nothing declared
  const bad = project('tw-bad', { [TW_JS]: "require('./missing-plugin')\nmodule.exports = { theme: { colors: { brand: '#123456' } } }\n" })
  const b = await src.load(bad, optsFor(bad, [TW_JS]))
  expect(!b.declared.length && !b.modes.length && b.notes.length === 1 && b.notes[0].reason === 'config-load-error' && /missing-plugin/.test(b.notes[0].detail), `[5] a config that does not load: one config-load-error note naming why, nothing declared (got ${J(b.notes)})`)

  // #502 — exec disabled: nothing runs, the theme is named as not loaded
  const off = await withExecConfig(false, () => src.load(root, opts))
  expect(!off.declared.length && off.notes[0]?.reason === 'config-load-error' && off.notes[0]?.detail === EXEC_DISABLED_DETAIL, '[5] --no-exec-config: nothing declared, the config named "not loaded (exec disabled)"')

  // #502 — the disclosure line: on stderr, once per file per process, before anything runs; and
  // none with execution off (a fresh process each, so no earlier load has announced it)
  const SRC_URL = pathToFileURL(path.join(PKG, 'core', 'source-tailwind-config.mjs')).href
  const EXEC_URL = pathToFileURL(path.join(PKG, 'core', 'exec-config.mjs')).href
  const run = (off) => spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { TAILWIND_CONFIG } from ${J(SRC_URL)}
    import { setExecConfig } from ${J(EXEC_URL)}
    ${off ? 'setExecConfig(false)' : ''}
    const o = { configs: [${J(path.join(root, TW_JS))}] }
    const a = await TAILWIND_CONFIG.load(${J(root)}, o)
    const b = await TAILWIND_CONFIG.load(${J(root)}, o)
    process.stdout.write(JSON.stringify([a.declared.length, b.declared.length]))
  `], { cwd: root, encoding: 'utf8' })
  const on = run(false)
  expect(on.status === 0 && on.stderr === "dna: loading tailwind.config.js (this runs the file's code)\n" && on.stdout === '[10,10]', `[5] the #502 line, once per file, on stderr only (got stderr ${J(on.stderr)}, stdout ${J(on.stdout)})`)
  const quiet = run(true)
  expect(quiet.status === 0 && quiet.stderr === '' && quiet.stdout === '[0,0]', `[5] with execution off: no line and nothing read (got stderr ${J(quiet.stderr)}, stdout ${J(quiet.stdout)})`)
}

// ── 6. Tailwind 4 @theme ──
{
  const CSS = [
    ':root { --primary: #112233; --ocean: #003366; --brand: var(--ocean); }',
    '@theme inline { --color-primary: var(--primary); --color-ocean: var(--ocean); --color-brand: var(--brand); }',
    '@theme { --color-accent: #ff8800; --spacing: 0.25rem; --color-: red; }',
    '@media (min-width: 1px) { @theme { --color-nested: #000; } }',
  ].join('\n') + '\n'
  const root = project('tw4', { 'styles/app.css': CSS, 'styles/plain.css': ':root { --color-x: red; }\n' })
  const src = systemSource('tailwind-theme')
  const loadedFor = (files) => { const o = optsFor(root, files); o.loaded.set('css-custom-properties', systemSource('css-custom-properties').load(root, o)); return o }
  const opts = loadedFor(['styles/app.css'])
  expect(src.detect(root, opts) && !src.detect(root, loadedFor(['styles/plain.css'])) && !src.detect(root, optsFor(root, ['styles/app.css'])), '[6] detect: an @theme definition among the CSS source\'s (none without that source\'s result)')
  const r = src.load(root, opts)
  const decl = r.declared.map((d) => `${d.name}→${d.stem}${d.bridge ? ' bridge' : ''} ${d.file}:${d.line}`)
  const wantDecl = ['color-primary→primary bridge styles/app.css:2', 'color-ocean→ocean bridge styles/app.css:2', 'color-brand→brand bridge styles/app.css:2', 'color-accent→accent styles/app.css:3']
  expect(J(decl) === J(wantDecl), `[6] declared: each top-level @theme colour with its class stem and whether it is a bridge (got ${J(decl)})`)
  expect(!r.modes.length && !r.notes.length, '[6] modes and notes: empty (the CSS source names the stylesheet and @custom-variant)')
  expect(J([...r.outcome.referencedApartFromBridges]) === J(['ocean']), `[6] outcome: the names referred to apart from the bridges (got ${J([...r.outcome.referencedApartFromBridges])})`)
}

// ── 7. DTCG ──
{
  const LIGHT = { color: { $type: 'color', brand: { $value: '#3366cc' }, bg: { $value: '#ffffff' } }, spacing: { $type: 'dimension', md: { $value: { value: 16, unit: 'px' } } }, odd: { $type: 'duration', fast: { $value: { value: 100, unit: 'ms' } } } }
  const DARK = { color: { $type: 'color', brand: { $value: '#99bbff' }, bg: { $value: '#000000' } }, spacing: { $type: 'dimension', md: { $value: { value: 16, unit: 'px' } } } }
  const root = project('dtcg', { 'tokens/light.tokens.json': J(LIGHT), 'tokens/dark.tokens.json': J(DARK), 'tokens/broken.tokens.json': '{', 'a.css': ':root{}' })
  const src = systemSource('dtcg')
  const opts = optsFor(root, ['tokens/light.tokens.json', 'tokens/dark.tokens.json', 'tokens/broken.tokens.json'])
  expect(src.detect(root, opts) && !src.detect(root, optsFor(root, ['a.css'])), '[7] detect: a JSON token file among the token sources')
  const r = src.load(root, opts)
  const decl = r.declared.map((d) => `${d.name} ${d.axis} ${d.file}`)
  expect(J(decl) === J(['color-brand palette tokens/light.tokens.json', 'color-bg palette tokens/light.tokens.json', 'spacing-md spacing tokens/light.tokens.json']), `[7] declared: every token recorded, in document order, from the first of two mode files (got ${J(decl)})`)
  expect(r.modes.length === 1, `[7] modes: the two files are two modes of one set (got ${J(r.modes)})`)
  const notes = r.notes.map((n) => `${n.reason} ${n.file}`)
  expect(J(notes) === J(['parse-error tokens/broken.tokens.json', 'unsupported-token-type tokens/light.tokens.json odd.fast']), `[7] notes: a token of a type dna does not read, a file that does not parse (got ${J(notes)})`)
  expect(r.outcome.tokens === r.declared && r.outcome.skips === r.notes, '[7] outcome: the reader\'s record, whose tokens and skips ARE declared and notes')
}

// ── 8. dna doctor gets the Tailwind loader's outcome only, as before #520 ──
// (review round 1) A theme that LOADS but whose values throw when read — a Symbol in `spacing`,
// a null-prototype object in `fontSize` — is "not loaded" to `buildModel` (`readTheme`,
// core/source-tailwind-config.mjs), but doctor never read the theme: its theme-config and
// token-scopes checks say what they said on dev (7679d3d9), pinned here.
{
  const root = project('doctor-theme-throws', {
    [TW_JS]: "module.exports = { darkMode: 'class', theme: { spacing: { a: Symbol('x') }, fontSize: { b: Object.create(null) } } }\n",
    'styles/tokens.css': ':root { --bg: #fff; }\n.dark { --bg: #000; }\n',
    'ds-lint.config.json': J({ engine: 'old', includePaths: ['styles'], tokenSources: ['styles/tokens.css', TW_JS] }) + '\n', // #694: the old engine, as on dev
  })
  const doctor = (...args) => spawnSync(process.execPath, [path.join(PKG, 'bin', 'dna.mjs'), 'doctor', ...args], { cwd: root, encoding: 'utf8' })
  const text = doctor().stdout
  const json = JSON.parse(doctor('--json').stdout)
  const WANT_TS_LINE = "  ⚠ token-scopes: 1 custom property is declared with more than one value and the ds-lint config sets no \"tokenScopes\" key — `dna start` records the last one declared outside the dark-mode variant \".dark\" (tailwind.config.js darkMode: \'class\') or @media (prefers-color-scheme: dark)"
  const WANT_TS_JSON = {"id":"token-scopes","status":"warn","detail":"1 custom property is declared with more than one value and the ds-lint config sets no \"tokenScopes\" key — `dna start` records the last one declared outside the dark-mode variant \".dark\" (tailwind.config.js darkMode: 'class') or @media (prefers-color-scheme: dark): bg","fix":"add \"tokenScopes\": { \"prefer\": [\".dark\"] } to ds-lint.config.json, then run `dna start` — it reads 1 of them from .dark instead; or, to keep the values read now and record that choice, add \"tokenScopes\": { \"prefer\": [\":root\"] }","redefinedTokens":[{"name":"bg","value":"#fff","context":":root","file":"styles/tokens.css","line":1,"reason":"last-declared-outside-dark-mode","passed":[{"context":".dark","file":"styles/tokens.css","line":2,"how":"selector"}],"others":[{"value":"#000","definitions":[{"context":".dark","file":"styles/tokens.css","line":2}]}]}],"tokenScopesHint":{"suggestions":[{"entry":".dark","snippet":"\"tokenScopes\": { \"prefer\": [\".dark\"] }","count":1,"names":["bg"],"contexts":[".dark"]}],"keep":{"entry":":root","snippet":"\"tokenScopes\": { \"prefer\": [\":root\"] }"},"unreachable":[],"unspellable":[],"lines":["to record another value, add this to ds-lint.config.json, then run `dna start`:","  \"tokenScopes\": { \"prefer\": [\".dark\"] } — reads 1 property from .dark instead: --bg","to keep the values read now and record that choice: add \"tokenScopes\": { \"prefer\": [\":root\"] } to ds-lint.config.json"]},"darkModeVariant":{"variant":"\".dark\" (tailwind.config.js darkMode: 'class') or @media (prefers-color-scheme: dark)","selector":".dark","config":"tailwind.config.js","declared":"'class'","notRead":null,"applied":true}} // generic-ok: dna doctor output as printed on dev, naming the fixture theme config
  expect(!/theme-config/.test(text) && !json.checks.some((c) => c.id === 'theme-config'), '[8] doctor: no theme-config line or check — the config loads, as on dev')
  expect(text.split('\n').includes(WANT_TS_LINE), `[8] doctor: the token-scopes line as on dev, darkMode 'class' read (got ${J(text.split('\n').find((l) => /token-scopes/.test(l)))})`)
  const got = json.checks.find((c) => c.id === 'token-scopes')
  expect(J(got) === J(WANT_TS_JSON), `[8] doctor --json: the token-scopes check as on dev (got ${J(got)})`)
}

// ── the registry end to end: each result, or null for a source that does not detect ──
{
  const root = project('all', { 'styles/a.css': ':root { --x: #fff; }\n' })
  const loaded = await loadSystemSources(root, optsFor(root, ['styles/a.css']))
  expect(J([...loaded].map(([id, r]) => [id, r ? r.declared.length : null])) === J([['css-custom-properties', 1], ['tailwind-config', null], ['tailwind-theme', null], ['dtcg', null], ['ts-theme', null], ['style-variables', null]]), `[1] loadSystemSources: every source in order, null where it does not detect (got ${J([...loaded].map(([id, r]) => [id, r && r.declared.length]))})`)
}

if (failures) { console.log(`✗ system sources — ${failures} failure(s).`); process.exit(1) }
console.log('✓ system sources — declared values come from the registry\'s sources, and only the Tailwind source reaches the code that runs a config.')
