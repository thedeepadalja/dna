#!/usr/bin/env node
/**
 * Issue #659 — the number patterns are linear, and read every string as they did.
 *
 * `\d+\.?\d*` and `\d*\.?\d+` can split a run of digits two ways, so a failing match backtracked over
 * every split: 20,000 digits took 0.3 to 1.5 s, and a stylesheet value or a token file a repository
 * holds is not trusted. The 13 patterns (and the unanchored `(-?[\d.]+)\s*px` of core/check-document.mjs) are now `\d+(?:\.\d*)?|\.\d+` and `\d+(?:\.\d+)?|\.\d+`.
 *
 *   [same]   each pattern (read out of its source file, so this tests what ships) and the pattern it
 *            replaced (copied below) give the same answer, groups and index included, on every sample
 *   [time]   50,000 digits, in the places a number can sit, are answered in under 50 ms per pattern
 *   [shape]  no source line writes the two-way split again (`\d+\.?\d*`, `\d*\.?\d+`) or an unanchored `(-?[\d.]+)`
 *
 * KILLS (each applied once):
 *   R1  any one pattern back to its old spelling       → [same] (not found) and [shape]
 *   R2  `(?:\.\d*)?` made `(?:\.\d*)*` in one pattern  → [same] or [time]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

const A = String.raw`\d+(?:\.\d*)?|\.\d+`
const B = String.raw`(?:\d+(?:\.\d+)?|\.\d+)`
// [file, the pattern as the file now writes it, the pattern it replaced]
const PATTERNS = [
  ['core/fonts.mjs', String.raw`/^[+-]?(?:${A})(?:[a-z]+|%)$/i`, /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[a-z]+|%)$/i],
  ['core/color-space.mjs', String.raw`/^[+-]?(?:${A})(?:e[+-]?\d+)?$/i`, /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i],
  ['core/identity.mjs', String.raw`/^(-?(?:${A}))([a-z%]*)$/i`, /^(-?(?:\d+\.?\d*|\.\d+))([a-z%]*)$/i],
  ['core/identity.mjs', String.raw`/^(-?${B})em$/`, /^(-?\d*\.?\d+)em$/],
  ['core/ts-theme.mjs', String.raw`/^-?(?:${A})(?:px|rem|em)$/`, /^-?(?:\d+\.?\d*|\.\d+)(?:px|rem|em)$/],
  ['core/dtcg.mjs', String.raw`/^\s*(-?${B})(px|rem)\s*$/`, /^\s*(-?\d*\.?\d+)(px|rem)\s*$/],
  ['core/health.mjs', String.raw`/^([+-]?(?:${A}))(%?)$/`, /^([+-]?(?:\d+\.?\d*|\.\d+))(%?)$/],
  ['core/style-syntax.mjs', String.raw`/^hsla?\(\s*(-?${B})(?:deg)?\s*[,\s]\s*(${B})%\s*[,\s]\s*(${B})%\s*(?:[,/]\s*(${B})(%?)\s*)?\)$/`, /^hsla?\(\s*(-?\d*\.?\d+)(?:deg)?\s*[,\s]\s*(\d*\.?\d+)%\s*[,\s]\s*(\d*\.?\d+)%\s*(?:[,/]\s*(\d*\.?\d+)(%?)\s*)?\)$/],
  ['core/color-forms.mjs', String.raw`/^(-?${B})(?:deg)?\s+(${B})%\s+(${B})%(?:\s*\/\s*(${B}%?))?$/`, /^(-?\d*\.?\d+)(?:deg)?\s+(\d*\.?\d+)%\s+(\d*\.?\d+)%(?:\s*\/\s*(\d*\.?\d+%?))?$/],
  ['render/rendered.mjs', String.raw`/^[+-]?(${A})(px|rem|em|%|vw|vh|vmin|vmax|pt|pc|cm|mm|in|ch|ex)?$/i`, /^[+-]?(\d+\.?\d*|\.\d+)(px|rem|em|%|vw|vh|vmin|vmax|pt|pc|cm|mm|in|ch|ex)?$/i],
  ['core/check-document.mjs', String.raw`/(-?(?<![\d.])[\d.]+)\s*px/`, /(-?[\d.]+)\s*px/],
  ['core/contrast.mjs', String.raw`/^[+-]?(${A})$/`, /^[+-]?(\d+\.?\d*|\.\d+)$/],
]
const NUMBER_SRC = [String.raw`[+-]?(?:${A})(?:e[+-]?\d+)?`, String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?`] // core/color-forms.mjs, a source string

const SAMPLES = ['', '.', '-', '+', '0', '1', '12', '007', '1.5', '.5', '5.', '..5', '1..2', '1.2.3', '-1', '+1', '-.5', '+.5', '-5.', '+-1', '--1', '1e3', '1E-3', '.5e+2', '1e', 'e3',
  '12px', '1.5rem', '.5em', '5.px', '-0.5em', '+2rem', '12 px', ' 12px ', '\t1.5rem\n', '1.5%', '50%', '.5%', '5.%', '%', 'px', '1.5.5px', '10vw', '3pt', '2ch',
  'length:12px', 'calc(1px)', 'hsl(120, 50%, 50%)', 'hsla(120,50%,50%,.5)', 'hsl(.5deg 1.5% 2% / .5)', 'hsl(120 50% 50%)', 'hsl(-5. 5% 5%)', 'hsl(120, 50, 50)',
  '120 50% 50%', '120deg 50% 50% / 50%', '120 50% 50% / .5', '-120 .5% 5.5%', '120 50% 50% /', '1 2 3', '12.5.%',
  '12px', '-1.5 px', '5-3px', '.5px', 'a1px', '1..2px', '1px2px', '- px', '-px', '1 1px', 'x-.px', '--5px', '1.2.3px', '4\tpx', 'width: 10px', '1-2-3px', '.-.px', '-.', '1e3px', '12 PX']
const sameExec = (a, b) => JSON.stringify(a && [...a, a.index]) === JSON.stringify(b && [...b, b.index])

// [same]
for (const [file, src, old] of PATTERNS) {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8')
  const found = text.includes(src)
  expect(found, `[same] ${file} writes ${src.slice(0, 70)}${src.length > 70 ? '…' : ''}`)
  if (!found) continue
  const re = new Function(`return ${src}`)()
  const bad = SAMPLES.filter((s) => !sameExec(re.exec(s), old.exec(s)))
  expect(bad.length === 0 && re.flags === old.flags, `[same] ${file} ${src.slice(0, 40)}…: the same answer as the old pattern on ${SAMPLES.length} samples${bad.length ? ` — differs on ${JSON.stringify(bad)}` : ''}`)
}
{
  const text = fs.readFileSync(path.join(ROOT, 'core/color-forms.mjs'), 'utf8')
  expect(text.includes('String.raw`' + NUMBER_SRC[0] + '`'), '[same] core/color-forms.mjs NUMBER_SRC is the linear form')
  const [neu, old] = NUMBER_SRC.map((s) => new RegExp(`^(${s})$`, 'i'))
  const bad = SAMPLES.filter((s) => !sameExec(neu.exec(s), old.exec(s)))
  expect(bad.length === 0, `[same] NUMBER_SRC: the same answer as the old source on ${SAMPLES.length} samples${bad.length ? ` — differs on ${JSON.stringify(bad)}` : ''}`)
}

// [time]
{
  const D = '1'.repeat(50000)
  const places = [(d) => d + 'x', (d) => '-' + d + 'px!', (d) => d + '.' + d + '%!', (d) => '.' + d + 'x', (d) => 'hsl(' + d + 'x', (d) => 'hsl(1 ' + d + 'x', (d) => 'hsl(1, 1%, ' + d + 'x', (d) => '1 1% ' + d + 'x', (d) => d + ' ' + d + '% 1%x', (d) => d + ' '.repeat(1000) + 'x', (d) => '-' + d + '-' + d + 'px-']
  const all = [...PATTERNS.map(([file, src]) => [file + ' ' + src.slice(0, 30), new Function(`return ${src}`)()]), ['color-forms NUMBER_SRC', new RegExp(`^(${NUMBER_SRC[0]})$`, 'i')]]
  for (const [name, re] of all) {
    let worst = 0
    for (const make of places) { const s = make(D); const t = process.hrtime.bigint(); re.test(s); re.exec(s); worst = Math.max(worst, Number(process.hrtime.bigint() - t) / 1e6) }
    expect(worst < 50, `[time] ${name}…: 50,000 digits in ${places.length} places, worst ${worst.toFixed(1)} ms (under 50)`)
  }
}

// [shape]
{
  const files = []
  for (const d of ['core', 'render', 'mcp', 'bin', 'figma']) { try { for (const f of fs.readdirSync(path.join(ROOT, d))) if (f.endsWith('.mjs')) files.push(`${d}/${f}`) } catch { /* no such folder */ } }
  const offenders = []
  for (const f of files) fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return
    if (/\\d\+\\\.\?\\d\*|\\d\*\\\.\?\\d\+|\(-\?\[\\d\.\]\+\)/.test(line)) offenders.push(`${f}:${i + 1}`)
  })
  expect(offenders.length === 0, `[shape] no source line writes \\d+\\.?\\d* or \\d*\\.?\\d+${offenders.length ? ` — ${offenders.join(', ')}` : ''}`)
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
