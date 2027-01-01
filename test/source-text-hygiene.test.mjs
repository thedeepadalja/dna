#!/usr/bin/env node
/**
 * Repo hygiene — every shipped source file must be TEXT.
 *
 * Added after a raw NUL byte (0x00), used as a placeholder sentinel inside a string
 * replacement, was written literally into `core/color-forms.mjs` (#175). The module ran
 * correctly, which is exactly why it slipped through: the damage is to everything that
 * reads the file AS TEXT rather than executes it. Git classifies the file as binary, so
 * it shows as `Bin 0 -> 7846 bytes` with no diff in review or on GitHub — a reviewer
 * cannot review it at all — and `file` reports "data". This package also relies on
 * structural source-greps (`check:generic`'s wall, the fabrication-class tests, and
 * #175's own "no duplicate colour-form regex" check), any of which a text tool may
 * silently skip or mis-scan on a file it considers binary. That is design-law test 5 in
 * its purest form: a file that was matched for scanning must never end up neither
 * examined nor accounted for.
 *
 * So: no C0 control characters anywhere under the shipped directories, except the three
 * that legitimately occur in text — tab, newline, carriage return. A sentinel character
 * is not forbidden in general; writing one as a RAW BYTE instead of an escape sequence
 * (a JS string escape) is.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIRS = ['core', 'bin', 'mcp', 'render', 'figma', 'test', 'scripts']
const ALLOWED = new Set([0x09, 0x0a, 0x0d]) // tab, newline, carriage return

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nsource text hygiene — every shipped source file is text a reviewer (and a text tool) can read')

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const fp = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(fp, out); continue }
    if (/\.(mjs|js|cjs|json|md)$/.test(e.name)) out.push(fp)
  }
  return out
}

let scanned = 0
const offenders = []
for (const dir of DIRS) {
  for (const f of walk(path.join(ROOT, dir))) {
    scanned++
    const buf = fs.readFileSync(f)
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i]
      if (b < 0x20 && !ALLOWED.has(b)) {
        // report the line, so the fix is one look away rather than a byte hunt
        const line = buf.subarray(0, i).toString('utf8').split('\n').length
        offenders.push(`${path.relative(ROOT, f)}:${line} — 0x${b.toString(16).padStart(2, '0')}`)
        break
      }
    }
  }
}
expect(scanned > 0, `scanned ${scanned} shipped source file(s) across ${DIRS.length} director(ies) — the guard is live, not a no-op`)
expect(offenders.length === 0,
  offenders.length
    ? `raw C0 control byte(s) in source — write them as an escape sequence (e.g. '\\u0000'), never as a raw byte: ${offenders.join(' | ')}`
    : 'no raw C0 control bytes (only tab/newline/carriage-return) — git, `file` and every source-grep still see text')

console.log(failures ? `\n✗ source text hygiene — ${failures} failure(s).` : '\n✓ source text hygiene — all shipped source is text.')
process.exit(failures ? 1 : 0)
