#!/usr/bin/env node
/**
 * Issue #519 (M2-2, ADR-0006 §1/§3) — facts → bind (core/bind.mjs) → judge (core/judge.mjs) →
 * findings.
 *
 *   1. bind and judge reach no reader (core/readers.mjs, or the registry core/resolvers.mjs),
 *      and bind reaches no model, identity or rules: the system is a parameter. Directly or
 *      through another core module;
 *   2. no reader module reaches bind or judge;
 *   3. judge is the one caller of the rules: no core module but core/judge.mjs imports
 *      `checkDecl` (core/index.mjs re-exports it as public API), and the #518 adapter is gone;
 *   4. bind on a small fixture, pinned: each class the system decides bound to its entry, in the
 *      old `classifyClass` order, or to nothing; the rules are handed bound facts, never a fact
 *      (no `DETAIL` on what bind returns);
 *   5. bind asks the system only for the entries a class can name (a value's lookups are asked
 *      when a rule reads them, #536);
 *   6. #536 — bind owns the literal and ref lookups: every bound fact carries a `Bound` (`BOUND`)
 *      with the reader's variants and the lookups, answered from the system; the rules make no
 *      lookup and split no variants themselves; judge binds what is not bound in its system (a
 *      caller's own item, a spread copy, another system), keeping the variants.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RESOLVERS } from '../core/resolvers.mjs'
import { bind } from '../core/bind.mjs'
import { DETAIL, THEME_STEM, BOUND } from '../core/fact.mjs'
import { Bound } from '../core/bind.mjs'
import { judge } from '../core/judge.mjs'
import { stripComments } from './generality-guard.test.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'

await loadDefaultTypescript()

const CORE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

// every relative module a core file imports: static `import … from`, `export … from`, a bare
// `import '…'` and a dynamic `import('…')` (as test/reader-contract.test.mjs reads them)
const importsOf = (file) => {
  const src = fs.readFileSync(path.join(CORE, file), 'utf8')
  const out = new Set()
  for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"]+)\1/g)) out.add(path.relative(CORE, path.resolve(CORE, path.dirname(file), m[2])).split(path.sep).join('/'))
  return [...out]
}
/** The modules `start` reaches that are in `forbidden`, each with the import chain that reached it. */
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
  return [...seen].filter(([f]) => forbidden.has(f)).map(([, chain]) => chain.join(' → '))
}

// ── 1. bind and judge reach no reader; bind reaches no model, identity or rules ──
{
  const READERS = new Set(['readers.mjs', 'resolvers.mjs'])
  for (const start of ['bind.mjs', 'judge.mjs']) {
    const hits = reaches(start, READERS)
    expect(!hits.length, `[1] core/${start} reaches neither readers.mjs nor resolvers.mjs${hits.length ? ` (got: ${hits.join('; ')})` : ''}`)
  }
  const hits = reaches('bind.mjs', new Set(['model.mjs', 'identity.mjs', 'rules.mjs', 'judge.mjs']))
  expect(!hits.length, `[1] core/bind.mjs reaches none of model.mjs, identity.mjs, rules.mjs, judge.mjs${hits.length ? ` (got: ${hits.join('; ')})` : ''}`)
}

// ── 2. no reader module reaches bind or judge ──
{
  for (const start of ['readers.mjs', 'reader-jsts.mjs', 'reader-stylesheet.mjs', 'dialects.mjs', 'dialect-tailwind.mjs', 'dialect-style-object.mjs', 'dialect-next-font.mjs', 'dialect-css.mjs', 'css-values.mjs', 'class-names.mjs', 'custom-props.mjs', 'fact.mjs']) {
    const hits = reaches(start, new Set(['bind.mjs', 'judge.mjs']))
    expect(!hits.length, `[2] core/${start} reaches neither bind.mjs nor judge.mjs${hits.length ? ` (got: ${hits.join('; ')})` : ''}`)
  }
}

// ── 3. judge is the one caller of the rules; the adapter is gone ──
{
  const callers = []
  for (const f of fs.readdirSync(CORE).filter((n) => n.endsWith('.mjs')).sort()) {
    if (f === 'judge.mjs' || f === 'rules.mjs' || f === 'index.mjs') continue
    const src = fs.readFileSync(path.join(CORE, f), 'utf8')
    for (const m of src.matchAll(/\bimport\s*\{([^}]*)\}\s*from\s*(['"])\.\/rules\.mjs\2/g)) if (/\bcheckDecl\b/.test(m[1])) callers.push(f)
    if (/\bcheckDecl\s*\(/.test(src)) callers.push(f)
  }
  expect(!callers.length, `[3] no core module but judge.mjs calls checkDecl${callers.length ? ` (got: ${[...new Set(callers)].join(', ')})` : ''}`)
  const adapter = fs.readdirSync(CORE).filter((n) => n.endsWith('.mjs')).filter((f) => f === 'reader-adapter.mjs' || importsOf(f).includes('reader-adapter.mjs'))
  expect(!adapter.length, `[3] core/reader-adapter.mjs is gone and nothing imports it${adapter.length ? ` (got: ${adapter.join(', ')})` : ''}`)
}

// ── 4. bind, pinned ──
{
  const TSX = [
    'export const A = () => (',
    '  <div className="text-sm bg-brand text-lg bg-accent text-center bg-transparent text-[13px] bg-red-500 p-[13px] text-lead text-white text-base" />',
    ')',
  ].join('\n') + '\n'
  const system = {
    fontTokens: new Map([['lead', 18], ['lg', 20], ['white', 15]]),
    colorTokens: new Set(['brand', 'transparent', 'base']),
    themeColorByStem: new Map([['accent', 'accent'], ['transparent', 'tw-transparent']]),
  }
  const facts = RESOLVERS.jsts.read('A.tsx', TSX, {}).facts
  const bound = bind(facts, system)
  const at = '"file":"A.tsx","line":2,"origin":"class"'
  const want = [
    // no type token `sm`: Tailwind's built-in size
    `{${at},"raw":"text-sm","isToken":false,"isLiteral":false,"kind":"fontSize","px":14,"isBuiltin":true,"builtinName":"sm"}`,
    `{${at},"raw":"bg-brand","isToken":true,"isLiteral":false,"kind":"color","token":"brand"}`,
    // a type token named `lg` comes before the built-in size
    `{${at},"raw":"text-lg","isToken":true,"isLiteral":false,"kind":"fontSize","px":20,"token":"lg"}`,
    // a Tailwind 4 theme colour by its stem
    `{${at},"raw":"bg-accent","isToken":true,"isLiteral":false,"kind":"color","token":"accent"}`,
    // `text-center`: the system gives it no meaning, so it is bound to nothing and left out.
    // A colour keyword is never read through a theme variable: the colour token
    `{${at},"raw":"bg-transparent","isToken":true,"isLiteral":false,"kind":"color","token":"transparent"}`,
    `{${at},"raw":"text-[13px]","isToken":false,"isLiteral":true,"kind":"fontSize","px":13}`,
    `{${at},"raw":"bg-red-500","isToken":false,"isLiteral":true,"kind":"color","family":"red"}`,
    `{${at},"raw":"p-[13px]","isToken":false,"isLiteral":true,"kind":"spacing","px":13}`,
    `{${at},"raw":"text-lead","isToken":true,"isLiteral":false,"kind":"fontSize","px":18,"token":"lead"}`,
    // a type token named `white` comes before what the class says without the system (a family)
    `{${at},"raw":"text-white","isToken":true,"isLiteral":false,"kind":"fontSize","px":15,"token":"white"}`,
    // a colour named `base` comes before the built-in size
    `{${at},"raw":"text-base","isToken":true,"isLiteral":false,"kind":"color","token":"base"}`,
  ].join('\n')
  const got = bound.map((b) => JSON.stringify(b)).join('\n')
  expect(got === want, `[4] the bound facts as pinned${got === want ? '' : ` (got:\n${got})`}`)
  expect(bound.length === facts.length - 1, `[4] one fact (text-center) is bound to nothing (facts ${facts.length}, bound ${bound.length})`)
  expect(bound.filter((b) => b[THEME_STEM] != null).map((b) => b[THEME_STEM]).join() === 'accent', '[4] only bg-accent carries its theme stem')
  expect(bound.every((b) => !(DETAIL in b)), '[4] what bind hands on carries no reader detail (`DETAIL`)')
}

// ── 5. bind asks the system for the entries a class can name, and nothing else ──
{
  const asked = new Set()
  // #537 — and `declaredValues`: a size the system declares by the class's name (the learned engine's model)
  const ALLOWED = new Set(['fontTokens', 'colorTokens', 'themeColorByStem', 'declaredValues'])
  const system = new Proxy({ fontTokens: new Map(), colorTokens: new Set(), themeColorByStem: new Map() }, { get: (t, k) => { if (typeof k === 'string' && !ALLOWED.has(k)) asked.add(k); return t[k] } })
  const CSS = '.a { color: #fff; padding: 13px; background: var(--b); font-family: Inter, sans-serif; }\n.b { @apply text-sm bg-brand p-4; }\n'
  bind(RESOLVERS.postcss.read('a.css', CSS, { fonts: true }).facts, system)
  bind(RESOLVERS.jsts.read('A.tsx', 'export const A = () => <i className="text-sm bg-x p-[3px]" style={{ color: "#abc" }} />\n', { fonts: true }).facts, system)
  expect(!asked.size, `[5] bind reads fontTokens, colorTokens, themeColorByStem and declaredValues only${asked.size ? ` (asked for: ${[...asked].join(', ')})` : ''}`)
}

// ── 6. bind owns the literal and ref lookups; the variants come from the reader (#536) ──
{
  const TSX = 'export const A = () => <i className="md:hover:-m-[0px] data-[x]:p-[8px] bg-[#112233] text-[16px] rounded-[50%] bg-[var(--p)]" />\n'
  const system = {
    fontTokens: new Map(), colorTokens: new Set(), themeColorByStem: new Map(),
    spacingScale: new Set([8]), spacingNamesByPx: new Map([[8, ['gap']]]),
    fontPx: new Set([16]), fontNamesByPx: new Map([[16, ['body']]]),
    radiusIdioms: new Set(['50%']),
    paletteValues: new Set(['#112233']), paletteNamesByValue: new Map([['#112233', ['ink']]]), paletteNameByValue: new Map([['#112233', 'ink']]),
    primitives: new Set(['p']),
  }
  const bound = bind(RESOLVERS.jsts.read('A.tsx', TSX, {}).facts, system)
  const by = (raw) => bound.find((b) => b.raw === raw)
  expect(bound.length === 6 && bound.every((b) => b[BOUND] instanceof Bound && b[BOUND].isFor(b, system)), `[6] every bound fact carries its Bound in this system (${bound.length})`)
  expect(by('md:hover:-m-[0px]')[BOUND].variants === 'md:hover:' && by('data-[x]:p-[8px]')[BOUND].variants === 'data-[x]:' && by('bg-[#112233]')[BOUND].variants === '', '[6] the variants are the reader\'s')
  const sp = by('data-[x]:p-[8px]')[BOUND], col = by('bg-[#112233]')[BOUND], ty = by('text-[16px]')[BOUND]
  expect(sp.spacingHeld && JSON.stringify(sp.spacingNames) === '["gap"]', '[6] a spacing literal: the step and its names')
  expect(col.paletteValue === '#112233' && JSON.stringify(col.paletteHolders) === '["ink"]' && col.paletteName === 'ink', '[6] a colour literal: its palette value and holders')
  expect(ty.typeScaleHas && ty.typeHeld && JSON.stringify(ty.typeNames) === '["body"]', '[6] a type literal: the step and its names')
  expect(by('rounded-[50%]')[BOUND].radiusIdiom === true && by('bg-[var(--p)]')[BOUND].primitive === true, '[6] a radius idiom; a ref to a primitive')
  // the rules read the bound result: no lookup and no variant split of their own
  const rules = stripComments(fs.readFileSync(path.join(CORE, 'rules.mjs'), 'utf8'))
  const own = ['splitVariants', 'tokenHolders(', 'colourHolders(', 'paletteValueOf(', 'primaryFamily(', 'fontKey(', ...['spacingScale', 'declaredScale', 'spacingObserved', 'fontPx', 'fontSizeObserved', 'radiusIdioms', 'radiusScale', 'primitives', 'paletteNameByValue', 'fontProps'].map((k) => `model.${k}`)]
  expect(own.every((t) => !rules.includes(t)), `[6] core/rules.mjs makes no lookup and splits no variants (found: ${own.filter((t) => rules.includes(t)).join(', ') || 'none'})`)
  // judge binds what is not bound in its system, keeping the variants
  const cfg = { typographyAllow: [], allowedFamilies: new Set(), offGridSpacingExceptions: new Set([0, 1, 2]) }
  const zero = by('md:hover:-m-[0px]')
  const want = 'md:hover:-m-[0px] → use the plain zero utility (md:hover:m-0) instead of the arbitrary class'
  const other = { ...system, spacingScale: new Set() }
  for (const [label, item, sys] of [['bound', zero, system], ['a spread copy', { ...zero }, system], ['another system', zero, other]]) {
    const got = judge(item, sys, cfg).map((f) => f.value)
    expect(got.length === 1 && got[0] === want, `[6] judge of ${label}: the zero utility keeps the variants (got ${JSON.stringify(got)})`)
  }
  expect(judge(by('data-[x]:p-[8px]'), other, { ...cfg, engine: 'old' }).some((f) => f.rule === 'arbitrary-values'), '[6] judged in another system, a value is looked up in that system (the old engine, pinned: #694)')
  const own2 = { kind: 'spacing', px: 8, isLiteral: true, origin: 'class', raw: 'p-[8px]', file: 'a.tsx', line: 1 }
  expect(judge(own2, system, cfg).some((f) => f.rule === 'prefer-token-class' && /"gap"/.test(f.value)) && !(BOUND in own2), '[6] judge binds an unbound item (a copy: the caller\'s object is not changed)')
}

if (failures) { console.log(`✗ bind/judge — ${failures} failure(s).`); process.exit(1) }
console.log('✓ bind/judge — readers and the rules meet only through bind and judge, and bind binds as pinned.')
