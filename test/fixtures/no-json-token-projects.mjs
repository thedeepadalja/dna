/**
 * Issue #328 — fixture projects WITHOUT a JSON token file, and the one way their output is
 * captured, so `dna start` / `dna start --force` / `dna check --audit` / `dna doctor` can be
 * compared between two dna versions (test/dtcg-token-sources.test.mjs compares this checkout
 * against outputs captured from `dev` before #328: test/fixtures/no-json-token-baseline.json).
 * (#349: `configured` declares `--surface` under `:root` and `.dark` (#674: `.alt`, since `.dark` is now the dark theme), so its `start`, `force`
 * and `doctor` entries were re-captured with the `tokenScopes` hint — the only difference.)
 * (#359: one review rule — re-captured where it moves: both projects' `identity` and
 * `identityAfterForce` lose REVIEW on the on-grid spacing steps seen once and on the radius
 * idiom 999px, and `configured`'s `check` count and `doctor` list gain its observed colour
 * #fafafa; both `doctor` entries' `detail` says "never adopted or declared, and questioned by
 * dna" in place of "never adopted, and not conformant". Nothing else differs.)
 * (#410: the identity header's seed paragraph states the stamp per rule kind — exact rule
 * from/at/reason, glob from alone — so both projects' `identity` and `identityAfterForce`
 * were re-captured with that paragraph replaced, and only that paragraph.)
 * (#444: the header's `from` paragraph names the observed scales' exception — always
 * `from: code` — so both projects' `identity` and `identityAfterForce` carry those lines in
 * place of its last line, and nothing else differs.)
 * (#367: `configured`'s `check` re-captured — its two `font-size: 14px` findings end with the
 * near-match hint `(nearest type step: 16px (font-size-body))`, and nothing else differs.)
 *
 * Each project holds JSON files that are NOT token files (a package.json, app data, an i18n
 * file), one with no ds-lint config at all so `dna start` discovers its sources, and the
 * shapes the token-source code reads: custom properties of every axis, aliases, usage.
 *
 *   node test/fixtures/no-json-token-projects.mjs <path to a dna bin/dna.mjs>   # prints the capture as JSON
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const PROJECTS = {
  configured: {
    'ds-lint.config.json': JSON.stringify({ includePaths: ['web'], tokenSources: ['web/styles/tokens.css'], inventory: { dirs: ['web/components'] } }, null, 2) + '\n',
    'package.json': JSON.stringify({ name: 'fixture-configured', version: '1.0.0', private: true }, null, 2) + '\n',
    'web/data/settings.json': JSON.stringify({ color: { value: '#ff0000' }, spacing: { md: '16px' } }) + '\n',
    'web/styles/tokens.css': [
      ':root {',
      '  --blue-500: #3355cc;',
      '  --text-primary: var(--blue-500);',
      '  --surface: #ffffff;',
      '  --spacing-4: 16px;',
      '  --space-2: 8px;',
      '  --radius-sm: 4px;',
      '  --font-size-body: 1rem;',
      '  --font-body: "Alpha Sans", sans-serif;',
      '  --odd: 12 apples;',
      '}',
      '.alt { --surface: #111111; }',
    ].join('\n') + '\n',
    'web/styles/app.css': [
      '.card { color: var(--text-primary); background: #fafafa; padding: 16px 12px; margin: 13px; border-radius: 4px; font-size: 14px; font-family: var(--font-body); }',
      '.pill { border-radius: 999px; color: rgba(0, 0, 0, 0.5); font-size: 14px; }',
    ].join('\n') + '\n',
    'web/components/Button.css': '.btn { padding: 8px; border-radius: 6px; color: #3355cc; }\n',
  },
  starter: {
    'package.json': JSON.stringify({ name: 'fixture-starter', version: '1.0.0', private: true }, null, 2) + '\n',
    'app/i18n/en.json': JSON.stringify({ hello: 'Hello', tokens: { $value: 'not a token file' } }) + '\n',
    'app/styles/theme.css': ':root { --brand: #2e7d32; --ink: #14141a; --spacing-2: 8px; }\n',
    'app/styles/page.css': '.page { color: var(--ink); padding: 8px; border-radius: 8px; font-size: 16px; }\n.hero { color: #2e7d32; margin: 24px; }\n',
    'app/components/Card.css': '.card { padding: 12px; border-radius: 8px; }\n',
  },
}

/** The environment-dependent text normalised away: the project root, dna's own location,
 *  dates, and the doctor lines that describe the machine rather than the project. */
function normalise(text, root, dnaDir) {
  return String(text)
    .split(fs.realpathSync(root)).join('<ROOT>')
    .split(root).join('<ROOT>')
    .split(dnaDir).join('<DNA>')
    .replace(/\d{4}-\d{2}-\d{2}/g, '<DATE>')
    .replace(/\b\d+ days? ago\b/g, '<AGE>')
}
const DOCTOR_MACHINE_LINES = new Set(['typescript', 'which-dna'])

/** Run the four commands on each project with the dna at `bin`; return the captured output.
 *  #694 — `{ oldEngine: true }` runs each with `--engine=old` (a dna whose default is learned); the
 *  doctor rules line then names the engine, which a baseline from before the switch does not:
 *  that `engine: old; ` is left out of the capture. A dna from before #544 knows no --engine. */
export function capture(bin, { oldEngine = false } = {}) {
  const dnaDir = path.resolve(path.dirname(bin), '..')
  const out = {}
  for (const [name, files] of Object.entries(PROJECTS)) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `dna-nojson-${name}-`))
    for (const [f, c] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true })
      fs.writeFileSync(path.join(root, f), c)
    }
    const pin = (args) => (oldEngine ? [args[0], '--engine=old', ...args.slice(1)] : args)
    const run = (args) => {
      let stdout, stderr = '', code = 0
      try { stdout = execFileSync(process.execPath, [bin, ...pin(args)], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
      catch (e) { stdout = e.stdout ?? ''; stderr = e.stderr ?? ''; code = e.status ?? 1 }
      return normalise(`exit ${code}\n${stdout}${stderr ? `\n[stderr]\n${stderr}` : ''}`, root, dnaDir)
    }
    const identity = () => normalise(fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8'), root, dnaDir)
    const r = {}
    r.start = run(['start', '--yes'])
    r.identity = identity()
    r.force = run(['start', '--force', '--yes'])
    r.identityAfterForce = identity()
    r.check = run(['check', '--record', '--audit']) // #665: the pinned text is a recording run's
    const doctor = JSON.parse(execFileSync(process.execPath, [bin, ...pin(['doctor', '--json'])], { cwd: root, encoding: 'utf8' }))
    doctor.checks = doctor.checks.filter((c) => !DOCTOR_MACHINE_LINES.has(c.id))
    if (oldEngine) for (const c of doctor.checks) if (c.id === 'rules' && typeof c.detail === 'string') c.detail = c.detail.replace('engine: old; ', '')
    r.doctor = normalise(JSON.stringify(doctor.checks, null, 1), root, dnaDir)
    out[name] = r
    fs.rmSync(root, { recursive: true, force: true })
  }
  return out
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(JSON.stringify(capture(path.resolve(process.argv[2])), null, 1) + '\n')
}
