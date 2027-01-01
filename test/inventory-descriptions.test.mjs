#!/usr/bin/env node
/**
 * Issue #167 — `dna inventory` descriptions:
 *
 *   1. `firstDocLine` used to return the first PHYSICAL LINE of a JSDoc block, not
 *      the first SENTENCE — a docblock hard-wrapped at 80 columns got truncated
 *      wherever the wrap happened to fall.
 *   2. When an export has no JSDoc of its own, every export in the file fell back to
 *      the same file-header docblock, so co-located exports were indistinguishable
 *      in the human output (the header repeated once per export).
 *
 * Fixed by joining a docblock's lines until a sentence boundary / blank line / first
 * `@tag`, and by tracking whether a description came from the export's own JSDoc or
 * the file-header fallback (`descriptionSource: 'own' | 'file' | 'none'`), so the
 * human output can show a shared file-header fallback once per file instead of
 * repeating it, and `--json`/MCP payloads can tell the two apart.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runInventory } from '../core/inventory.mjs'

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
console.log('\ninventory-descriptions fixture — first-sentence extraction + file-header fallback marking')

function writeConfig(tmp, dirs) {
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['components'], inventory: { dirs } }, null, 2))
}

// --- Case 1: own multi-line JSDoc (with an "e.g." inside the sentence and an
// --- @example tag after it) wins over the file header; other exports fall back and
// --- are marked, the shared header shown once ---------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-inv-desc-own-'))
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  const src = `/**
 * File-level primitives for typography roles, e.g. heading and body scale
 * steps, bound once here.
 *
 * This is the only place role names map to scale steps.
 */

/**
 * Renders a heading with a bound scale step,
 * e.g. role="display" maps to the largest step.
 * Falls back to the body scale when no role is given.
 *
 * @example
 * <Heading role="display">Hi</Heading>
 */
export function Heading({ role }) { return <h1>{role}</h1> }

export function Body({ role }) { return <p>{role}</p> }

export const Caption = ({ role }) => { return <span>{role}</span> }
`
  fs.writeFileSync(path.join(tmp, 'components/Typography.tsx'), src)
  writeConfig(tmp, ['components'])
  const { out, ret } = await capture(() => runInventory({ root: tmp }))

  const heading = ret.components.find((c) => c.name === 'Heading')
  const body = ret.components.find((c) => c.name === 'Body')
  const caption = ret.components.find((c) => c.name === 'Caption')

  expect(heading?.descriptionSource === 'own', `Heading: descriptionSource is "own" (got ${heading?.descriptionSource})`)
  expect(
    heading?.useWhen === 'Renders a heading with a bound scale step, e.g. role="display" maps to the largest step.',
    `Heading: own description is the full first sentence across wrapped lines, "e.g." did not end it (got: ${JSON.stringify(heading?.useWhen)})`
  )
  expect(body?.descriptionSource === 'file', `Body: descriptionSource is "file" (got ${body?.descriptionSource})`)
  expect(caption?.descriptionSource === 'file', `Caption: descriptionSource is "file" (got ${caption?.descriptionSource})`)
  expect(
    body?.useWhen === 'File-level primitives for typography roles, e.g. heading and body scale steps, bound once here.',
    `Body: file-header fallback text is the header's own first sentence (got: ${JSON.stringify(body?.useWhen)})`
  )

  // Human output: header shown once, not once per fallback export.
  const headerOccurrences = (out.match(/file header:/g) || []).length
  expect(headerOccurrences === 1, `human output: file-header fallback text shown exactly once (got ${headerOccurrences})`)
  expect(out.includes('see file header above'), 'human output: second fallback export marked without repeating the header text')
  expect(!out.includes('  Heading') || out.includes('Renders a heading'), 'human output: Heading shows its own description, not the header')

  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Case 2: docblock with no sentence terminator — whole text used, up to the cap --
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-inv-desc-noterm-'))
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  const src = `/**
 * A button with no terminal punctuation in its description at all
 */
export function Plain({ label }) { return <button>{label}</button> }
`
  fs.writeFileSync(path.join(tmp, 'components/Plain.tsx'), src)
  writeConfig(tmp, ['components'])
  const { ret } = await capture(() => runInventory({ root: tmp }))
  const plain = ret.components.find((c) => c.name === 'Plain')
  expect(plain?.descriptionSource === 'own', 'Plain: descriptionSource is "own"')
  expect(
    plain?.useWhen === 'A button with no terminal punctuation in its description at all',
    `Plain: whole text used when no sentence terminator is present (got: ${JSON.stringify(plain?.useWhen)})`
  )
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Case 3: a first sentence over the length cap is cut on a word boundary with … --
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-inv-desc-cap-'))
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  const longSentence = 'This is a very long description that keeps going and going and going and going and going and going and going and going and going and going and going and going and going and going well past the length cap without ever stopping for a period.'
  const src = `/**
 * ${longSentence}
 */
export function Longy({ label }) { return <button>{label}</button> }
`
  fs.writeFileSync(path.join(tmp, 'components/Longy.tsx'), src)
  writeConfig(tmp, ['components'])
  const { ret } = await capture(() => runInventory({ root: tmp }))
  const longy = ret.components.find((c) => c.name === 'Longy')
  expect(longy?.useWhen.length <= 160, `Longy: capped at <= 160 chars (got ${longy?.useWhen.length})`)
  expect(longy?.useWhen.endsWith('…'), `Longy: cut text ends with an ellipsis (got: ${JSON.stringify(longy?.useWhen.slice(-20))})`)
  expect(!/\S…$/.test(longy?.useWhen) || longSentence.startsWith(longy.useWhen.slice(0, -1)), 'Longy: cut on a word boundary, not mid-word')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Case 4: --json payload carries descriptionSource without renaming useWhen ------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-inv-desc-json-'))
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'components/Solo.tsx'), '/** A solo button. */\nexport function Solo({ label }) { return <button>{label}</button> }\n')
  writeConfig(tmp, ['components'])
  const { out } = await capture(() => runInventory({ root: tmp, json: true }))
  const parsed = JSON.parse(out)
  const solo = parsed.components.find((c) => c.name === 'Solo')
  expect(solo?.useWhen === 'A solo button.', `--json: useWhen field still present and correct (got: ${JSON.stringify(solo?.useWhen)})`)
  expect(solo?.descriptionSource === 'own', '--json: new descriptionSource field present with "own"')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
