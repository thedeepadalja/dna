#!/usr/bin/env node
/**
 * Issue #448 (item 4) — a symbolic link to a directory under includePaths (`ui/shared →
 * ../shared`) is listed by the scan as a file and not followed: `dna check` names it as a file
 * no resolver reads. `dna doctor`'s `decisions` line tried to read it for an ignore, got EISDIR
 * and said "1 scanned file could not be read or parsed (ui/shared)". A directory holds no
 * text, so no ignore: it is left out of that line now, as the scan names it elsewhere.
 *
 *   [link]      the decisions line does not name ui/shared, in text and in --json (no
 *               `notChecked.files`); `dna check` still names it (no-resolver), so it is in scope
 *   [git]       the same in a git work tree (the scan lists files through git there)
 *   [kept]      what the line still names: a no-resolver FILE that cannot be read (it may hold
 *               an ignore), and a directory link with a stylesheet's name (`ui/linked.css`),
 *               which `dna check` itself names as unreadable
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => {
  if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(String(typeof detail === 'function' ? detail() : detail).split('\n').map((l) => `      ${l}`).join('\n')) }
  else console.log(`  ✓ ${msg}`)
}
console.log('\ndoctor-dir-symlink (issue #448) — a directory link under includePaths is not "a file that could not be read"')

const BASE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-dir-symlink-')))
function project(name, { git = false, extra = () => {} } = {}) {
  const P = path.join(BASE, name)
  const w = (rel, t) => { const f = path.join(P, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t) }
  w('ui/a.css', ':root { --ink: #111111; }\n.a { color: var(--ink); padding: 8px; } /* ds-lint-ignore-line off-grid-spacing — kept */\n')
  w('shared/b.css', '.b { color: #222222; padding: 8px; }\n')
  fs.symlinkSync('../shared', path.join(P, 'ui/shared'))
  w('ds-lint.config.json', JSON.stringify({ includePaths: ['ui'], tokenSources: ['ui/a.css'] }) + '\n')
  extra(P, w)
  if (git) {
    const g = (...a) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...a], { cwd: P })
    g('init', '-q'); g('config', 'maintenance.auto', 'false'); g('config', 'gc.auto', '0'); g('add', '-A'); g('commit', '-qm', 'init')
  }
  return P
}
const dna = (cwd, args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0' } }); return { out: r.stdout, err: r.stderr, code: r.status } }
const decisionsOf = (P) => {
  const text = dna(P, ['doctor']).out
  const lines = text.split('\n')
  const at = lines.findIndex((l) => /^\s+\S+ decisions:/.test(l))
  const block = at < 0 ? '' : lines.slice(at, lines.findIndex((l, i) => i > at && /^ {2}\S/.test(l))).join('\n')
  const json = JSON.parse(dna(P, ['doctor', '--json']).out)
  const check = (json.checks ?? []).find((c) => c.id === 'decisions')
  return { block, check }
}

for (const git of [false, true]) {
  const tag = git ? '[git]' : '[link]'
  const P = project(git ? 'git' : 'plain', { git })
  dna(P, ['start', '--yes'])
  const check = dna(P, ['check', '--audit'])
  expect(/skipped 1 \(1 no-resolver\)/.test(check.out), `${tag} control: \`dna check\` lists the link and names it (a file no resolver reads)`, check.out)
  const { block, check: c } = decisionsOf(P)
  expect(/ui\/a\.css:2\s+ds-lint-ignore-line off-grid-spacing/.test(block), `${tag} control: the decisions line is there, and checked the ignore in ui/a.css`, block)
  expect(!/ui\/shared/.test(block) && !/could not be read or parsed/.test(block), `${tag} the decisions line does not name the directory link as a file that could not be read`, block)
  expect(c && !c.decisions?.notChecked?.files, `${tag} --json: no notChecked.files`, () => JSON.stringify(c?.decisions?.notChecked))
}

// ── [kept] ──
const K = project('kept', {
  extra: (P, w) => {
    fs.symlinkSync('../shared', path.join(P, 'ui/linked.css'))
    w('ui/locked.vue', '<style>/* ds-lint-ignore-line off-grid-spacing — x */</style>\n')
  },
})
const lockable = process.platform !== 'win32' && process.getuid?.() !== 0
if (lockable) fs.chmodSync(path.join(K, 'ui/locked.vue'), 0o000)
dna(K, ['start', '--yes'])
const kc = dna(K, ['check', '--audit'])
expect(/unreadable: ui\/linked\.css — EISDIR/.test(kc.out), '[kept] control: `dna check` names ui/linked.css as unreadable', kc.out)
const { block: kb, check: kj } = decisionsOf(K)
const want = lockable ? ['ui/linked.css', 'ui/locked.vue'] : ['ui/linked.css']
expect(JSON.stringify(kj?.decisions?.notChecked?.files) === JSON.stringify(want), `[kept] the line still names ${want.join(' and ')} — and not ui/shared`, () => `${JSON.stringify(kj?.decisions?.notChecked)}\n${kb}`)
if (lockable) fs.chmodSync(path.join(K, 'ui/locked.vue'), 0o644)

fs.rmSync(BASE, { recursive: true, force: true })
console.log(failures ? `\n${failures} failure(s)\n` : '\nall doctor-dir-symlink checks passed\n')
process.exit(failures ? 1 : 0)
