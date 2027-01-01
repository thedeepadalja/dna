#!/usr/bin/env node
/**
 * Issue #234 — every `dna start` stylesheet scan keyed on `\.css$` read plain CSS only,
 * while `dna check` lints `.scss`/`.less`/`.pcss` through the same postcss resolver
 * (design-law test 4: two extractors disagreeing about what counts as a source). A
 * colour used only in an `.scss` file was missing from the identity and then flagged by
 * `dna check --audit` straight away, and a project with only `.scss` files got no
 * identity at all. Every stylesheet scan now reads exactly the files the checker lints
 * as stylesheets (`lintsAsStylesheet`), parsed by the checker's own parser choice
 * (`parseStylesheet`), and a file that parser rejects lands in the same named
 * `parse-error` bucket on both sides (test 5).
 *
 *   1. mixed `.css`/`.scss`/`.less`/`.pcss` project — every usage axis is read in every
 *      type, and right after `dna start` every finding `dna check --audit` reports was
 *      either observed or skipped by `dna start` (the agreement test);
 *   2. an `.scss`-only project with no config gets an identity; a custom property
 *      declared in `.scss` is a declared token, an SCSS `$var` is not;
 *   3. an `.scss` file the parser rejects is a named `parse-error` skip in `dna start`,
 *      the same file `dna check` buckets, and none of its values reach the identity.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { computeIdentity, runStart, runLint, classifyClass, normColor } from '../core/index.mjs'
import { classifyCssDecl } from '../core/resolvers.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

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
console.log('\nstart-preprocessor-css (issue #234) — dna start reads every stylesheet type dna check lints')

function project(name, files, config) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-start-preproc-${name}-`))
  if (config) fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify(config))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
    fs.writeFileSync(path.join(tmp, f), c)
  }
  return tmp
}
const paletteOf = (r) => new Map((r.structured?.palette || []).map((p) => [p.name, p]))
const observedValues = (r) => new Set((r.structured?.palette || []).filter((p) => !p.declared).map((p) => String(p.value)))
const skipsOf = (r, reason) => (r.skipped?.files || []).filter((s) => s.reason === reason)

// ── 1. mixed project: every axis in every type + start/check agreement ──
{
  const files = {
    'styles/tokens.css': ':root { --brand: #0a0b0c; }\n',
    // custom property in an .scss token source is a declared token; `$gold` is not
    'styles/theme.scss': ':root { --accent: #2e7d32; }\n$gold: #b68d42;\n',
    'styles/extra.pcss': ':root { --teal: #008080; }\n',
    'components/plain.css': '.d { color: #654321; }\n',
    'components/card.scss': [
      '.card {',
      '  color: #123456;',
      '  border: 1px solid rgba(1, 2, 3, 0.5);',
      '  .title { padding: 20px; border-radius: 6px; font-size: 14px; }',
      '  &:hover { background: #2e7d32; }',
      '}',
    ].join('\n') + '\n',
    'components/list.less': '.c { color: #abcdef; margin: 12px; border-radius: 10px; font-size: 18px; &:hover { background: #fedcba; } }\n',
    'components/post.pcss': '.e { color: #0f0f0f; gap: 28px; }\n',
    // a stray closing brace: the checker's parser rejects this file (#237: a `//` comment
    // inside a block, which this fixture used before, now parses with postcss-scss)
    'components/broken.scss': '.f {\n  color: #999999;\n}\n}\n',
  }
  const tmp = project('mixed', files, { includePaths: ['components', 'styles'], tokenSources: ['styles/**/*.css', 'styles/**/*.scss', 'styles/**/*.pcss'] })
  const { ret: started } = await capture(() => runStart({ yes: true, root: tmp }))
  const r = await computeIdentity({ root: tmp, force: true })
  const pal = paletteOf(r)
  const observed = observedValues(r)
  for (const [v, where] of [['#123456', '.scss'], ['#abcdef', '.less'], ['#fedcba', '.less (nested)'], ['#0f0f0f', '.pcss'], ['#654321', '.css']])
    expect(observed.has(v), `[colour] ${v} used in ${where} is observed (got ${JSON.stringify([...observed])})`)
  expect(skipsOf(r, 'unnamable-observed-color').some((s) => s.file === 'rgba(1, 2, 3, 0.5)'), '[colour] a non-hex literal in .scss is an unnamable-observed-color skip, as in .css')
  expect(pal.get('accent')?.declared === true && pal.get('accent')?.value === '#2e7d32', `[tokens] a custom property declared in an .scss token source is a declared palette entry with its real value (got ${JSON.stringify(pal.get('accent'))})`)
  expect(pal.get('teal')?.declared === true && pal.get('teal')?.value === '#008080', `[tokens] a custom property declared in a .pcss token source is a declared palette entry (got ${JSON.stringify(pal.get('teal'))})`)
  expect(!observed.has('#2e7d32'), '[tokens] its value used in .scss is covered by the declaration, not re-listed as observed')
  expect(!pal.get('gold')?.declared && ![...pal.values()].some((p) => p.declared && p.value === '#b68d42'), '[tokens] an SCSS $var is not a declared palette token')
  const id = r.identityContent
  expect(/spacing-20:/.test(id) && /spacing-12:/.test(id) && /spacing-28:/.test(id), '[spacing] padding/margin/gap in .scss/.less/.pcss reach spacingObserved')
  expect(/radius-6:/.test(id) && /radius-10:/.test(id), '[radius] border-radius in .scss/.less reaches the radius scale')
  expect(/step-14:/.test(id) && /step-18:/.test(id), '[type] font-size in .scss/.less reaches the type scale')
  expect(!id.includes('#999999'), '[parse-error] nothing from the unparseable file reaches the identity')

  // the agreement test
  const { ret: checked } = await capture(() => runLint({ root: tmp, audit: true }))
  const startParseErrors = new Set(skipsOf(started, 'parse-error').map((s) => s.file))
  const checkParseErrors = new Set((checked.skipped?.files || []).filter((s) => s.reason === 'parse-error').map((s) => s.file))
  expect(startParseErrors.has('components/broken.scss'), `[agreement] dna start skips the unparseable file as parse-error (got ${JSON.stringify([...startParseErrors])})`)
  expect([...checkParseErrors].every((f) => startParseErrors.has(f)), `[agreement] every file dna check could not parse was also a parse-error skip in dna start (check: ${JSON.stringify([...checkParseErrors])})`)
  const reported = new Set((started.skipped?.files || []).map((s) => normColor(s.file)))
  const identity = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  const model = { colorTokens: new Set(), fontTokens: new Map() }
  const valuesOf = (raw) => {
    const stop = raw.match(/ \(gradient stop (.+)\)$/)
    if (stop) return [normColor(stop[1])]
    const decl = raw.match(/^([\w-]+): (.*)$/s)
    if (decl) return classifyCssDecl(decl[1], decl[2], model, {}).filter((it) => it.kind === 'color' && it.hex).map((it) => it.hex)
    const it = classifyClass(raw, model, {})
    return it?.kind === 'color' && it.hex ? [it.hex] : []
  }
  const findings = [...checked.errors, ...checked.warnings].filter((f) => f.rule !== 'ghost-tokens')
  expect(findings.length > 0, `[agreement] the fixture really does contain a literal dna check flags (got ${findings.length})`)
  for (const f of findings) {
    const vals = valuesOf(String(f.value))
    const unreported = vals.filter((v) => !reported.has(v) && !identity.includes(`"${v}"`))
    expect(!startParseErrors.has(f.file) && vals.length > 0 && unreported.length === 0,
      `[agreement] ${f.file}:${f.line} ${f.rule} ${f.value} — observed or skipped by dna start (unreported: ${JSON.stringify(unreported)})`)
  }
  expect(!findings.some((f) => /\.(scss|less|pcss)$/.test(f.file) && f.rule !== 'color-family-allowlist'),
    `[agreement] no spacing/radius/type finding in a preprocessor file after start (got ${JSON.stringify(findings.filter((f) => f.rule !== 'color-family-allowlist').map((f) => `${f.file}:${f.rule}:${f.value}`))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 2. .scss-only project, no config ──
{
  const tmp = project('scss-only', {
    'web/tokens.scss': ':root { --ink: #1b1c1d; }\n$muted: #777777;\n',
    // a top-level `//` comment (a comment node since #237) — its text must never be read
    // as a font-size declaration
    'web/app.scss': '// font-size: 99px\n.app { color: #123456; padding: 8px; font-size: 16px; .nav { color: $muted; } }\n',
  })
  const r = await computeIdentity({ root: tmp })
  expect(r.status !== 'no-op' && typeof r.identityContent === 'string', `[scss-only] an .scss-only project produces an identity (got status ${JSON.stringify(r.status)}: ${r.message ?? ''})`)
  if (r.identityContent) {
    const pal = paletteOf(r)
    expect(observedValues(r).has('#123456'), '[scss-only] a colour used in .scss is observed')
    expect(pal.get('ink')?.declared === true && pal.get('ink')?.value === '#1b1c1d', '[scss-only] a custom property in .scss is a declared token')
    expect(![...pal.values()].some((p) => p.declared && p.value === '#777777'), '[scss-only] an SCSS $var is not a declared token')
    expect(/step-16:/.test(r.identityContent) && !/step-99:/.test(r.identityContent), '[scss-only] font-size is read from declarations, not from comment text')
    expect(/"web\/tokens\.scss"/.test(JSON.stringify(r.starterConfig || null)), `[scss-only] the starter config lists the .scss file declaring custom properties as a token source (got ${JSON.stringify(r.starterConfig)})`)
    expect(!/"web\/app\.scss"/.test(JSON.stringify(r.starterConfig || null)), '[scss-only] an .scss file that declares no custom property is not a token source')
  }
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 3. unparseable .scss: a named skip, never silent ──
{
  const tmp = project('unparseable', {
    'web/ok.scss': '.ok { color: #224466; }\n',
    'web/broken.scss': '.bad {\n  color: #998877;\n  padding: 36px;\n  font-size: 22px;\n}\n}\n',
  })
  const r = await computeIdentity({ root: tmp })
  const pe = skipsOf(r, 'parse-error')
  expect(pe.length === 1 && pe[0].file === 'web/broken.scss' && pe[0].detail, `[skip] the unparseable .scss is one named parse-error skip with a detail (got ${JSON.stringify(r.skipped)})`)
  expect(r.identityContent && !/#998877|step-22:|spacing-36:/.test(r.identityContent), '[skip] none of its values enter the identity')
  expect(observedValues(r).has('#224466'), '[skip] the parseable file beside it is still read')
  const { out } = await capture(() => runStart({ yes: true, root: tmp }))
  expect(/1 parse-error/.test(out) && /parse-error: web\/broken\.scss/.test(out), '[skip] the start output counts it and names the file')
  const { ret: checked } = await capture(() => runLint({ root: tmp, audit: true }))
  expect((checked.skipped?.files || []).some((s) => s.file === 'web/broken.scss' && s.reason === 'parse-error'), '[skip] dna check buckets the same file as parse-error')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ start-preprocessor-css: ${failures} failure(s)\n` : '\n✓ start-preprocessor-css: all checks passed\n')
process.exit(failures ? 1 : 0)
