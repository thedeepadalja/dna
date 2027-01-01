#!/usr/bin/env node
/**
 * Issue #589 — builds `data/shadcn-registry.json`, the bundled OFFLINE fingerprint of the shadcn
 * registry (ADR-0006 "Vendored copies (#589)"). A maintainer runs it; dna never does, and it never
 * runs in a user's project. It reads a LOCAL clone of https://github.com/shadcn-ui/ui (bare or not)
 * and walks its whole history, so every version of every style a project may have copied is
 * covered, not only today's:
 *
 *   git clone --bare https://github.com/shadcn-ui/ui /tmp/shadcn-ui.git
 *   node scripts/build-shadcn-fingerprint.mjs /tmp/shadcn-ui.git            # writes data/shadcn-registry.json
 *   node scripts/build-shadcn-fingerprint.mjs /tmp/shadcn-ui.git --rev <sha> --out <file>
 *
 * What it reads, at every commit of the history of `--rev` (HEAD by default):
 *   - the component sources of every registry style: `apps/www/registry/<style>/ui`,
 *     `deprecated/www/registry/<style>/ui`, `apps/www/components/ui` (before the registry),
 *     `apps/v4/registry/<style>/ui`, `apps/v4/registry/ui`, the generated `apps/v4/styles/<style>/ui`
 *     and `ui-rtl` (tracked until mid-2026), and `apps/v4/examples/<base>/ui`;
 *   - after the generated styles stopped being tracked: the bases (`apps/v4/registry/bases/<base>/ui`,
 *     whose classes are `cn-*` placeholders) with each `cn-*` class replaced by the classes its
 *     style sheet (`apps/v4/registry/styles/style-<name>.css`) `@apply`s, for every style.
 * Each file's lines are normalized and hashed by `core/shadcn-fingerprint.mjs` (the one
 * normalization dna also uses at run time), and kept per component (the file's base name).
 * Only git plumbing is run (`log`, `ls-tree`, `cat-file`), with a fixed, hook-free configuration.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { lineEntries, entryHash, componentKey, encodeHashes, NORMALIZATION, SCHEMA } from '../core/shadcn-fingerprint.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt }
const clone = args.find((a, i) => !a.startsWith('--') && !['--rev', '--out'].includes(args[i - 1]))
if (!clone) { console.error('usage: node scripts/build-shadcn-fingerprint.mjs <local clone of shadcn-ui/ui> [--rev <rev>] [--out <file>]'); process.exit(2) }
const REV = opt('--rev', 'HEAD')
const OUT = path.resolve(opt('--out', path.join(here, '..', 'data', 'shadcn-registry.json')))

const git = (a, input) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-C', clone, ...a], { encoding: input === undefined ? 'utf8' : 'buffer', input, maxBuffer: 1 << 30, env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_CONFIG_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1' } })

// the component files of the registry styles, at any time in the history
const COMPONENT_RE = /^(?:(?:apps\/www|deprecated\/www)\/registry\/[^/]+\/ui|apps\/www\/components\/ui|apps\/v4\/registry\/(?!bases\/)[^/]+\/ui|apps\/v4\/registry\/ui|apps\/v4\/styles\/[^/]+\/ui(?:-rtl)?|apps\/v4\/examples\/[^/]+\/ui)\/[^/]+\.(?:tsx|ts|jsx)$/
const BASE_RE = /^apps\/v4\/registry\/bases\/[^/]+\/ui\/[^/]+\.(?:tsx|ts|jsx)$/
const STYLE_RE = /^apps\/v4\/registry\/styles\/style-[^/]+\.css$/
const SPECS = ['apps/www/registry', 'deprecated/www/registry', 'apps/www/components/ui', 'apps/v4/registry', 'apps/v4/styles', 'apps/v4/examples']

const head = git(['rev-parse', '--verify', `${REV}^{commit}`]).trim()
const headDate = git(['show', '-s', '--format=%cI', head]).trim()

// 1. every blob any of those paths ever held (`--raw`: the new blob of each change)
const blobs = new Map() // blob → component key
const log = git(['log', head, '--full-history', '--format=%x01%H', '--raw', '--no-abbrev', '--no-renames', '-z', '--', ...SPECS])
const commitsWithBases = new Set()
let commits = 0
for (const chunk of log.split('\x01').slice(1)) {
  commits++
  const parts = chunk.split('\0')
  const sha = parts[0].trim().split('\n')[0]
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const meta = parts[i].replace(/^\n/, '')
    const file = parts[i + 1]
    const m = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) ([A-Z])/.exec(meta)
    if (!m || m[2] === 'D') continue
    if (COMPONENT_RE.test(file) && !/\/(?:_|index\.)[^/]*$/.test(file)) blobs.set(m[1], componentKey(file))
    if (BASE_RE.test(file) || STYLE_RE.test(file)) commitsWithBases.add(sha)
  }
}

/** The texts of `ids`, one `cat-file --batch` for all. */
function readBlobs(ids) {
  const out = new Map()
  if (!ids.length) return out
  const buf = git(['cat-file', '--batch'], Buffer.from(ids.join('\n') + '\n'))
  let at = 0
  for (const id of ids) {
    const nl = buf.indexOf(10, at)
    const m = /^([0-9a-f]+) (\w+) (\d+)$/.exec(buf.toString('utf8', at, nl))
    if (!m) throw new Error(`cat-file: no object ${id}`)
    const end = nl + 1 + Number(m[3])
    out.set(id, buf.toString('utf8', nl + 1, end))
    at = end + 1
  }
  return out
}

const sets = new Map() // component key → Set<hash>
const addText = (key, text) => {
  let s = sets.get(key)
  if (!s) sets.set(key, (s = new Set()))
  for (const line of text.split('\n')) for (const e of lineEntries(line) ?? []) s.add(entryHash(e))
}
const texts = readBlobs([...blobs.keys()])
for (const [id, key] of blobs) addText(key, texts.get(id))

// 2. the bases with each style applied, at every commit where the generated styles are not tracked
/** `.cn-x { @apply a b c; }` rules of a style sheet → Map<cn-x, "a b c">. */
function styleMap(css) {
  const map = new Map()
  for (const m of css.matchAll(/\.(cn-[\w-]+)\s*\{\s*@apply\s+([^;}]+);?\s*\}/g)) map.set(m[1], ((map.get(m[1]) ?? '') + ' ' + m[2]).trim())
  return map
}
/** `text` with every `cn-*` class inside a literal replaced by what `map` gives it (nothing when
 *  the style gives it nothing). */
function applyStyle(text, map) {
  return text.replace(/(["'`])((?:(?!\1)[^\\]|\\.)*)\1/g, (all, q, body) => (/\bcn-[\w-]/.test(body) ? q + body.split(/(\s+)/).map((t) => (t.startsWith('cn-') ? (map.get(t) ?? '') : t)).join('') + q : all))
}
let styled = 0
const pairsDone = new Set()
for (const sha of commitsWithBases) {
  const tree = git(['ls-tree', '-r', '-z', '--full-name', sha, '--', 'apps/v4/registry/bases', 'apps/v4/registry/styles', 'apps/v4/styles']).split('\0').filter(Boolean)
  const entries = tree.map((l) => { const [meta, file] = l.split('\t'); return { blob: meta.split(' ')[2], file } })
  if (entries.some((e) => /^apps\/v4\/styles\/[^/]+\/ui\//.test(e.file))) continue // the generated styles are read above
  const bases = entries.filter((e) => BASE_RE.test(e.file))
  const styles = entries.filter((e) => STYLE_RE.test(e.file))
  const need = [...bases, ...styles].map((e) => e.blob).filter((b) => !texts.has(b))
  for (const [b, t] of readBlobs([...new Set(need)])) texts.set(b, t)
  for (const st of styles) {
    const map = styleMap(texts.get(st.blob))
    for (const b of bases) {
      const pair = `${b.blob}:${st.blob}`
      if (pairsDone.has(pair)) continue
      pairsDone.add(pair)
      addText(componentKey(b.file), applyStyle(texts.get(b.blob), map))
      styled++
    }
  }
}

const components = {}
let total = 0
for (const key of [...sets.keys()].sort()) {
  const s = sets.get(key)
  total += s.size
  components[key] = { lines: s.size, hashes: encodeHashes([...s]) }
}
const data = {
  schema: SCHEMA,
  normalization: NORMALIZATION,
  source: { repo: 'https://github.com/shadcn-ui/ui', commit: head, date: headDate, commits, files: blobs.size, styledBases: styled },
  hash: 'sha1, first 4 bytes, big-endian, base64 per component',
  components,
}
fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, JSON.stringify(data) + '\n')
console.log(`wrote ${OUT}: ${Object.keys(components).length} components, ${total} line hashes, ${blobs.size} file versions + ${styled} styled bases from ${commits} commits (to ${head.slice(0, 12)}, ${headDate}), ${fs.statSync(OUT).size} bytes`)
