#!/usr/bin/env node
/**
 * Issue #518 (M2-1, ADR-0006 §1) — the reader contract. A reader is
 * `{ id, test(file), read(file, src, opts) → { facts, unread, classStrings } }` and never sees
 * the identity or the token model.
 *
 *   1. no reader module imports `model`, `identity` or `rules`, directly or through another
 *      core module;
 *   2. `read` touches reader settings only (`classHelpers`, `variantModules`, `fonts`);
 *   3. the JS/TS reader's facts on a small fixture, pinned;
 *   4. the CSS reader's facts on a small fixture, pinned;
 *   5. `unread` reaches `check --json`'s lint `stepResults` entry.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RESOLVERS } from '../core/resolvers.mjs'
import { buildCheckDocument } from '../core/check-document.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'

await loadDefaultTypescript()

const CORE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

// ── 1. reader modules never reach the model, the identity or the rules ──
{
  const READERS = ['resolvers.mjs', 'readers.mjs', 'dialects.mjs', 'class-names.mjs', 'custom-props.mjs'] // #586: the two registries
  const FORBIDDEN = new Set(['model.mjs', 'identity.mjs', 'rules.mjs'])
  // every relative module a core file imports: static `import … from`, `export … from`, a bare
  // `import '…'` and a dynamic `import('…')`
  const importsOf = (file) => {
    const src = fs.readFileSync(path.join(CORE, file), 'utf8')
    const out = new Set()
    for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"]+)\1/g)) out.add(path.relative(CORE, path.resolve(CORE, path.dirname(file), m[2])).split(path.sep).join('/'))
    return [...out]
  }
  for (const start of READERS) {
    const seen = new Map([[start, [start]]]) // module → the import chain that reached it
    const queue = [start]
    while (queue.length) {
      const f = queue.shift()
      for (const dep of importsOf(f)) {
        if (seen.has(dep)) continue
        seen.set(dep, [...seen.get(f), dep])
        if (fs.existsSync(path.join(CORE, dep))) queue.push(dep)
      }
    }
    const hits = [...seen].filter(([f]) => FORBIDDEN.has(f)).map(([, chain]) => chain.join(' → '))
    expect(!hits.length, `[1] core/${start} reaches none of model.mjs, identity.mjs, rules.mjs${hits.length ? ` (got: ${hits.join('; ')})` : ''}`)
  }
}

// ── fixtures ──
const TSX = [
  "import { Alpha_Sans } from 'next/font/google'",
  'export const A = ({ on }) => (',
  "  <div className={cn('md:p-[13px] text-sm bg-brand', on && 'hover:bg-red-500 text-[#fff]')} style={{ color: '#abc', padding: '4px 8px', fontFamily: 'Inter, sans-serif' }}>",
  "    <span className=\"rounded-[50%] -mt-2 font-['Alpha_Sans'] bg-[var(--x)] text-center\" />",
  '  </div>',
  ')',
].join('\n') + '\n'
const CSS = [
  ':root { --brand: #123456; }',
  '.a { color: #fff; padding: 13px 15px; border: 1px solid rgba(0,0,0,.5); }',
  '.b { background: linear-gradient(90deg, var(--brand), #000 50%); border-radius: 4px 50%; }',
  '.c { font-family: "Inter", sans-serif; transition: opacity var(--dur); color: oklch(from var(--brand) l c h); }',
  '.d { @apply md:text-sm bg-[#abcdef] p-4; }',
].join('\n') + '\n'

// ── 2. `read` is given reader settings only, and asks for nothing else ──
{
  const ALLOWED = new Set(['classHelpers', 'variantModules', 'fonts', 'themes', 'classPrefix', 'classAttributes']) // #5: `classAttributes` are more attribute names to read; #570: `themes` marks a TS/JS theme's definitions (learned engine); #2: `classPrefix` is the Tailwind 3 prefix a class is written with
  const asked = new Set()
  const opts = new Proxy({ fonts: true }, { get: (t, k) => { if (typeof k === 'string' && !ALLOWED.has(k)) asked.add(k); return t[k] } })
  for (const [r, f, src] of [[RESOLVERS.jsts, 'app/A.tsx', TSX], [RESOLVERS.postcss, 'ui/a.css', CSS]]) {
    asked.clear()
    const res = r.read(f, src, opts)
    void res.classStrings
    expect(!asked.size, `[2] the ${r.id} reader reads no setting but classHelpers, variantModules, fonts, themes, classPrefix and classAttributes${asked.size ? ` (asked for: ${[...asked].join(', ')})` : ''}`)
    expect(Array.isArray(res.facts) && Array.isArray(res.unread) && res.unread.length === 0 && Array.isArray(res.classStrings), `[2] the ${r.id} reader returns { facts, unread: [], classStrings }`)
  }
  expect(RESOLVERS.jsts.id === 'jsts' && RESOLVERS.postcss.id === 'postcss' && typeof RESOLVERS.jsts.test === 'function' && RESOLVERS.postcss.test('a.pcss'), '[2] each registry entry carries its id and test')
}

const lines = (res) => res.facts.map((f) => JSON.stringify(f)).join('\n')

// ── 3. the JS/TS reader's facts, pinned ──
{
  const got = RESOLVERS.jsts.read('app/A.tsx', TSX, { fonts: true })
  const want = [
    '{"file":"app/A.tsx","line":1,"kind":"fontFamily","prop":"font-family","value":{"items":[{"type":"family","name":"Alpha Sans"}],"known":true},"source":"inline"}',
    '{"file":"app/A.tsx","line":3,"kind":"spacing","prop":"p","value":13,"unit":"px","source":"class","variants":"md:"}',
    '{"file":"app/A.tsx","line":3,"kind":"ref","prop":"text","value":"sm","source":"class"}',
    '{"file":"app/A.tsx","line":3,"kind":"ref","prop":"bg","value":"brand","source":"class"}',
    '{"file":"app/A.tsx","line":3,"kind":"color","prop":"bg","value":"red-500","source":"class","variants":"hover:"}',
    '{"file":"app/A.tsx","line":3,"kind":"color","prop":"text","value":"#ffffff","source":"class"}',
    '{"file":"app/A.tsx","line":3,"kind":"color","prop":"color","value":"#aabbcc","source":"inline"}',
    '{"file":"app/A.tsx","line":3,"kind":"spacing","prop":"padding","value":4,"unit":"px","source":"inline"}',
    '{"file":"app/A.tsx","line":3,"kind":"spacing","prop":"padding","value":8,"unit":"px","source":"inline"}',
    '{"file":"app/A.tsx","line":3,"kind":"fontFamily","prop":"fontFamily","value":{"items":[{"type":"family","name":"Inter"},{"type":"generic","name":"sans-serif"}],"known":true},"source":"inline"}',
    '{"file":"app/A.tsx","line":4,"kind":"radius","prop":"rounded","value":50,"unit":"%","source":"class"}',
    '{"file":"app/A.tsx","line":4,"kind":"spacing","prop":"mt","value":-8,"unit":"px","source":"class"}',
    '{"file":"app/A.tsx","line":4,"kind":"fontFamily","prop":"font","value":{"items":[{"type":"family","name":"Alpha Sans"}],"known":true},"source":"class"}',
    '{"file":"app/A.tsx","line":4,"kind":"ref","prop":"bg","value":"x","source":"class"}',
    '{"file":"app/A.tsx","line":4,"kind":"ref","prop":"text","value":"center","source":"class"}',
  ].join('\n')
  expect(lines(got) === want, `[3] JS/TS facts as pinned${lines(got) === want ? '' : ` (got:\n${lines(got)})`}`)
  expect(JSON.stringify(got.classStrings) === '[{"line":3,"tokens":["md:p-[13px]","text-sm","bg-brand"],"merge":"cn"},{"line":3,"tokens":["hover:bg-red-500","text-[#fff]"],"merge":"cn"},{"line":4,"tokens":["rounded-[50%]","-mt-2","font-[\'Alpha_Sans\']","bg-[var(--x)]","text-center"],"merge":null}]', `[3] JS/TS classStrings as pinned (got ${JSON.stringify(got.classStrings)})`)
  const noFonts = RESOLVERS.jsts.read('app/A.tsx', TSX, {})
  expect(lines(noFonts) === want.split('\n').filter((l) => !l.includes('"fontFamily"')).join('\n'), '[3] without `fonts` the JS/TS reader reads the same facts less the font ones')
}

// ── 4. the CSS reader's facts, pinned ──
{
  const got = RESOLVERS.postcss.read('ui/a.css', CSS, { fonts: true })
  const want = [
    '{"file":"ui/a.css","line":2,"kind":"color","prop":"color","value":"#ffffff","source":"css"}',
    '{"file":"ui/a.css","line":2,"kind":"spacing","prop":"padding","value":13,"unit":"px","source":"css"}',
    '{"file":"ui/a.css","line":2,"kind":"spacing","prop":"padding","value":15,"unit":"px","source":"css"}',
    '{"file":"ui/a.css","line":2,"kind":"color","prop":"border","value":"rgba(0,0,0,.5)","source":"css"}',
    '{"file":"ui/a.css","line":3,"kind":"ref","prop":"background","value":"brand","source":"css"}',
    '{"file":"ui/a.css","line":3,"kind":"color","prop":"background","value":"#000000","source":"css"}',
    '{"file":"ui/a.css","line":3,"kind":"radius","prop":"border-radius","value":4,"unit":"px","source":"css"}',
    '{"file":"ui/a.css","line":4,"kind":"fontFamily","prop":"font-family","value":{"items":[{"type":"family","name":"Inter"},{"type":"generic","name":"sans-serif"}],"known":true},"source":"css"}',
    '{"file":"ui/a.css","line":4,"kind":"ref","prop":"transition","value":"dur","source":"css"}',
    '{"file":"ui/a.css","line":4,"kind":"ref","prop":"color","value":"brand","source":"css"}',
    '{"file":"ui/a.css","line":5,"kind":"ref","prop":"text","value":"sm","source":"class","variants":"md:"}',
    '{"file":"ui/a.css","line":5,"kind":"color","prop":"bg","value":"#abcdef","source":"class"}',
    '{"file":"ui/a.css","line":5,"kind":"spacing","prop":"p","value":16,"unit":"px","source":"class"}',
  ].join('\n')
  expect(lines(got) === want, `[4] CSS facts as pinned${lines(got) === want ? '' : ` (got:\n${lines(got)})`}`)
  expect(JSON.stringify(got.classStrings) === '[{"line":5,"tokens":["md:text-sm","bg-[#abcdef]","p-4"],"merge":null}]', `[4] CSS classStrings (the @apply) as pinned (got ${JSON.stringify(got.classStrings)})`)
}

// ── 5. `unread` reaches `check --json` ──
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-reader-contract-'))
  const w = (f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  w('ds-lint.config.json', JSON.stringify({ includePaths: ['ui'], tokenSources: ['styles/*.css'] }))
  w('styles/tokens.css', ':root { --brand: #123456; }\n')
  w('ui/a.css', '.a { color: var(--brand); }\n')
  // the lint step prints its report; only the document is asked about here
  const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn() } finally { console.log = log } }
  const lintUnread = async () => (await quiet(() => buildCheckDocument({ root, audit: true, only: ['lint'] }))).stepResults.find((s) => s.id === 'lint')?.unread
  const today = await lintUnread()
  expect(Array.isArray(today) && today.length === 0, `[5] lint's stepResults entry carries unread: [] (got ${JSON.stringify(today)})`)
  // a reader that reports something it could not read: its entry reaches the document as is
  const read = RESOLVERS.postcss.read
  const entry = { file: 'ui/a.css', line: 1, construct: 'probe', reason: 'reader-contract test' }
  RESOLVERS.postcss.read = (f, src, opts) => { const res = read(f, src, opts); return { facts: res.facts, unread: f === 'ui/a.css' ? [entry] : [], classStrings: res.classStrings, unreadClassExpressions: res.unreadClassExpressions } }
  let carried
  try { carried = await lintUnread() } finally { RESOLVERS.postcss.read = read }
  expect(JSON.stringify(carried) === JSON.stringify([entry]), `[5] a reader's unread entry reaches lint's stepResults unread (got ${JSON.stringify(carried)})`)
  fs.rmSync(root, { recursive: true, force: true })
}

if (failures) { console.log(`✗ reader contract — ${failures} failure(s).`); process.exit(1) }
console.log('✓ reader contract — readers return facts, never see the model, and unread reaches check --json.')
