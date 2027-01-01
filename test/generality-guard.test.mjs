#!/usr/bin/env node
/**
 * Issue #522 (M2-5, ADR-0006 §1) — the generality guard: the core knows no framework.
 *
 * `core/bind*`, `core/judge*`, `core/learn*` (#538: core/learn.mjs; #539: core/learn-tiers.mjs) and `core/rules.mjs` mention no
 * framework name (tailwind, react, vue, svelte, astro, chakra, mui, styled) and no Tailwind
 * utility syntax (`text-`, `bg-`, `-[`, `@theme`). What a framework calls things lives in a
 * file reader (core/readers.mjs), a style dialect (core/dialects.mjs) or a system source
 * (core/system-sources.mjs).
 *
 * The scan reads CODE, not comments: comments are stripped first. A string literal is code, so
 * `'text-'` in a rule is reported. A failure names the file, the line and the matched term.
 * An exception goes in ALLOW below, with a one-line reason; an allowlist entry matches one
 * file, one term and one line's text, so a new use of the same term still fails.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const CORE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core')

const TERMS = [
  ...['tailwind', 'react', 'vue', 'svelte', 'astro', 'chakra', 'mui', 'styled'].map((w) => ({ term: w, re: new RegExp(`\\b${w}`, 'gi') })),
  { term: 'text-', re: /\btext-/g },
  { term: 'bg-', re: /\bbg-/g },
  { term: '-[', re: /-\[/g },
  { term: '@theme', re: /@theme\b/g },
]

/** [file, term, text the line contains, reason] — one line each. */
export const ALLOW = [
  // #540 — empty: the builtin-type-size message (the one entry, `(Tailwind default …)` in
  // core/rules.mjs) moved with the old engine's rule to core/builtin-type-size.mjs
]

/** `src` with every comment blanked (newlines kept, so lines still count). Strings, templates
 *  and regex literals are code and stay. */
export function stripComments(src) {
  let out = ''
  let i = 0
  const n = src.length
  let prev = '' // last significant char, to tell a regex literal from a division
  const tplStack = [] // brace depth at each open `${`
  let depth = 0
  const blank = (s) => s.replace(/[^\n]/g, ' ')
  while (i < n) {
    const c = src[i], d = src[i + 1]
    if (c === '/' && d === '/') { const e = src.indexOf('\n', i); const j = e < 0 ? n : e; out += blank(src.slice(i, j)); i = j; continue }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); const j = e < 0 ? n : e + 2; out += blank(src.slice(i, j)); i = j; continue }
    if (c === '\'' || c === '"') {
      let j = i + 1
      while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1
      out += src.slice(i, j + 1); i = j + 1; prev = c; continue
    }
    if (c === '`' || (c === '}' && tplStack.length && tplStack[tplStack.length - 1] === depth)) {
      if (c === '}') { tplStack.pop(); depth-- }
      let j = i + 1
      while (j < n && src[j] !== '`' && !(src[j] === '$' && src[j + 1] === '{')) j += src[j] === '\\' ? 2 : 1
      if (src[j] === '$') { out += src.slice(i, j + 2); i = j + 2; tplStack.push(++depth); prev = '{'; continue }
      out += src.slice(i, j + 1); i = j + 1; prev = '`'; continue
    }
    if (c === '/' && (prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || prev === 'R')) {
      let j = i + 1, inClass = false
      while (j < n && src[j] !== '\n' && (inClass || src[j] !== '/')) { if (src[j] === '\\') j++; else if (src[j] === '[') inClass = true; else if (src[j] === ']') inClass = false; j++ }
      out += src.slice(i, j + 1); i = j + 1; prev = '/'; continue
    }
    if (c === '{') depth++
    if (c === '}') depth--
    out += c
    if (!/\s/.test(c)) prev = /[A-Za-z0-9_$]/.test(c) && /\b(return|typeof|case|in|of|else)$/.test(out) ? 'R' : c
    i++
  }
  return out
}

/** Every hit in one file's code: `{ file, line, term, text }`. */
export function scan(file, src) {
  const hits = []
  const orig = src.split('\n')
  stripComments(src).split('\n').forEach((code, k) => {
    for (const { term, re } of TERMS) { re.lastIndex = 0; if (re.test(code)) hits.push({ file, line: k + 1, term, text: orig[k].trim() }) }
  })
  return hits
}

/** [from, to, reason] — a relative import of a guarded file that is not another guarded file. One hop only:
 *  the targets are not followed (the model reaches the system sources, which are allowed to know a framework). */
export const IMPORT_ALLOW = [
  ['core/judge.mjs', 'core/engine.mjs', 'the engine switch (#544): which engine judges; imports no dna module, framework-free'],
  ['core/judge.mjs', 'core/fact.mjs', 'BOUND (#540): the verdict reads what bind resolved; framework-free'],
  ['core/judge.mjs', 'core/system-declared.mjs', 'the learned system (#540): the tiers the verdict reads, made from the model\'s declared values; it hands on plain data (core/learn-tiers.mjs)'],
  ['core/judge.mjs', 'core/theme-scope.mjs', 'a file\'s own theme (#588): paths only, imports no dna module, framework-free'],
  ['core/judge.mjs', 'core/block-policy.mjs', 'the block policy (#658): whether a near miss blocks, read off the reader fact\'s source (a class literal, a stylesheet declaration) and the config; no framework name in its code, imports only the stylesheet file pattern'],
  ['core/judge.mjs', 'core/closed-axes.mjs', 'the closed axes (#721): which axes the config closes and at what level, read off the config; framework-free code (a framework default is a declared value\'s `source`, the one id it imports from the defaults source), no rule names a framework'],
  ['core/judge.mjs', 'core/builtin-type-size.mjs', 'the OLD engine\'s builtin-type-size rule (#164), which names a framework default: run on the old engine only, removed from the learned one (ADR-0006 §3), deleted with the old engine'],
  ['core/bind.mjs', 'core/fact.mjs', 'the fact shape (DETAIL, THEME_STEM, BOUND) is the seam bind reads; it is framework-free'],
  ['core/bind.mjs', 'core/token-lookup.mjs', 'the literal lookups (#536): which palette value or token step a value is; generic'],
  ['core/bind.mjs', 'core/fonts.mjs', 'font-stack parsing (primaryFamily, fontKey), the font ref lookup (#536); generic'],
  ['core/learn.mjs', 'core/fact.mjs', 'DETAIL (#538): learn skips a fact that defines a variable; framework-free'],
  ['core/learn-tiers.mjs', 'core/near-match.mjs', 'colour Lab and CIEDE2000 (#539): the near-miss distance of a used colour to a declared one; generic'],
  ['core/learn-tiers.mjs', 'core/token-lookup.mjs', 'colorKey (#539): one key per colour, however it is spelled; generic'],
  ['core/learn-tiers.mjs', 'core/style-syntax.mjs', 'toPx (#539): a length read as px; generic'],
  ['core/learn-tiers.mjs', 'core/fonts.mjs', 'fontKey, GENERIC_FAMILIES (#539): a used font list\'s primary family; generic'],
  ['core/learn-tiers.mjs', 'core/custom-props.mjs', 'wholeVarRefName (#539): a font list led by a `var(--x)`, read by the one custom-property name rule; generic'],
  ['core/rules.mjs', 'core/fact.mjs', 'BOUND (#536): the rules read what bind resolved; framework-free'],
  ['core/rules.mjs', 'core/identity.mjs', 'escapeInvisible for printing identity names; generic'],
  ['core/rules.mjs', 'core/near-match.mjs', 'near-miss hints (colourHint, lengthHint); generic'],
]

/** Every relative module `src` imports (static, `export … from`, bare, dynamic), as core/<file>; comments ignored. */
export const importsOf = (file, src) => {
  const out = new Set()
  for (const m of stripComments(src).matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"]+)\1/g)) out.add('core/' + path.relative(CORE, path.resolve(CORE, path.dirname(file.replace(/^core\//, '')), m[2])).split(path.sep).join('/'))
  return [...out]
}

export const guardedFiles = () => fs.readdirSync(CORE).filter((f) => /^(bind|judge|learn).*\.mjs$/.test(f) || f === 'rules.mjs').sort()
export const allowed = (h) => ALLOW.some(([f, term, text]) => f === h.file && term === h.term && h.text.includes(text))
export const violations = (files = guardedFiles(), read = (f) => fs.readFileSync(path.join(CORE, f), 'utf8')) =>
  files.flatMap((f) => scan(`core/${f}`, read(f))).filter((h) => !allowed(h))

const isGuarded = (f) => /^core\/((bind|judge|learn).*|rules)\.mjs$/.test(f)
/** One hop: each guarded file's imports must be guarded files or in IMPORT_ALLOW. */
export const importViolations = (files = guardedFiles(), read = (f) => fs.readFileSync(path.join(CORE, f), 'utf8')) =>
  files.flatMap((f) => importsOf(`core/${f}`, read(f)).filter((to) => !isGuarded(to) && !IMPORT_ALLOW.some(([a, b]) => a === `core/${f}` && b === to)).map((to) => ({ file: `core/${f}`, to })))

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let failures = 0
  const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

  // the scanner reads code, not comments
  expect(scan('x', '// tailwind\n/* react\n vue */ const a = 1').length === 0, 'a comment naming a framework is not a hit')
  expect(scan('x', 'const a = "text-"').map((h) => h.term).join() === 'text-', 'a string literal `text-` is a hit')
  expect(scan('x', 'a /* x */ + `${b} bg-[1px]` // z\nc').map((h) => `${h.line}:${h.term}`).join() === '1:bg-,1:-[', 'a template literal is code; the line is reported')
  expect(scan('x', 'const r = /a\\/\\/ svelte/\n// astro').map((h) => h.term).join() === 'svelte', 'a regex literal is code and its `//` is not a comment')
  expect(scan('x', 'const u = a / b // react\nconst v = "//vue"').map((h) => h.term).join() === 'vue', 'a division and a `//` inside a string')
  expect(scan('x', 'const s = "x" // mui').length === 0 && scan('x', 'tailwindcss, Reactive, styled').length === 3, 'framework names match at a word start')

  // the guarded files exist and are exactly the ones named
  const files = guardedFiles()
  expect(['bind.mjs', 'judge.mjs', 'learn.mjs', 'rules.mjs'].every((f) => files.includes(f)), `[1] guarded: ${files.join(', ')}`)

  // the guard
  const v = violations()
  for (const h of v) console.log(`    ${h.file}:${h.line}  \`${h.term}\`  ${h.text}`)
  expect(v.length === 0, `[2] no framework name or utility syntax in the guarded core files (${v.length} hit(s))`)

  // the allowlist holds no dead entry and every entry has a reason
  const all = files.flatMap((f) => scan(`core/${f}`, fs.readFileSync(path.join(CORE, f), 'utf8')))
  for (const e of ALLOW) expect(e.length === 4 && e[3] && all.some((h) => h.file === e[0] && h.term === e[1] && h.text.includes(e[2])), `[3] allowlist entry still matches, with a reason: ${e[0]} \`${e[1]}\``)

  // one hop of imports
  const iv = importViolations()
  for (const h of iv) console.log(`    ${h.file}  imports ${h.to}`)
  expect(iv.length === 0, `[5] every import of a guarded file is a guarded file or allowlisted (${iv.length} unlisted)`)
  const allImports = files.flatMap((f) => importsOf(`core/${f}`, fs.readFileSync(path.join(CORE, f), 'utf8')).map((to) => [`core/${f}`, to]))
  // #540 — the rules read the bound fact, never the model; the one text exception left with builtin-type-size
  expect(!importsOf('core/rules.mjs', fs.readFileSync(path.join(CORE, 'rules.mjs'), 'utf8')).includes('core/model.mjs') && ALLOW.length === 0, '[7] core/rules.mjs imports no model, and no text exception is left (#540)')
  for (const [a, b, why] of IMPORT_ALLOW) expect(why && allImports.some(([x, y]) => x === a && y === b), `[5] import allowlist entry still matches, with a reason: ${a} -> ${b}`)
  const read = (f) => fs.readFileSync(path.join(CORE, f), 'utf8')
  const pi = importViolations(['judge.mjs'], (f) => read(f) + "\nimport { x } from './readers.mjs'\n")
  expect(pi.length === 1 && pi[0].to === 'core/readers.mjs', "[6] a planted import of './readers.mjs' in core/judge.mjs fails")
  expect(importViolations(['judge.mjs'], (f) => read(f) + "\n// import { x } from './readers.mjs'\n").length === 0, '[6] an import in a comment is not one')

  // a planted term fails, with the file, the line and the term
  const planted = violations(['judge.mjs'], () => fs.readFileSync(path.join(CORE, 'judge.mjs'), 'utf8') + "\nconst x = 'tailwind'\n")
  expect(planted.length === 1 && planted[0].file === 'core/judge.mjs' && planted[0].term === 'tailwind' && planted[0].line > 1, '[4] a planted \'tailwind\' in core/judge.mjs fails, naming file, line and term')

  if (failures) { console.log(`✗ generality guard — ${failures} failure(s).`); process.exit(1) }
  console.log('✓ generality guard — the core files bind, judge, learn and rules name no framework and no utility syntax.')
}
