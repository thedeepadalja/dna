#!/usr/bin/env node
/**
 * Issue #586 — file readers and style dialects. A file reader (core/readers.mjs) finds raw style
 * material in a file type; a style dialect (core/dialects.mjs) turns material into facts. One
 * registry for each; a dialect names the file readers it works with and the material it reads.
 *
 *   1. the two registries, in their fixed order, and how they fit: a dialect claims material by
 *      kind (the built-in ones name no reader), every kind it reads is one a reader it may read
 *      from finds, and every styling kind a built-in reader finds has a dialect but the CSS-in-JS
 *      ones (#587: `style-template`, `style-call`, `style-prop`), which no dialect reads yet, so
 *      they are `unread`;
 *   2. the split: a file reader module reaches no dialect (nor the value grammar they share), a
 *      dialect reaches no file reader, and neither reaches the model, the identity, the rules,
 *      bind or judge;
 *   3. a toy file reader and a toy dialect, registered here alone (no core edit), run: `dna
 *      check`'s lint step reads the toy file through them and the toy facts reach the judge as
 *      findings; the toy reader's class strings are read by the built-in Tailwind dialect with no
 *      edit of it (a new file type gets the dialects of the kinds it finds); a toy dialect for an
 *      existing reader's material (a JS/TS object property) adds its facts beside the built-in
 *      ones; and material the toy reader finds that no dialect reads is `unread`, with a reason,
 *      in `check --json`'s lint `stepResults`;
 *   4. removed again, the registries are the built-in ones and the toy file is not read.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fileReaders, registerFileReader, JSTS_READER, POSTCSS_READER } from '../core/readers.mjs'
import { styleDialects, registerDialect, dialectsFor } from '../core/dialects.mjs'
import { RESOLVERS, resolverFor } from '../core/resolvers.mjs'
import { factOf } from '../core/fact.mjs'
import { buildCheckDocument } from '../core/check-document.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

await loadDefaultTypescript()

const CORE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core')
const stripAllow = (t) => t.replace(/ \(or dna allow [^\n]*? --why "<reason>"\)/g, '').replace(/; or dna allow [^\n]*? --why "<reason>"\)/g, ')') // #666: the closing option is asserted in test/spec-value-path.test.mjs
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = JSON.stringify

// ── 1. the registries ──
const BUILT_IN_READERS = ['jsts', 'postcss']
const BUILT_IN_DIALECTS = ['tailwind-classes', 'inline-style-objects', 'next-font', 'css-declarations']
// the kinds that are styling by their syntax: material no dialect reads is `unread`
const STYLING = { jsts: ['class-string'], postcss: ['declaration', 'class-string'] }
// #587 — the CSS-in-JS styling the JS/TS reader finds (core/css-in-js.mjs), read by no dialect yet
const NOT_READ_YET = { jsts: ['style-template', 'style-call', 'style-prop'] }
{
  const readers = fileReaders(), dialects = styleDialects()
  expect(J(readers.map((r) => r.id)) === J(BUILT_IN_READERS), `[1] the file readers, in order: ${J(readers.map((r) => r.id))}`)
  expect(J(dialects.map((d) => d.id)) === J(BUILT_IN_DIALECTS), `[1] the style dialects, in order: ${J(dialects.map((d) => d.id))}`)
  expect(Object.isFrozen(readers) && Object.isFrozen(dialects) && readers === fileReaders() && dialects === styleDialects(), '[1] one registry each, frozen')
  expect(readers[0] === JSTS_READER && readers[1] === POSTCSS_READER, '[1] the registry entries are JSTS_READER and POSTCSS_READER')
  expect(readers.every((r) => typeof r.id === 'string' && typeof r.test === 'function' && Array.isArray(r.finds) && typeof r.read === 'function' && Object.isFrozen(r)), '[1] every file reader is a frozen { id, test, finds, read }')
  expect(dialects.every((d) => typeof d.id === 'string' && d.readers === undefined && Array.isArray(d.reads) && typeof d.read === 'function' && Object.isFrozen(d)), '[1] every built-in dialect is a frozen { id, reads, read } that claims its material by kind (no `readers` list)')
  const misfit = []
  for (const d of dialects) for (const k of d.reads) if (!readers.some((r) => (!d.readers || d.readers.includes(r.id)) && r.finds.includes(k))) misfit.push(`${d.id}: no reader finds ${k}`)
  expect(!misfit.length, `[1] every dialect's readers exist and find what it reads${misfit.length ? ` (got: ${misfit.join('; ')})` : ''}`)
  const orphan = []
  for (const [rid, kinds] of Object.entries(STYLING)) for (const k of kinds) if (!dialectsFor(rid).reads(k)) orphan.push(`${rid}/${k}`)
  expect(!orphan.length, `[1] every styling kind a built-in reader finds has a dialect, but the CSS-in-JS ones${orphan.length ? ` (got: ${orphan.join('; ')})` : ''}`)
  const read = []
  for (const [rid, kinds] of Object.entries(NOT_READ_YET)) for (const k of kinds) if (dialectsFor(rid).reads(k) || !fileReaders().find((r) => r.id === rid).finds.includes(k)) read.push(`${rid}/${k}`)
  expect(!read.length, `[1] the CSS-in-JS kinds are found by the JS/TS reader and read by no dialect yet, so they are unread${read.length ? ` (got: ${read.join('; ')})` : ''}`)
  expect(J(RESOLVERS.jsts.finds) === J(['class-string', 'object-entry', 'import', 'style-template', 'style-call', 'style-prop']) && J(RESOLVERS.postcss.finds) === J(['declaration', 'class-string']), '[1] each reader names the material it finds')
}

// ── 2. the split ──
{
  const importsOf = (file) => {
    const src = fs.readFileSync(path.join(CORE, file), 'utf8')
    const out = new Set()
    for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"]+)\1/g)) out.add(path.relative(CORE, path.resolve(CORE, path.dirname(file), m[2])).split(path.sep).join('/'))
    return [...out]
  }
  const reaches = (start, forbidden) => {
    const seen = new Map([[start, [start]]])
    const queue = [start]
    while (queue.length) {
      const f = queue.shift()
      for (const dep of importsOf(f)) {
        if (seen.has(dep)) continue
        seen.set(dep, [...seen.get(f), dep])
        if (fs.existsSync(path.join(CORE, dep))) queue.push(dep)
      }
    }
    return [...seen].filter(([f]) => forbidden(f)).map(([, chain]) => chain.join(' → '))
  }
  const core = fs.readdirSync(CORE).filter((n) => n.endsWith('.mjs'))
  const fileReaderModules = core.filter((n) => n.startsWith('reader-'))
  const dialectModules = core.filter((n) => n.startsWith('dialect-'))
  expect(J(fileReaderModules) === J(['reader-jsts.mjs', 'reader-stylesheet.mjs']) && dialectModules.length === 4, `[2] the modules: ${fileReaderModules.join(', ')}; ${dialectModules.join(', ')}`)
  const NEVER = new Set(['model.mjs', 'identity.mjs', 'rules.mjs', 'bind.mjs', 'judge.mjs', 'resolvers.mjs'])
  for (const m of fileReaderModules) {
    const hits = reaches(m, (f) => NEVER.has(f) || f === 'dialects.mjs' || f === 'css-values.mjs' || f.startsWith('dialect-'))
    expect(!hits.length, `[2] the file reader core/${m} reaches no dialect, no value grammar, no model and no judge${hits.length ? ` (got: ${hits.join('; ')})` : ''}`)
  }
  for (const m of [...dialectModules, 'css-values.mjs', 'dialects.mjs']) {
    const hits = reaches(m, (f) => NEVER.has(f) || f === 'readers.mjs' || f.startsWith('reader-'))
    expect(!hits.length, `[2] core/${m} reaches no file reader, no model and no judge${hits.length ? ` (got: ${hits.join('; ')})` : ''}`)
  }
}

// ── 3. a toy file reader and a toy dialect, from this test alone ──
// The toy file type: one `prop = value` per line, `class: …` lines (a class string, the material
// kind the built-in readers also find) and `@mystery …` lines no dialect reads.
const TOY_READER = {
  id: 'toy',
  test: (f) => f.endsWith('.toy'),
  finds: ['toy-rule', 'class-string', 'toy-mystery'],
  read(file, src, _opts, dialects) {
    const facts = [], unread = []
    src.split('\n').forEach((text, i) => {
      const at = { file, line: i + 1 }
      const rule = /^\s*([\w-]+)\s*=\s*(.+?)\s*$/.exec(text)
      const cls = /^class:\s*(.*)$/.exec(text)
      if (cls) { const tokens = cls[1].split(/\s+/).filter(Boolean); if (!dialects.read('class-string', tokens, at, _opts, facts)) unread.push(dialects.unread('class-string', at)) }
      else if (rule) dialects.read('toy-rule', { prop: rule[1], value: rule[2] }, at, _opts, facts)
      else if (/^@mystery\b/.test(text) && !dialects.read('toy-mystery', text, at, _opts, facts)) unread.push(dialects.unread('toy-mystery', at))
    })
    return { facts, unread, classStrings: [] }
  },
}
// A toy dialect: a hex colour → a colour fact, made the one way every dialect makes one.
const toyColour = (prop, hex, at, source) => factOf({ file: at.file, line: at.line, origin: 'decl', raw: `${prop}: ${hex}`, isToken: false, isLiteral: true, kind: 'color', hex: hex.toLowerCase() }, prop, source)
const TOY_DIALECT = {
  id: 'toy-colours',
  readers: ['toy', 'jsts'],
  reads: ['toy-rule', 'object-entry'],
  read(kind, m, at) {
    if (kind === 'toy-rule') return /^#[0-9a-f]{6}$/i.test(m.value) ? toyColour(m.prop, m.value, at, 'css') : null
    // an existing reader's material: a JS/TS object's `toyTint` key, which no built-in dialect reads
    return m.key === 'toyTint' && m.literal === 'string' ? toyColour(m.key, m.text, at, 'inline') : null
  },
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-dialects-'))
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }))
const w = (f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
w('ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['styles/*.css'] }))
w('styles/tokens.css', ':root { --brand: #123456; }\n')
w('ui/a.toy', 'color = #FF0000\nwidth = 3\n@mystery shade 4\nbackground = #123456\n')
w('ui/b.tsx', "export const B = () => <div style={{ color: '#00ff00', toyTint: '#0000FF' }} />\n")
// the lint step prints its report; only the document is asked about here
const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn() } finally { console.log = log } }
const lintDoc = () => quiet(() => buildCheckDocument({ root, audit: true, only: ['lint'] }))
const at = (doc, file) => doc.findings.filter((f) => f.file === file).map((f) => `${f.line} ${f.rule} ${f.message ?? ''}`.trim())

const before = await lintDoc()
{
  const toyBefore = before.findings.filter((f) => f.file === 'ui/a.toy')
  expect(!toyBefore.length && resolverFor('ui/a.toy', {}) === null, '[3] before: no reader reads the toy file')
}
const unregisterReader = registerFileReader(TOY_READER)
const unregisterDialect = registerDialect(TOY_DIALECT)
let during
try {
  expect(J(fileReaders().map((r) => r.id)) === J([...BUILT_IN_READERS, 'toy']) && J(styleDialects().map((d) => d.id)) === J([...BUILT_IN_DIALECTS, 'toy-colours']), '[3] each registered after the built-in ones')
  expect(resolverFor('ui/a.toy', {}) === RESOLVERS.toy && resolverFor('ui/b.tsx', {}) === RESOLVERS.jsts, '[3] resolverFor finds the toy reader for a .toy file, and the JS/TS reader as before')
  const read = RESOLVERS.toy.read('ui/a.toy', fs.readFileSync(path.join(root, 'ui/a.toy'), 'utf8'), {})
  expect(J(read.facts) === J([{ file: 'ui/a.toy', line: 1, kind: 'color', prop: 'color', value: '#ff0000', source: 'css' }, { file: 'ui/a.toy', line: 4, kind: 'color', prop: 'background', value: '#123456', source: 'css' }]), `[3] the toy reader's material, read by the toy dialect (got ${J(read.facts)})`)
  expect(J(read.unread) === J([{ file: 'ui/a.toy', line: 3, construct: 'toy-mystery', reason: 'no style dialect reads toy-mystery material in the toy reader' }]), `[3] material no dialect reads is unread, with a reason (got ${J(read.unread)})`)
  // a new file type gets the built-in dialect of a kind it finds: no edit of the Tailwind dialect
  const classes = RESOLVERS.toy.read('ui/c.toy', 'class: md:p-[13px] bg-red-500 flex\n', {})
  expect(J(classes.facts) === J([{ file: 'ui/c.toy', line: 1, kind: 'spacing', prop: 'p', value: 13, unit: 'px', source: 'class', variants: 'md:' }, { file: 'ui/c.toy', line: 1, kind: 'color', prop: 'bg', value: 'red-500', source: 'class' }]) && !classes.unread.length, `[3] the toy reader's class string is read by the built-in Tailwind dialect, unedited (got ${J(classes.facts)})`)
  const noFile = (facts) => J(facts.map(({ file, ...f }) => f))
  expect(noFile(RESOLVERS.jsts.read('ui/d.tsx', 'export const D = () => <div className="md:p-[13px] bg-red-500 flex" />\n', {}).facts) === noFile(classes.facts), '[3] … the same facts the JS/TS reader makes of the same class string')
  const tsx = RESOLVERS.jsts.read('ui/b.tsx', fs.readFileSync(path.join(root, 'ui/b.tsx'), 'utf8'), {})
  expect(J(tsx.facts.map((f) => `${f.prop}=${f.value}/${f.source}`)) === J(['color=#00ff00/inline', 'toyTint=#0000ff/inline']), `[3] a toy dialect for the JS/TS reader's object entries adds its facts after the built-in dialect's (got ${J(tsx.facts.map((f) => `${f.prop}=${f.value}`))})`)
  during = await lintDoc()
  const toy = at(during, 'ui/a.toy')
  expect(J(toy.map(stripAllow)) === J(['1 color-family-allowlist color: #FF0000', '4 color-family-allowlist background: #123456']), `[3] the toy facts reach the judge: each colour literal is a finding, as one in a stylesheet is (got ${J(toy)})`)
  const tsxFindings = at(during, 'ui/b.tsx'), tsxBefore = at(before, 'ui/b.tsx')
  expect(tsxFindings.length === tsxBefore.length + 1 && tsxBefore.every((f) => tsxFindings.includes(f)), `[3] the JS/TS file keeps its findings and gains the toy dialect's (got ${J(tsxFindings)}, before ${J(tsxBefore)})`)
  const unread = during.stepResults.find((s) => s.id === 'lint')?.unread
  expect(J(unread) === J([{ file: 'ui/a.toy', line: 3, construct: 'toy-mystery', reason: 'no style dialect reads toy-mystery material in the toy reader' }]), `[3] the unread material reaches check --json's lint stepResults (got ${J(unread)})`)
} finally {
  unregisterDialect()
  unregisterReader()
}

// ── 4. removed again ──
{
  expect(J(fileReaders().map((r) => r.id)) === J(BUILT_IN_READERS) && J(styleDialects().map((d) => d.id)) === J(BUILT_IN_DIALECTS), '[4] the registries are the built-in ones again')
  expect(!('toy' in RESOLVERS) && resolverFor('ui/a.toy', {}) === null, '[4] no reader reads the toy file')
  const after = await lintDoc()
  expect(J(after.findings) === J(before.findings) && J(after.stepResults.find((s) => s.id === 'lint')?.unread) === '[]', '[4] check reads the project exactly as before the toy was registered')
  let threw = 0
  try { registerFileReader({ id: 'jsts', test: () => false, finds: [], read: () => ({}) }) } catch { threw++ }
  try { registerDialect({ id: 'tailwind-classes', readers: [], reads: [], read: () => null }) } catch { threw++ }
  try { registerDialect({ id: 'half' }) } catch { threw++ }
  expect(threw === 3, '[4] a duplicate id or a half-made entry is refused')
}

if (failures) { console.log(`✗ dialects — ${failures} failure(s).`); process.exit(1) }
console.log('✓ dialects — file readers find material, dialects make facts, and a toy pair registered from a test reaches the judge.')
