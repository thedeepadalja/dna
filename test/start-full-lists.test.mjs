#!/usr/bin/env node
/**
 * Issue #289 — `dna start --all` prints every row of the lists the output caps at 8:
 *
 *   - the redefined custom properties block,
 *   - the `--force` identity diff (rows per kind),
 *   - the `tokenScopes` "declared in no preferred scope" line.
 *
 * Each cap line names the flag first; where it also names the MCP route it says that
 * `force: true` is needed (the preview answers `no-op` over an existing identity without
 * it). Without the flag the output is what it was apart from those lines — a project with
 * no capped list prints byte-identical output with and without `--all`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runStart } from '../core/index.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
const dna = (cwd, args) => spawnSync('node', [BIN, ...args], { cwd, encoding: 'utf8', timeout: 30000 })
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
console.log('\nstart-full-lists (issue #289) — `dna start --all` prints every capped list in full')

function project(name, tokens, config = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-full-lists-${name}-`))
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['components'], tokenSources: ['styles/*.css'], ...config }))
  fs.mkdirSync(path.join(tmp, 'styles'))
  fs.mkdirSync(path.join(tmp, 'components'))
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), tokens)
  fs.writeFileSync(path.join(tmp, 'components/a.css'), '.a { color: var(--c01); }\n')
  return tmp
}
const pad = (i) => String(i).padStart(2, '0')
const decls = (prefix, n, hex) => Array.from({ length: n }, (_, i) => `--${prefix}${pad(i + 1)}: #${pad(i + 1)}${hex};`).join(' ')
const themed = (n) => `:root { ${decls('c', n, '0000')} }\n.dark { ${decls('c', n, 'ffff')} }\n`
const rowsOf = (out) => out.split('\n').filter((l) => /^ {6}--[^:]+: reads /.test(l))
const moreOf = (out) => out.split('\n').find((l) => /^ {6}… and \d+ more/.test(l)) ?? null

// ── redefined custom properties ──
{
  const tmp = project('redefined', themed(22))
  const def = await capture(() => runStart({ root: tmp }))
  const more = moreOf(def.out)
  expect(rowsOf(def.out).length === 8 && /… and 14 more/.test(more ?? ''), `[redefined] default: 8 rows then "… and 14 more" (got ${rowsOf(def.out).length}, ${JSON.stringify(more)})`)
  expect(more.indexOf('dna start --force --all') > 0 && more.indexOf('dna start --force --all') < more.indexOf('dna_start_preview'), '[redefined] the cap line names the flag before the MCP tool')
  expect(/the same in `redefinedTokens` of the MCP/.test(more) && !/structured\./.test(more) && /called with `force: true`/.test(more), '[redefined] …and says the MCP route needs `force: true`, naming the payload\'s own top-level key (#278 item 5)')
  const all = await capture(() => runStart({ root: project('redefined-all', themed(22)), all: true }))
  expect(rowsOf(all.out).length === 22 && moreOf(all.out) == null, `[redefined] all: every one of 22 rows, no "more" line (got ${rowsOf(all.out).length}, ${JSON.stringify(moreOf(all.out))})`)
  expect(rowsOf(all.out)[21].startsWith('      --c22: reads'), '[redefined] all: the last row is the 22nd property')
  // the same through the CLI, flag spellings and help
  const cli = dna(project('redefined-cli', themed(22)), ['start', '--all'])
  expect(cli.status === 0 && rowsOf(cli.stdout).length === 22 && cli.stderr === '', `[cli] dna start --all prints all 22, nothing on stderr (got ${rowsOf(cli.stdout).length}, ${JSON.stringify(cli.stderr)})`)
  const one = dna(project('redefined-cli1', themed(22)), ['start', '--all=1'])
  expect(rowsOf(one.stdout).length === 22 && one.stderr === '', '[cli] --all=1 is on')
  const off = dna(project('redefined-cli0', themed(22)), ['start', '--all=0'])
  expect(rowsOf(off.stdout).length === 8 && off.stderr === '', '[cli] --all=0 is off')
  const bad = dna(project('redefined-clix', themed(22)), ['start', '--all=maybe'])
  expect(/flag --all takes no value/.test(bad.stderr) && rowsOf(bad.stdout).length === 8, `[cli] --all=maybe is named on stderr and not applied (stderr ${JSON.stringify(bad.stderr)})`)
  const typo = dna(project('redefined-clit', themed(2)), ['start', '--al'])
  expect(/unknown flag --al —/.test(typo.stderr), '[cli] a misspelling is still an unknown flag')
  const check = dna(project('check-all', themed(2)), ['start', '--all-findings'])
  expect(/unknown flag --all-findings/.test(check.stderr), '[cli] --all-findings stays dna check\'s: on start it is an unknown flag')
  const help = dna(tmp, ['start', '--help'])
  expect(/dna start \[--force\] \[--all\]/.test(help.stdout) && dna(tmp, ['help', 'start']).stdout === help.stdout, '[cli] `dna start --help` and `dna help start` show --all')
  expect(/--all, --force/.test(dna(tmp, ['--help']).stdout) || /--all,/.test(dna(tmp, ['--help']).stdout), '[cli] the no-value-flag sentence lists --all')
  expect(dna(tmp, ['check', '--all']).stderr.includes('unknown flag --all'), '[cli] --all is not a flag of other commands')
}

// ── the --force diff ──
{
  const base = ':root { --seed: #123456; }\n'
  const grown = base + `.more { ${decls('n', 12, '8800')} }\n`
  const make = async () => {
    const tmp = project('diff', base)
    await capture(() => runStart({ root: tmp }))
    fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), grown)
    return tmp
  }
  const def = await capture(async () => runStart({ root: await make(), force: true }))
  const added = (out) => out.split('\n').filter((l) => /^ {6}\+ /.test(l))
  expect(added(def.out).length === 8 && /^ {6}… and 4 more \(`--all` on this run lists every row; this run has replaced \.dna\/identity\.yaml, so repeating it now shows no differences — compare the file with its previous version in version control for the rest\)$/m.test(def.out) && !/dna start --force --all/.test(def.out.split('\n').filter((l) => /… and 4 more/.test(l)).join()), `[diff] default: 8 added rows, then "… and 4 more" naming the flag (got ${added(def.out).length})`)
  // the line's claim, followed: the repeat of a capped run shows nothing; --all on the run shows all
  const t2 = await make()
  await capture(() => runStart({ root: t2, force: true }))
  const again = await capture(() => runStart({ root: t2, force: true, all: true }))
  expect(/identity unchanged/.test(again.out) && added(again.out).length === 0, '[diff] repeating a capped --force (even with --all) prints "identity unchanged" and no rows — so the cap line must not promise it')
  const all = await capture(async () => runStart({ root: await make(), force: true, all: true }))
  expect(added(all.out).length === 12 && !/… and \d+ more/.test(all.out), `[diff] all: every one of the 12 added rows, no "more" line (got ${added(all.out).length})`)
}

// ── tokenScopes: properties declared in no preferred scope ──
{
  const css = `:root { --anchor: #ffffff; }\n.dark { ${decls('o', 12, '00ff')} }\n`
  const cfg = { tokenScopes: { prefer: [':root'] } }
  const line = (out) => out.split('\n').find((l) => /⚠ tokenScopes: \d+ custom propert/.test(l)) ?? ''
  const def = await capture(() => runStart({ root: project('scopes', css, cfg) }))
  const l = line(def.out)
  expect((l.match(/--o\d\d in /g) || []).length === 8 && /… and 4 more \(/.test(l), `[tokenScopes] default: 8 listed then "… and 4 more" (got ${JSON.stringify(l.slice(-260))})`)
  expect(l.indexOf('dna start --force --all') > 0 && l.indexOf('dna start --force --all') < l.indexOf('dna_start_preview') && /called with `force: true`/.test(l) && /the same in `tokenScopes\.outsidePreferred` of the MCP/.test(l) && !/structured\./.test(l), '[tokenScopes] the cap line names the flag first, then the MCP route with force: true, by the payload\'s own key (#278 item 5)')
  const all = await capture(() => runStart({ root: project('scopes-all', css, cfg), all: true }))
  expect((line(all.out).match(/--o\d\d in /g) || []).length === 12 && !/… and \d+ more/.test(line(all.out)), '[tokenScopes] all: all 12 listed, no "more"')
}

// ── no capped list: --all changes nothing ──
{
  const css = ':root { --a: #111111; }\n.dark { --a: #222222; }\n'
  const d = await capture(() => runStart({ root: project('plain', css) }))
  const a = await capture(() => runStart({ root: project('plain-all', css), all: true }))
  expect(d.out === a.out && /custom property is declared with more than one value/.test(d.out), '[no cap] a project with no capped list prints byte-identical output with and without --all')
}

// ── the MCP route the cap line names ──
{
  const tmp = project('mcp', themed(22))
  await capture(() => runStart({ root: tmp }))
  const tools = {}
  startToolGroup.register({ tool: (name, _d, _s, h) => { tools[name] = h } }, async () => ({ root: tmp }))
  const noforce = JSON.parse((await tools.dna_start_preview({ cwd: tmp })).content[0].text)
  const forced = JSON.parse((await tools.dna_start_preview({ cwd: tmp, force: true })).content[0].text)
  expect(noforce.status === 'no-op' && forced.redefinedTokens?.length === 22, `[mcp] over an existing identity the preview is "no-op" without force: true and holds all 22 with it (got ${noforce.status}, ${forced.redefinedTokens?.length})`)
}

console.log(failures ? `\n✗ start-full-lists: ${failures} failure(s)\n` : '\n✓ start-full-lists: all checks passed\n')
process.exit(failures ? 1 : 0)
