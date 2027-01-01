#!/usr/bin/env node
/**
 * Issue #523 — link-safety leftovers. dna reads and writes project state only inside the project,
 * through at most 32 links (dna's own count, `core/inside-root.mjs`; Linux follows 40, macOS 32,
 * and neither is left to the system).
 *
 *   (b) a `..` in core.hooksPath after a chain of more than 32 directory links: refused, nothing written
 *   (c) git's own hooks directory: doctor and the installed-hook check never read a chain of 33+ links
 *       (a spy on `fs` sees every read, so this fails on macOS too, where the system refuses by itself)
 *   (g) `dna start --yes` with CLAUDE.md a link to a directory: refused by name (outcome 'refused'), no EISDIR
 *   (h) `.dna` a link leading outside the project, no config key naming a ledger: nothing is written there
 *   (j) `dna doctor` reads no identity through a link leading outside the project
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync, execFileSync } from 'node:child_process'
import { runDoctor, runStart, hasDnaPreCommitHook } from '../core/index.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => {
  if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(String(detail).split('\n').map((l) => `      ${l}`).join('\n')) } else console.log(`  ✓ ${msg}`)
}
console.log('\nlink-safety (issue #523) — project state stays inside the project, behind at most 32 links')

if (process.platform === 'win32') {
  console.log('  - skipped on Windows: creating symbolic links needs a privilege a CI runner does not have')
  console.log('\n✓ link-safety: skipped on Windows (symbolic links)\n')
  process.exit(0)
}

const tmps = []
const mk = (prefix) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-523-${prefix}-`))); tmps.push(d); return d }
const emptyGlobal = path.join(mk('gitcfg'), 'gitconfig')
fs.writeFileSync(emptyGlobal, '')
process.env.GIT_CONFIG_GLOBAL = emptyGlobal
process.env.GIT_CONFIG_NOSYSTEM = '1'
const git = (cwd, args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const dna = (cwd, args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' }); return { code: r.status, out: r.stdout, err: r.stderr } }
const repo = (prefix) => {
  const root = mk(prefix)
  git(root, ['init', '-q'])
  // (#521) git's background upkeep must not race a case that snapshots the repository
  git(root, ['config', 'maintenance.auto', 'false']); git(root, ['config', 'gc.auto', '0'])
  return root
}
const CSS = ':root { --ink: #14141a; }\n.a { color: var(--ink); padding: 16px; }\n'
const project = (prefix) => {
  const root = repo(prefix)
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src/a.css'), CSS) // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  return root
}
/** `l1 -> l2 -> … -> l<n> -> end` inside `dir` (relative links); returns 'l1'. */
function chain(dir, n, end) {
  fs.mkdirSync(dir, { recursive: true })
  let prev = end
  for (let i = n; i >= 1; i--) { fs.symlinkSync(prev, path.join(dir, `l${i}`)); prev = `l${i}` }
  return prev
}
const listing = (d) => fs.readdirSync(d).sort().join(',')

try {
  // ── (b) core.hooksPath = c/l1/../hk, c/l1 the start of a chain of 34 directory links ─────────
  {
    const root = repo('b-')
    const real = path.join(root, 'real')
    fs.mkdirSync(path.join(real, 'sub'), { recursive: true }); fs.mkdirSync(path.join(real, 'hk'))
    chain(path.join(root, 'c'), 34, '../real/sub')
    git(root, ['config', 'core.hooksPath', 'c/l1/../hk'])
    for (const args of [['hook', 'install', '--force'], ['hook', 'install']]) {
      const r = dna(root, args)
      expect(r.code === 1 && !fs.existsSync(path.join(real, 'sub/pre-commit')) && !fs.existsSync(path.join(real, 'hk/pre-commit')) && !r.err.includes('    at '),
        `(b) hook ${args.slice(1).join(' ')}: exit 1, nothing written below the 34-link directory chain, no stack (got ${r.code}: ${r.err})`)
    }
    const d = JSON.parse(dna(root, ['doctor', '--json']).out).checks.find((c) => c.id === 'hook')
    expect(d.status !== 'ok', `(b) doctor does not call it installed (got ${d.status}: ${d.detail})`)
  }

  // ── (c) git's own hooks directory, pre-commit the start of a chain of 34 links ───────────────
  {
    const root = repo('c-')
    const link = path.join(root, '.git/hooks/pre-commit')
    fs.mkdirSync(path.join(root, 'c'))
    fs.writeFileSync(path.join(root, 'c/end'), '#!/bin/sh\n# installed by `dna hook install`\n', { mode: 0o755 })
    const first = chain(path.join(root, 'c'), 34, 'end')
    fs.symlinkSync(`../../c/${first}`, link)
    const touched = []
    const spied = ['readFileSync', 'statSync', 'existsSync', 'accessSync', 'openSync', 'readSync']
    const originals = Object.fromEntries(spied.map((k) => [k, fs[k]]))
    for (const k of spied) fs[k] = function (p, ...rest) { if (typeof p === 'string' && p.startsWith(link)) touched.push(`${k}(${p})`); return originals[k].call(this, p, ...rest) }
    let doctor, installed
    try { doctor = (await runDoctor({ root })).checks.find((c) => c.id === 'hook'); installed = hasDnaPreCommitHook(root) } finally { for (const k of spied) fs[k] = originals[k] }
    expect(touched.length === 0, '(c) doctor and the installed-hook check never open the 34-link chain', touched.join('\n'))
    expect(doctor.status !== 'ok' && doctor.detail.includes('more than 32 links') && installed === false, `(c) ...doctor names the chain, and it is not an installed hook (got ${doctor.status}: ${doctor.detail}; installed=${installed})`)
    const r = dna(root, ['hook', 'install', '--force'])
    expect(r.code === 1 && r.err.includes('more than 32 links') && !r.err.includes('    at '), `(c) hook install --force refuses it by name (got ${r.code}: ${r.err})`)
  }

  // ── (g) `dna start --yes`, CLAUDE.md a link to a directory ──────────────────────────────────
  {
    const root = project('g-')
    fs.mkdirSync(path.join(root, 'docs'))
    fs.symlinkSync('docs', path.join(root, 'CLAUDE.md'))
    const r = dna(root, ['start', '--yes'])
    expect(r.code === 1 && !/EISDIR|\n\s+at /.test(r.err + r.out) && /CLAUDE\.md is a link \(to docs\) — dna writes nothing through a link inside the repository/.test(r.out) && fs.existsSync(path.join(root, '.dna/identity.yaml')) && listing(path.join(root, 'docs')) === '',
      '(g) the CLI: exit 1, the directory link is named, no EISDIR or stack, the identity stays written, nothing is put in the directory', `${r.code}\n${r.out}\n${r.err}`)
    const root2 = project('g2-')
    fs.mkdirSync(path.join(root2, 'docs'))
    fs.symlinkSync('docs', path.join(root2, 'CLAUDE.md'))
    const orig = console.log; console.log = () => {}
    let rs
    try { rs = await runStart({ root: root2, yes: true }) } finally { console.log = orig }
    const entry = (rs.setup ?? []).find((x) => x.file === 'CLAUDE.md')
    expect(rs.code === 1 && entry?.outcome === 'refused', "(g) runStart: the CLAUDE.md entry's outcome is 'refused'", JSON.stringify({ code: rs.code, setup: rs.setup }))
  }

  // ── (h) .dna a link leading outside, no config names a ledger ───────────────────────────────
  {
    const root = project('h-')
    const away = mk('h-away')
    fs.writeFileSync(path.join(away, 'identity.yaml'), 'palette:\n  ink: "#14141a"\n')
    fs.symlinkSync(away, path.join(root, '.dna'))
    for (const args of [['check', '--audit'], ['start', '--force', '--yes']]) {
      const r = dna(root, args)
      expect(r.code === 1 && /\.dna is a link to .*outside the project/.test(r.out + r.err) && listing(away) === 'identity.yaml' && !(r.out + r.err).includes('    at '),
        `(h) dna ${args[0]}: exit 1, .dna named as a link outside the project, nothing written there (got ${r.code}; outside holds ${listing(away)})\n${r.out}${r.err}`)
    }
    // a dangling link, a loop and a chain of 34 links are refused by name too
    const dangling = project('h-dangling-')
    fs.symlinkSync('nowhere', path.join(dangling, '.dna'))
    const rd = dna(dangling, ['check', '--audit'])
    expect(rd.code === 1 && /\.dna is a dangling link/.test(rd.out + rd.err) && !fs.existsSync(path.join(dangling, 'nowhere')), `(h) a dangling .dna is refused, nothing is created through it (got ${rd.code}: ${rd.out}${rd.err})`)
    const long = project('h-long-')
    fs.mkdirSync(path.join(long, 'real'))
    const first = chain(path.join(long, 'c'), 34, '../real')
    fs.symlinkSync(`c/${first}`, path.join(long, '.dna'))
    const rl = dna(long, ['start', '--yes'])
    expect(rl.code === 1 && /\.dna is a chain of more than 32 links/.test(rl.out + rl.err) && listing(path.join(long, 'real')) === '', `(h) a 34-link .dna is refused, nothing is written through it (got ${rl.code}: ${rl.out}${rl.err})`)
    const loop = project('h-loop-')
    fs.symlinkSync('b', path.join(loop, 'a')); fs.symlinkSync('a', path.join(loop, 'b')); fs.symlinkSync('a', path.join(loop, '.dna'))
    const ro = dna(loop, ['start', '--yes'])
    expect(ro.code === 1 && /\.dna is a chain of more than 32 links, or a loop/.test(ro.out + ro.err) && !(ro.out + ro.err).includes('    at '), `(h) a loop is refused by name (got ${ro.code}: ${ro.out}${ro.err})`)
    // #685 — a .dna link that stays inside the project is refused too (dna writes through no link), by name
    const inside = project('h-inside-')
    fs.mkdirSync(path.join(inside, 'state'))
    fs.symlinkSync('state', path.join(inside, '.dna'))
    const ri = dna(inside, ['start', '--yes'])
    expect(ri.code === 1 && /\.dna is a link \(to state\) — dna writes nothing through a link inside the repository/.test(ri.out + ri.err) && !(ri.out + ri.err).includes('    at ') && listing(path.join(inside, 'state')) === '', `(h) .dna linked to a directory inside the project: refused by name, nothing written there, no stack (got ${ri.code}: ${ri.out}${ri.err})`)
  }

  // ── (j) dna doctor reads no identity through a link leading outside ─────────────────────────
  {
    const away = mk('j-away')
    fs.writeFileSync(path.join(away, 'identity.yaml'), 'palette:\n  ink: "#14141a"\n')
    for (const kind of ['directory', 'file']) {
      const root = project(`j-${kind}-`)
      if (kind === 'directory') fs.symlinkSync(away, path.join(root, '.dna'))
      else { fs.mkdirSync(path.join(root, '.dna')); fs.symlinkSync(path.join(away, 'identity.yaml'), path.join(root, '.dna/identity.yaml')) }
      const r = dna(root, ['doctor', '--json'])
      const id = JSON.parse(r.out).checks.find((c) => c.id === 'identity')
      expect(r.code === 0 && id.status === 'unknown' && /outside the project/.test(id.detail) && !/present/.test(id.detail), `(j) a ${kind} link: the identity line is unknown, naming the link, nothing read (got ${r.code} ${id.status}: ${id.detail})`)
    }
    const loop = project('j-loop-')
    fs.symlinkSync('b', path.join(loop, 'a')); fs.symlinkSync('a', path.join(loop, 'b')); fs.symlinkSync('a', path.join(loop, '.dna'))
    const rl = dna(loop, ['doctor', '--json'])
    const idl = JSON.parse(rl.out).checks.find((c) => c.id === 'identity')
    expect(rl.code === 0 && idl.status === 'unknown' && /more than 32 links, or a loop/.test(idl.detail) && !rl.err.includes('    at '), `(j) a loop: named, no stack (got ${rl.code} ${idl.status}: ${idl.detail})`)
  }
  // ── review round 1: ledger files, `dna start` without --force, doctor's fix, Figma dumps ────────
  for (const [file, withConfig] of ['log.jsonl', 'state.json', 'decisions.jsonl'].flatMap((f) => [[f, false], [f, true]])) { // with and without a config file
    const root = project(`ledger-${file}-`)
    if (withConfig) fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['src'] })) // generic-ok: test fixture path
    fs.mkdirSync(path.join(root, '.dna'))
    fs.writeFileSync(path.join(root, '.dna/identity.yaml'), 'palette:\n  ink: "#14141a"\n')
    const away = mk(`ledger-${file}-away`)
    fs.writeFileSync(path.join(away, file), 'theirs\n')
    fs.symlinkSync(path.join(away, file), path.join(root, '.dna', file))
    const r = dna(root, ['check', '--audit'])
    expect(r.code === 1 && fs.readFileSync(path.join(away, file), 'utf8') === 'theirs\n' && (r.out + r.err).includes(`.dna/${file} is a link to`) && (r.out + r.err).includes('outside the project') && (r.out + r.err).includes('replace that link with a regular file') && !(r.out + r.err).includes('    at '),
      `(ledger${withConfig ? ', config' : ''}) .dna/${file} a link leading outside: dna check --audit exits 1, names it, the outside file is untouched (got ${r.code})\n${r.out}${r.err}`)
    fs.rmSync(path.join(root, '.dna', file)); fs.symlinkSync('nowhere', path.join(root, '.dna', file))
    const rd = dna(root, ['check', '--audit'])
    expect(rd.code === 1 && (rd.out + rd.err).includes(`.dna/${file} is a dangling link`) && !fs.existsSync(path.join(root, '.dna/nowhere')), `(ledger${withConfig ? ', config' : ''}) .dna/${file} dangling: refused, nothing created (got ${rd.code})\n${rd.out}${rd.err}`)
  }
  {
    const root = project('start-noforce-')
    const away = mk('start-noforce-away')
    fs.writeFileSync(path.join(away, 'identity.yaml'), 'palette:\n  ink: "#14141a"\n')
    fs.symlinkSync(away, path.join(root, '.dna'))
    const r = dna(root, ['start'])
    expect(r.code === 1 && /\.dna is a link to .*outside the project/.test(r.out + r.err) && !/identity already exists/.test(r.out + r.err), `(start) without --force an outside .dna is refused too, not "identity already exists" (got ${r.code})\n${r.out}${r.err}`)
    const d = JSON.parse(dna(root, ['doctor', '--json']).out).checks.find((c) => c.id === 'rules')
    expect(d.fix.includes('make .dna a real directory') && !d.fix.includes('fix the JSON'), `(doctor) the rules line gives the .dna fix, not the JSON one (got ${d.fix})`)
  }
  {
    const root = repo('figma-')
    const away = mk('figma-away')
    fs.writeFileSync(path.join(away, 'identity.yaml'), 'palette:\n  ink: "#14141a"\n')
    fs.mkdirSync(path.join(away, 'figma'))
    const dump = JSON.stringify([{ name: 'Sec-Hero', y: 0 }])
    fs.writeFileSync(path.join(away, 'figma/home.figma.json'), dump)
    fs.symlinkSync(away, path.join(root, '.dna'))
    fs.mkdirSync(path.join(root, 'fresh')); fs.writeFileSync(path.join(root, 'fresh/home.figma.json'), dump)
    fs.writeFileSync(path.join(root, 'manifest.config.json'), JSON.stringify({ screens: { home: { figma: 'x', page: 'pages/home.tsx' } } }))
    for (const args of [['gen-manifest'], ['figma', 'diff', '--fresh=fresh']]) {
      const r = dna(root, args)
      expect(r.code === 1 && /\.dna\/figma\/home\.figma\.json is reached through a link to .*outside the project/.test(r.err + r.out) && !fs.existsSync(path.join(root, 'manifests')), `(figma) ${args.slice(0, 2).join(' ')}: the dump is not read through an outside .dna (got ${r.code})\n${r.out}${r.err}`)
    }
    // an explicit relative cacheDir inside the project is checked too; an absolute one is honoured
    fs.writeFileSync(path.join(root, 'manifest.config.json'), JSON.stringify({ cacheDir: '.dna/figma', screens: { home: { figma: 'x', page: 'pages/home.tsx' } } }))
    for (const args of [['gen-manifest'], ['figma', 'diff', '--fresh=fresh']]) {
      const r = dna(root, args)
      expect(r.code === 1 && /\.dna\/figma\/home\.figma\.json is reached through a link to .*outside the project/.test(r.err + r.out) && !/\n\s+at /.test(r.err), `(figma) explicit cacheDir ".dna/figma", ${args.slice(0, 2).join(' ')}: refused too (got ${r.code})\n${r.out}${r.err}`)
    }
    fs.writeFileSync(path.join(root, 'manifest.config.json'), JSON.stringify({ cacheDir: path.join(away, 'figma'), screens: { home: { figma: 'x', page: 'pages/home.tsx' } } }))
    const ra = dna(root, ['gen-manifest'])
    expect(!/outside the project/.test(ra.err) || !/link to/.test(ra.err), `(figma) an absolute cacheDir is still honoured (got ${ra.code}: ${ra.err})`)
  }

} finally {
  for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
}

console.log(failures ? `\n✗ link-safety: ${failures} failure(s)\n` : '\n✓ link-safety: all checks passed\n')
process.exit(failures ? 1 : 0)
