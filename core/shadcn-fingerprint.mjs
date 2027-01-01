/**
 * Issue #589 (ADR-0006 "Vendored copies (#589)") — the bundled, OFFLINE fingerprint of the shadcn
 * registry, and the one normalization both of its sides use: `scripts/build-shadcn-fingerprint.mjs`
 * (the maintainer's generator, which reads a local clone of the registry's repository) and dna at
 * run time (`core/vendored.mjs`). Nothing here touches the network or git.
 *
 * A LINE of a component file becomes zero or more ENTRIES (`lineEntries`):
 *   - no entry for a blank line, a comment, an import or `export … from` line, a `"use client"` /
 *     `"use server"` directive: none of them holds a style value, and the shadcn CLI rewrites the
 *     import paths and directives on every install (aliases, `rsc: false`);
 *   - one entry per string literal on the line ("…", '…', `…`; an unterminated one runs to the end
 *     of the line): its whitespace-separated tokens, each with the project's Tailwind `prefix`
 *     taken off (`tw-bg-muted`, `tw:bg-muted` → `bg-muted`), sorted, joined by one space, both
 *     quote characters inside it made `"`. So quote style, class order (prettier-plugin-tailwindcss
 *     sorts them), line wrapping inside a literal and the prefix the CLI adds do not matter; an
 *     added, removed or edited class does;
 *   - a line with no literal but a digit (`sideOffset = 4,`, `width: 8`): one entry for the whole
 *     line, its tokens sorted, a trailing `;` or `,` dropped;
 *   - nothing else (`return (`, `}`, a JSX tag with no literal): those lines hold no style value.
 * Everything outside the literals (identifiers, icon component names the CLI swaps for another
 * icon library, JSX structure) is not part of a literal entry.
 *
 * An entry is stored as the first 4 bytes of its SHA-1 (`entryHash`), so the data file stays small
 * (a collision inside one component's set is about 1 in 2 million per line looked up).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

/** The normalization's version: the data file records it and dna refuses a file built with another. */
export const NORMALIZATION = 1
/** The data file's own schema. */
export const SCHEMA = 1
/** The bundled data file. */
export const DATA_FILE = fileURLToPath(new URL('../data/shadcn-registry.json', import.meta.url))

const QUOTES = new Set(['"', "'", '`'])

/** `tok` without the project's Tailwind prefix (components.json `tailwind.prefix`): Tailwind 4
 *  writes it as a first variant (`tw:hover:bg-muted`), Tailwind 3 before the utility, after the
 *  variants and a `!` or `-` (`hover:-tw-mt-2`). #606: the Tailwind 3 form is taken off only for a
 *  prefix that ends in `-` (`tw-`, the form shadcn writes): a prefix without one (`tw`, `t`) is
 *  taken off only as a Tailwind 4 first variant, never from the start of a utility (`t` would
 *  turn `text-sm` into `ext-sm`). A Tailwind 3 prefix with no `-` is then not taken off, so such a
 *  copy reads as project code (findings block; nothing is hidden). */
export function stripPrefix(tok, prefix) {
  if (!prefix) return tok
  const p = prefix.replace(/:$/, '')
  if (p && tok.startsWith(`${p}:`)) return tok.slice(p.length + 1)
  if (!prefix.endsWith('-')) return tok
  // the last top-level `:` (not inside `[...]` or `(...)`) ends the variants
  let depth = 0, cut = -1
  for (let i = 0; i < tok.length; i++) {
    const c = tok[i]
    if (c === '[' || c === '(') depth++
    else if ((c === ']' || c === ')') && depth > 0) depth--
    else if (c === ':' && depth === 0) cut = i
  }
  const head = tok.slice(0, cut + 1)
  let util = tok.slice(cut + 1)
  let lead = ''
  while (util[0] === '!' || util[0] === '-') { lead += util[0]; util = util.slice(1) }
  if (util.startsWith(prefix)) return head + lead + util.slice(prefix.length)
  return tok
}

const bag = (text, prefix) => text.split(/\s+/).filter(Boolean).map((t) => stripPrefix(t.replace(/'/g, '"'), prefix)).sort().join(' ')

/** The string literals of one source line, in order: the text between a quote ("…", '…', `…`) and
 *  the next same quote (a `\` escapes one character), or the rest of the line when it is not closed. */
export function lineLiterals(line) {
  const t = String(line)
  const lits = []
  for (let i = 0; i < t.length;) {
    const q = t[i]
    if (!QUOTES.has(q)) { i++; continue }
    let j = i + 1
    while (j < t.length && t[j] !== q) j += t[j] === '\\' ? 2 : 1
    lits.push(t.slice(i + 1, Math.min(j, t.length)))
    i = j + 1
  }
  return lits
}

/** The entries of one source line (see the module comment), or null when it has none. `prefix`:
 *  the project's Tailwind prefix (only the project's side has one). */
export function lineEntries(line, { prefix = '' } = {}) {
  const t = String(line).trim()
  if (!t) return null
  if (t.startsWith('//') || t.startsWith('/*') || t.startsWith('*')) return null
  if (/^(?:import|export)\b[^"'`]*\bfrom\s*["'`]/.test(t) || /^import\s*["'`(]/.test(t) || /^}\s*from\s*["'`]/.test(t)) return null
  if (/^["'](?:use client|use server)["'];?$/.test(t)) return null
  const lits = lineLiterals(t)
  const entries = lits.map((l) => bag(l, prefix)).filter(Boolean).map((b) => `L ${b}`)
  if (entries.length) return entries
  if (/\d/.test(t)) return [`W ${bag(t.replace(/[;,]+$/, ''), '')}`]
  return null
}

/** The first 4 bytes of the SHA-1 of an entry, as an unsigned 32-bit number. */
export function entryHash(entry) {
  return crypto.createHash('sha1').update(entry).digest().readUInt32BE(0)
}

/** A component's key from a file name: the base name without its extension, lower-case, with no
 *  `-`, `_` or space (`input-otp.tsx`, `InputOTP.tsx` → `inputotp`). */
export function componentKey(file) {
  const base = String(file).split('/').pop().replace(/\.(?:tsx|ts|jsx|js|mjs|cjs)$/, '')
  return base.toLowerCase().replace(/[-_ ]/g, '')
}

/** A sorted, de-duplicated list of 32-bit hashes as base64 (big-endian, 4 bytes each). */
export function encodeHashes(hashes) {
  const sorted = [...new Set(hashes)].sort((a, b) => a - b)
  const buf = Buffer.alloc(sorted.length * 4)
  sorted.forEach((h, i) => buf.writeUInt32BE(h, i * 4))
  return buf.toString('base64')
}
export function decodeHashes(b64) {
  const buf = Buffer.from(String(b64), 'base64')
  const out = new Set()
  for (let i = 0; i + 4 <= buf.length; i += 4) out.add(buf.readUInt32BE(i))
  return out
}

let cached = null
/** The bundled fingerprint: `{ source, components: Map<key, Set<hash>> }`, or `{ problem }` when the
 *  file is missing, unreadable or built for another normalization (vendored files are then judged
 *  as the project's own, and the caller names it). Read once per process. */
export function loadFingerprint(file = DATA_FILE) {
  if (cached && cached.file === file) return cached.value
  let value
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (j?.schema !== SCHEMA || j?.normalization !== NORMALIZATION || !j.components || typeof j.components !== 'object') {
      value = { problem: `the bundled shadcn registry fingerprint has schema ${JSON.stringify(j?.schema)} / normalization ${JSON.stringify(j?.normalization)}, not ${SCHEMA} / ${NORMALIZATION}` }
    } else {
      const components = new Map()
      for (const [k, c] of Object.entries(j.components)) components.set(k, decodeHashes(c.hashes))
      value = { source: j.source, components }
    }
  } catch (e) {
    value = { problem: `the bundled shadcn registry fingerprint could not be read (${e.message})` }
  }
  cached = { file, value }
  return value
}

/** The share of a file's lines with entries a registry component must hold for the file to be a
 *  registry copy (ADR-0006 "Vendored copies (#589)": measured on the corpus). */
export const MATCH_SHARE = 0.6

/**
 * Is `src` (the text of `file`) a copy of the registry component of the same name? Returns
 * `{ component, share, lines, libraryLines: Set<line number> }` when at least MATCH_SHARE of its lines
 * with entries are lines of that component, else `{ component?, share?, reason }`. A line is a
 * library line when every entry it has is in the component's set; a finding on any other line is
 * the project's code.
 */
export function matchFile(fp, file, src, { prefix = '' } = {}) {
  const component = componentKey(file)
  const set = fp.components.get(component)
  if (!set) return { reason: `no registry component is named "${component}"` }
  const libraryLines = new Set()
  let lines = 0
  String(src).split('\n').forEach((line, i) => {
    const e = lineEntries(line, { prefix })
    if (!e) return
    lines++
    if (e.every((x) => set.has(entryHash(x)))) libraryLines.add(i + 1)
  })
  if (!lines) return { component, share: 0, lines, reason: 'it holds no line with a string or a number: nothing to match' }
  const share = libraryLines.size / lines
  if (share < MATCH_SHARE) return { component, share, lines, reason: `${Math.round(share * 100)}% of its ${lines} line(s) are lines of the registry's ${component} (${Math.round(MATCH_SHARE * 100)}% needed)` }
  return { component, share, lines, libraryLines }
}
