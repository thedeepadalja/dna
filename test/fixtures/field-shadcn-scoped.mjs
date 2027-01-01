/**
 * Issue #357 — a project shaped like the commonest modern setup, and the one way its output is
 * captured, so it can be compared between two dna versions at a release run
 * (test/field-shadcn-scoped.test.mjs asserts what it pins, one named assertion per behaviour).
 *
 * The shape: shadcn on Tailwind 3 (`:root` and `.dark` inside `@layer base`, HSL channels,
 * `darkMode: ['class']`, colours as `hsl(var(--x))`); a scoped app area (src/app/app.css,
 * `.app { … }`) that redefines two tokens, adds its own and carries inline ignores (reasoned,
 * and one with no reason); `includePaths` narrower than `tokenSources`; `ledgerDir` (#685: DNA_LEDGER_DIR); a provenance
 * seed (exact rules, a glob, a line whose value is a slash join, a rule with a slash in its
 * name); a committed ledger (severity, allow and ignore lines); a few components, one off-grid
 * spacing value, one raw hex, raw `rgba()` in CSS and in a `style` object.
 *
 * `tokenSources` lists src/index.css before the src/**\/*.css glob. That fixes the order the
 * two stylesheets are read in (the global theme first, then the scoped override), which decides
 * the value of a token both declare. It is the documented way (README, "Which files dna
 * reads"): the files one glob matches are read in project path order (#385, the same on
 * every machine), and a glob alone would read src/app/app.css BEFORE src/index.css, so the
 * global theme would win over the scoped override.
 *
 * The capture runs, in one scratch git repository, with no user or system git config and fixed
 * commit dates: `dna start`, `dna start --force`, `dna check --audit` and `dna doctor`, then the
 * steps the 0.2.24 fixes are pinned on (a BOM config, a commit to a token source outside
 * `includePaths`, then one to the theme config, reached only through a glob (#385), a
 * space-form `--base`, an unknown `--only`, `dna allow` with a seed,
 * `dna hook install` under `core.hooksPath`, a `chromePath` that does not exist). Paths, dates
 * and ages are normalised; doctor's machine lines (`typescript`, `which-dna`) are left out.
 *
 *   node test/fixtures/field-shadcn-scoped.mjs <path to a dna bin/dna.mjs>          # prints the capture as JSON
 *   node test/fixtures/field-shadcn-scoped.mjs <path to a dna bin/dna.mjs> --text   # the same, one `=== <name>` section each
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// The fixture project's own source folder and theme config: the Vite + shadcn layout it reproduces.
export const SRC = 'src' // generic-ok: the fixture project's own source folder (the shadcn layout it reproduces), not a consumer path
const THEME_CONFIG = 'tailwind.config.js' // generic-ok: the fixture project's theme config, matched by model.mjs's own tailwind.config.[cm]?[jt]s discovery

const J = (v) => JSON.stringify(v, null, 2) + '\n'
const lines = (...l) => l.join('\n') + '\n'
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n'

export const CONFIG = {
  engine: 'old', // #694: the field report's checks are the old engine's (learned is the default)
  includePaths: [`${SRC}/app`, `${SRC}/features`],
  tokenSources: [`${SRC}/index.css`, `${SRC}/**/*.css`, 'tailwind.config.*'],
  provenanceSeed: 'docs/token-provenance.jsonl',
  inventory: { dirs: [`${SRC}/features`] },
  rules: {
    'ghost-tokens': { allow: { ring: 'focus ring, read by the component library at runtime', 'app-sidebar': 'set on the sidebar shell from data' } },
  },
}

export const SEED = 'docs/token-provenance.jsonl'
export const SEED_ROWS = [
  { rule: 'palette.primary', from: 'design', at: '2026-01-15', reason: 'brand primary, from the design review' },
  { rule: 'palette.card', from: 'design', at: '2026-01-15', reason: 'surface token from the kit' },
  { rule: 'palette.muted*', from: 'design', at: '2026-02-01', reason: 'the muted family' },
  { rule: 'palette.border', from: 'design', at: '2026-02-01', value: '214 32% 91% / 240 4% 16%', reason: 'light / dark border' },
  { rule: 'palette.background/foreground', from: 'design', at: '2026-02-01', reason: 'the page pair' },
]

// What an earlier `dna check` on a teammate's clone wrote and committed.
export const LEDGER_ROWS = [
  { ts: '2026-03-02T09:00:00.000Z', type: 'severity', rule: 'ghost-tokens', scope: 'warn', reason: 'audit-only, non-gating' },
  { ts: '2026-03-02T09:00:00.000Z', type: 'allow', rule: 'ghost-tokens', scope: '--app-sidebar', reason: 'set on the sidebar shell from data' },
  { ts: '2026-03-02T09:00:00.000Z', type: 'ignore', rule: 'color-family-allowlist', scope: `${SRC}/app/app.css`, value: 'box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05)', reason: 'overlay scrim agreed with design' },
]

export const FILES = {
  'package.json': J({ name: 'fixture-field-shadcn-scoped', version: '1.0.0', private: true, type: 'module' }),
  'ds-lint.config.json': J(CONFIG),
  [THEME_CONFIG]: lines(
    "/** @type {import('tailwindcss').Config} */",
    'export default {',
    "  darkMode: ['class'],",
    "  content: ['./index.html', './src/**/*.{ts,tsx}'],",
    '  theme: {',
    '    extend: {',
    '      colors: {',
    "        border: 'hsl(var(--border))',",
    "        ring: 'hsl(var(--ring))',",
    "        background: 'hsl(var(--background))',",
    "        foreground: 'hsl(var(--foreground))',",
    "        primary: { DEFAULT: 'hsl(var(--primary))', foreground: 'hsl(var(--primary-foreground))' },",
    "        secondary: { DEFAULT: 'hsl(var(--secondary))', foreground: 'hsl(var(--secondary-foreground))' },",
    "        destructive: { DEFAULT: 'hsl(var(--destructive))' },",
    "        muted: { DEFAULT: 'hsl(var(--muted))', foreground: 'hsl(var(--muted-foreground))' },",
    "        accent: { DEFAULT: 'hsl(var(--accent))' },",
    "        card: { DEFAULT: 'hsl(var(--card))', foreground: 'hsl(var(--card-foreground))' },",
    '      },',
    '      borderRadius: {',
    "        lg: 'var(--radius)',",
    "        md: 'calc(var(--radius) - 2px)',",
    "        sm: 'calc(var(--radius) - 4px)',",
    '      },',
    '    },',
    '  },',
    '  plugins: [],',
    '}',
  ),
  [`${SRC}/index.css`]: lines(
    '@tailwind base;',
    '@tailwind components;',
    '@tailwind utilities;',
    '',
    '@layer base {',
    '  :root {',
    '    --background: 0 0% 100%;',
    '    --foreground: 240 10% 4%;',
    '    --card: 0 0% 100%;',
    '    --card-foreground: 240 10% 4%;',
    '    --primary: 221 83% 53%;',
    '    --primary-foreground: 210 40% 98%;',
    '    --secondary: 210 40% 96%;',
    '    --secondary-foreground: 222 47% 11%;',
    '    --muted: 60 5% 95%;',
    '    --muted-foreground: 60 3% 45%;',
    '    --accent: 210 40% 90%;',
    '    --destructive: 0 84% 60%;',
    '    --border: 214 32% 91%;',
    '    --ring: 221 83% 53%;',
    '    --radius: 0.5rem;',
    '  }',
    '',
    '  .dark {',
    '    --background: 240 10% 4%;',
    '    --foreground: 0 0% 98%;',
    '    --card: 60 4% 12%;',
    '    --card-foreground: 0 0% 98%;',
    '    --primary: 217 91% 60%;',
    '    --primary-foreground: 222 47% 11%;',
    '    --secondary: 240 4% 16%;',
    '    --secondary-foreground: 0 0% 98%;',
    '    --muted: 60 4% 18%;',
    '    --muted-foreground: 60 3% 65%;',
    '    --accent: 240 4% 20%;',
    '    --destructive: 0 63% 31%;',
    '    --border: 240 4% 16%;',
    '    --ring: 217 91% 60%;',
    '  }',
    '}',
  ),
  // the scoped app area: redefines two tokens, adds its own, and carries inline ignores
  [`${SRC}/app/app.css`]: lines(
    '.app {',
    '  --primary: 262 83% 58%;',
    '  --radius: 0.75rem;',
    '  --app-sidebar: 220 14% 96%;',
    '  --app-highlight: #fde68a;',
    '}',
    '',
    '.app .panel {',
    '  background: hsl(var(--card));',
    '  border-radius: var(--radius);',
    '  padding: 16px;',
    '  /* ds-lint-ignore-next-line color-family-allowlist — overlay scrim agreed with design */',
    '  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05);',
    '  /* ds-lint-ignore-next-line color-family-allowlist — focus glow from the brand guide */',
    '  outline-color: rgba(59, 130, 246, 0.5);',
    '}',
    '',
    '.app .legacy-badge {',
    '  /* ds-lint-ignore-next-line color-family-allowlist — legacy badge colour, removal tracked in the backlog */',
    '  color: #7c3aed;',
    '  /* ds-lint-ignore-next-line color-family-allowlist */',
    '  border-color: rgba(255, 255, 255, 0.1);',
    '}',
    '',
    '.app .toast {',
    '  background: rgba(15, 23, 42, 0.9);',
    '  padding: 8px 12px;',
    '}',
  ),
  [`${SRC}/app/App.tsx`]: lines(
    "import { InvoiceCard } from '../features/billing/InvoiceCard'",
    "import { StatusPill } from '../features/billing/StatusPill'",
    '',
    'export function App() {',
    '  return (',
    '    <div className="app min-h-screen bg-background text-foreground">',
    '      <InvoiceCard title="March" amount="$120.00" />',
    '      <StatusPill status="paid" />',
    '    </div>',
    '  )',
    '}',
  ),
  [`${SRC}/features/billing/InvoiceCard.tsx`]: lines(
    'type Props = { title: string; amount: string }',
    '',
    'export function InvoiceCard({ title, amount }: Props) {',
    '  return (',
    '    <section className="rounded-lg border bg-card p-4 text-card-foreground">',
    '      <h2 className="text-muted-foreground">{title}</h2>',
    "      <p className=\"text-primary\" style={{ backgroundColor: 'rgba(0, 0, 0, 0.04)' }}>{amount}</p>",
    '      <span className="bg-[#FDE68A] px-2">due</span>',
    '    </section>',
    '  )',
    '}',
  ),
  [`${SRC}/features/billing/StatusPill.tsx`]: lines(
    "type Props = { status: 'paid' | 'open' }",
    '',
    'export function StatusPill({ status }: Props) {',
    '  return (',
    '    <span className="rounded-md border border-[rgb(253,230,138)] bg-secondary px-2 text-secondary-foreground" data-status={status}>',
    '      {status}',
    '    </span>',
    '  )',
    '}',
  ),
  [`${SRC}/features/billing/billing.css`]: lines(
    '.invoice-row {',
    '  padding: 13px 16px;',
    '  color: hsl(var(--foreground));',
    '}',
    '',
    '.invoice-total {',
    '  color: #1e3a8a;',
    '}',
  ),
  [SEED]: jsonl(SEED_ROWS),
  '.ds-lint/decisions.jsonl': jsonl(LEDGER_ROWS),
}

/** The environment-dependent text normalised away: the project root, dna's own location,
 *  dates and ages, and the browser path a machine happens to have. */
function normalise(text, root, dnaDir) {
  return String(text)
    .split(root).join('<ROOT>')
    .split(dnaDir).join('<DNA>')
    .replace(/\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?/g, '<DATE>')
    .replace(/\b\d+ day(?:\(s\)|s)? ago\b/g, '<AGE>')
    .replace(/; using .+ instead$/gm, '; using <CHROME> instead')
}
const DOCTOR_MACHINE_LINES = new Set(['typescript', 'which-dna'])

/** Run the commands on the fixture with the dna at `bin`; return the captured output. */
export function capture(binPath) {
  const bin = path.resolve(binPath) // the commands run in the scratch project
  const dnaDir = fs.realpathSync(path.resolve(path.dirname(bin), '..'))
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-field-shadcn-')))
  const root = path.join(scratch, 'project')
  const gitCfg = path.join(scratch, 'gitconfig')
  fs.writeFileSync(gitCfg, '')
  // no user or system git config, no inherited GIT_* state, no browser path from the shell
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && k !== 'PUPPETEER_EXECUTABLE_PATH' && k !== 'CHROME_PATH'))
  Object.assign(env, { GIT_CONFIG_GLOBAL: gitCfg, GIT_CONFIG_NOSYSTEM: '1' })
  // #685 — a config's ledgerDir is ignored; the field project's ledger in .ds-lint/ is the user's directory
  env.DNA_LEDGER_DIR = path.join(root, '.ds-lint')
  const write = (f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8')
  const git = (args, extraEnv = {}) => {
    const r = spawnSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, env: { ...env, ...extraEnv }, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.error}`)
    return r.stdout
  }
  // one hour apart, from a fixed past date: the hashes repeat, and the commits are ordered in time
  let commits = 0
  const commitAll = (msg) => {
    const date = new Date(Date.UTC(2026, 0, 1, commits++)).toISOString()
    git(['add', '-A'])
    git(['commit', '-q', '--allow-empty', '-m', msg], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date })
  }
  const run = (...args) => {
    const r = spawnSync(process.execPath, [bin, ...args], { cwd: root, env, encoding: 'utf8' })
    return normalise(`exit ${r.status}\n${r.stdout}${r.stderr ? `\n[stderr]\n${r.stderr}` : ''}`, root, dnaDir)
  }
  const doctor = () => {
    const r = spawnSync(process.execPath, [bin, 'doctor', '--json'], { cwd: root, env, encoding: 'utf8' })
    let parsed
    try { parsed = JSON.parse(r.stdout) } catch { throw new Error(`dna doctor --json printed no JSON (exit ${r.status}): ${(r.stderr || r.stdout || String(r.error)).slice(0, 400)}`) }
    const checks = parsed.checks.filter((c) => !DOCTOR_MACHINE_LINES.has(c.id))
    return normalise(JSON.stringify(checks, null, 1), root, dnaDir)
  }
  const doctorLine = (id) => JSON.stringify(JSON.parse(doctor()).find((c) => c.id === id) ?? null, null, 1)
  const file = (f) => (fs.existsSync(path.join(root, f)) ? normalise(read(f), root, dnaDir) : null)

  const out = {}
  try {
    for (const [f, c] of Object.entries(FILES)) write(f, c)
    git(['init', '-q']); git(['config', 'maintenance.auto', 'false']); git(['config', 'gc.auto', '0'])
    commitAll('base')

    // ── the four commands ──
    out.start = run('start', '--yes')
    out.identity = file('.dna/identity.yaml')
    out.gitignore = file('.gitignore')
    commitAll('identity')
    out.force = run('start', '--force', '--yes')
    out.identityAfterForce = file('.dna/identity.yaml')
    commitAll('identity after --force')
    out.check = run('check', '--record', '--audit')
    out.ledger = file('.ds-lint/decisions.jsonl')
    out.doctor = doctor()
    commitAll('ledger')

    // ── #356: the same config with a UTF-8 BOM reads the same ──
    const config = read('ds-lint.config.json')
    out.checkNoBom = run('check', '--record', '--audit')
    out.forceNoBom = run('start', '--force', '--yes')
    write('ds-lint.config.json', '﻿' + config)
    out.checkBom = run('check', '--record', '--audit')
    out.forceBom = run('start', '--force', '--yes')
    out.configBomKept = read('ds-lint.config.json') === '﻿' + config
    write('ds-lint.config.json', config)
    commitAll('ledger after the BOM runs')

    // ── #350: a commit to a token source outside includePaths counts toward staleness ──
    write(`${SRC}/index.css`, read(`${SRC}/index.css`).replace('--accent: 210 40% 90%;', '--accent: 210 40% 88%;'))
    commitAll('token edit outside includePaths')
    out.staleDoctor = doctorLine('identity')
    out.staleCheck = run('check', '--only=lint')

    // ── #385: a commit to a file reached only through a glob (tailwind.config.*) counts too ──
    write(THEME_CONFIG, read(THEME_CONFIG).replace('  plugins: [],', '  plugins: [], // none yet'))
    commitAll('theme config edit, reached only through the tailwind.config.* glob')
    out.staleDoctorGlob = doctorLine('identity')
    out.staleCheckGlob = run('check', '--only=lint')

    // ── #352: `--base <ref>` reads as `--base=<ref>`; an unknown --only step exits 1 ──
    write(`${SRC}/features/billing/refund.css`, '.refund-row { margin: 10px; }\n')
    commitAll('usage edit with an off-grid margin')
    out.baseSpace = run('check', '--base', 'HEAD~1', '--only=lint')
    out.baseEquals = run('check', '--base=HEAD~1', '--only=lint')
    out.onlyUnknown = run('check', '--only=lnit')

    // ── #351: `dna allow` names the seed line it appends ──
    out.allow = run('allow', 'color', '#1e3a8a', '--as', 'invoice-ink', '--why', 'invoice total ink, agreed with design')
    out.seedAfterAllow = file(SEED)

    // ── #348: core.hooksPath — the hooks directory git runs ──
    write('.husky/pre-commit', '#!/bin/sh\nnpx lint-staged\n')
    fs.chmodSync(path.join(root, '.husky/pre-commit'), 0o755)
    git(['config', 'core.hooksPath', '.husky'])
    out.hookInstall = run('hook', 'install')
    out.huskyHookAfter = file('.husky/pre-commit')
    out.hookDoctor = doctorLine('hook')

    // ── #353: a configured chromePath that does not exist (no route, so no browser starts) ──
    write('check-rendered.config.json', J({ chromePath: '/nope/chrome', routes: [] }))
    out.renderChromePath = run('check', '--audit', '--only=render')
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
  return out
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const bin = args.find((a) => a !== '--text')
  if (!bin) { console.error('usage: node test/fixtures/field-shadcn-scoped.mjs <path to a dna bin/dna.mjs> [--text]'); process.exit(1) }
  const out = capture(bin)
  // --text: each capture under its own `=== <name>` heading, as printed, for a line-by-line diff
  process.stdout.write(args.includes('--text') ? Object.entries(out).map(([k, v]) => `=== ${k}\n${v}\n`).join('\n') : JSON.stringify(out, null, 1) + '\n')
}
