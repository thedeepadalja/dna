#!/usr/bin/env node
/**
 * Issue #587 — CSS-in-JS styling is found, never read, and reported as not read yet.
 *
 *   1. each library's constructs, found by the JS/TS reader as `unread` with the library named
 *      (core/css-in-js.mjs): styled-components and Emotion templates, object styles and the `css`
 *      prop; MUI `sx` and `styled()`; Chakra and Mantine style props; vanilla-extract `style()` /
 *      `recipe()`; Panda `css()` / `cva()` / recipes / style props; Linaria templates;
 *   2. what is NOT found: a local or project function of the same name, a name imported from
 *      another module, a type-only import, style props on an element that is not the library's,
 *      props outside the fixed list, a prop with no value, the factory call a template uses, a
 *      `cva` from class-variance-authority;
 *   3. a mixed file (Tailwind classes and an `sx` prop): the Tailwind part is still judged, the
 *      `sx` prop is unread, and no finding is added or lost;
 *   4. reporting: `dna check`'s headline names the unread blocks and never shows the tick (and
 *      does not say "clean" when they are at least as many as the facts read), one ℹ line counts
 *      them per kind, `--json` carries every entry in the lint step's `unread` and the counts in
 *      `unreadStyling`, `dna doctor` has an `unread-styling` check listing the files;
 *   5. a project with no CSS-in-JS prints exactly what it did: a ✓ clean headline, no ℹ line, no
 *      `unreadStyling`, no doctor check.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runLint } from '../core/index.mjs'
import { RESOLVERS } from '../core/resolvers.mjs'
import { STYLE_PROPS } from '../core/css-in-js.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

await loadDefaultTypescript()

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = JSON.stringify
const tmps = []
process.on('exit', () => { for (const t of tmps) fs.rmSync(t, { recursive: true, force: true }) })
function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-css-in-js-'))
  tmps.push(root)
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  return root
}
async function quiet(fn) {
  const log = console.log, err = console.error
  console.log = () => {}; console.error = () => {}
  try { return await fn() } finally { console.log = log; console.error = err }
}
const dna = (root, args) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } })
const read = (src, file = 'a.tsx') => RESOLVERS.jsts.read(file, src, {})
const rows = (src) => read(src).unread.map((u) => `${u.line} ${u.construct} ${u.library} | ${u.reason}`)

// ── 1. each library ──
{
  const sc = rows([
    "import styled, { css, keyframes, createGlobalStyle } from 'styled-components'",
    'const A = styled.div`color: red;`',
    'const B = styled(A).attrs({ role: "x" })`padding: 4px;`',
    'const C = css`margin: 0;`',
    'const D = keyframes`from { opacity: 0 }`',
    'const E = createGlobalStyle`body { margin: 0 }`',
    'const F = styled.div<{ on: boolean }>`color: ${(p) => (p.on ? "red" : "blue")};`',
    'const G = styled.div({ color: "red" })',
    'export const X = () => <A css={`color: red;`} />',
  ].join('\n'))
  expect(J(sc) === J([
    '2 style-template styled-components | styled-components template — not read yet',
    '3 style-template styled-components | styled-components template — not read yet',
    '4 style-template styled-components | styled-components template — not read yet',
    '5 style-template styled-components | styled-components template — not read yet',
    '6 style-template styled-components | styled-components template — not read yet',
    '7 style-template styled-components | styled-components template — not read yet',
    '8 style-call styled-components | styled-components object style — not read yet',
    '9 style-prop styled-components | styled-components css prop — not read yet',
  ]), `[1] styled-components: styled.x / styled(X).attrs() / css / keyframes / createGlobalStyle templates (a typed one too), an object style and the css prop — each once, at its line (got ${J(sc)})`)

  const emotion = rows([
    "import styled from '@emotion/styled'",
    "import { css, keyframes } from '@emotion/react'",
    "import { injectGlobal } from '@emotion/css'",
    'const A = styled.button`color: red;`',
    'const B = styled("div")(({ theme }) => ({ padding: theme.space }))',
    'const C = css({ color: "hotpink" })',
    'const D = css`color: red;`',
    'injectGlobal`body { margin: 0 }`',
    'export const X = () => <div css={{ padding: 4 }} />',
  ].join('\n'))
  expect(J(emotion) === J([
    '4 style-template Emotion | Emotion template — not read yet',
    '5 style-call Emotion | Emotion object style — not read yet',
    '6 style-call Emotion | Emotion object style — not read yet',
    '7 style-template Emotion | Emotion template — not read yet',
    '8 style-template Emotion | Emotion template — not read yet',
    '9 style-prop Emotion | Emotion css prop — not read yet',
  ]), `[1] Emotion: templates, styled("div")(fn) and css({…}) object styles, the css prop (got ${J(emotion)})`)

  const mui = rows([
    "import { styled } from '@mui/material/styles'",
    "import Box from '@mui/material/Box'",
    "import { Button } from '@mui/material'",
    'const A = styled(Button)(({ theme }) => ({ padding: theme.spacing(1) }))',
    'const B = styled("div", { shouldForwardProp: () => true })`color: blue;`',
    'const Local = (p) => <div {...p} />',
    'export const X = () => <><Box sx={{ p: 2 }} /><Button sx={[{ m: 1 }]}>x</Button><Local sx={{ m: 1 }} /></>',
  ].join('\n'))
  expect(J(mui) === J([
    '4 style-call MUI | MUI styled() object style — not read yet',
    '5 style-template MUI | MUI styled template — not read yet',
    '7 style-prop MUI | MUI sx prop — not read yet',
    '7 style-prop MUI | MUI sx prop — not read yet',
    '7 style-prop MUI | MUI sx prop — not read yet',
  ]), `[1] MUI: styled()(fn), a styled(…, options) template (the factory call not counted), and sx on an MUI element and on the app's own element in a file that imports MUI (got ${J(mui)})`)

  const chakra = rows([
    "import { Box, Card, chakra, Text } from '@chakra-ui/react'",
    'export const X = () => <>',
    '  <Box p="4" bg="red.500" display="flex" w="full" />',
    '  <Card.Root rounded="md">',
    '    <chakra.div color="gray.600" />',
    '    <Text fontSize="sm" css={{ color: "red" }} />',
    '  </Card.Root>',
    '  <Box display="flex" />',
    '</>',
  ].join('\n'))
  expect(J(chakra) === J([
    '3 style-prop Chakra | Chakra style props — not read yet',
    '4 style-prop Chakra | Chakra style props — not read yet',
    '5 style-prop Chakra | Chakra style props — not read yet',
    '6 style-prop Chakra | Chakra style props — not read yet',
    '6 style-prop Chakra | Chakra css prop — not read yet',
  ]), `[1] Chakra: style props on <Box>, <Card.Root>, <chakra.div>, <Text> (one entry per element), the css prop; layout props only (display) are not counted (got ${J(chakra)})`)
  expect(J(read('import { Box } from "@chakra-ui/react"\nexport const X = () => <Box p="4" bg="red.500" />').unread[0]) === J({ file: 'a.tsx', line: 2, construct: 'style-prop', reason: 'Chakra style props — not read yet', library: 'Chakra' }), '[1] an unread entry is { file, line, construct, reason, library }')

  const mantine = rows([
    "import { Group, Paper, Text, TextInput } from '@mantine/core'",
    'export const X = () => <>',
    '  <Group gap="md" justify="center" />',
    '  <Paper radius="md" p="lg" withBorder />',
    '  <Text c="dimmed" fz="sm" />',
    '  <TextInput label="x" size="sm" />',
    '</>',
  ].join('\n'))
  expect(J(mantine) === J([
    '3 style-prop Mantine | Mantine style props — not read yet',
    '4 style-prop Mantine | Mantine style props — not read yet',
    '5 style-prop Mantine | Mantine style props — not read yet',
  ]), `[1] Mantine: gap / radius / p / c / fz; a component with only other props (label, size) is not counted (got ${J(mantine)})`)

  const ve = read([
    "import { style, styleVariants, globalStyle } from '@vanilla-extract/css'",
    "import { recipe } from '@vanilla-extract/recipes'",
    'export const a = style({ padding: 4 })',
    'export const b = styleVariants({ x: { color: "red" } })',
    'globalStyle("body", { margin: 0 })',
    'export const c = recipe({ base: { padding: 2 } })',
  ].join('\n'), 'button.css.ts').unread.map((u) => `${u.line} ${u.construct} ${u.reason}`)
  expect(J(ve) === J([
    '3 style-call vanilla-extract style() — not read yet',
    '4 style-call vanilla-extract styleVariants() — not read yet',
    '5 style-call vanilla-extract globalStyle() — not read yet',
    '6 style-call vanilla-extract recipe() — not read yet',
  ]), `[1] vanilla-extract in a .css.ts file: style(), styleVariants(), globalStyle(), recipe() (got ${J(ve)})`)

  const panda = rows([
    "import { css, cva } from '../styled-system/css'",
    "import { Box, styled } from 'styled-system/jsx'",
    "import { stack } from '@/styled-system/patterns'",
    "import { defineRecipe } from '@pandacss/dev'",
    'const a = css({ color: "red.500" })',
    'const b = cva({ base: { p: 4 } })',
    'const r = defineRecipe({ className: "btn", base: {} })',
    'const S = styled("button", { base: { p: 2 } })',
    'const s = stack({ gap: "4" })',
    'export const X = () => <Box p="4" />',
  ].join('\n'))
  expect(J(panda) === J([
    '5 style-call Panda | Panda css() — not read yet',
    '6 style-call Panda | Panda cva() — not read yet',
    '7 style-call Panda | Panda recipe — not read yet',
    '8 style-call Panda | Panda styled() — not read yet',
    '9 style-call Panda | Panda pattern — not read yet',
    '10 style-prop Panda | Panda style props — not read yet',
  ]), `[1] Panda: css(), cva() from styled-system/css, a recipe, styled() with a recipe, a pattern, style props on a styled-system/jsx element (got ${J(panda)})`)

  const pandaIndex = rows("import { css } from '../styled-system/css/index.mjs'\nimport { stack } from 'styled-system/patterns/index.js'\nimport { button } from 'styled-system/recipes/index.mjs'\nconst a = css({ color: 'red.500' })\nconst s = stack({ gap: '4' })\nconst b = button({ size: 'sm' })")
  expect(J(pandaIndex) === J(['4 style-call Panda | Panda css() — not read yet', '5 style-call Panda | Panda pattern — not read yet']), `[1] Panda through the outdir's index file (styled-system/css/index.mjs): found; a recipe's variant call is not a style (got ${J(pandaIndex)})`)

  const linaria = rows([
    "import { styled } from '@linaria/react'",
    "import { css } from '@linaria/core'",
    'const A = styled.div`color: red;`',
    'const b = css`margin: 0;`',
  ].join('\n'))
  expect(J(linaria) === J(['3 style-template Linaria | Linaria template — not read yet', '4 style-template Linaria | Linaria template — not read yet']), `[1] Linaria: styled.x and css templates (got ${J(linaria)})`)
  const ns = rows("import * as S from 'styled-components'\nconst A = S.default.div`x`\nconst b = S.css`color: red;`")
  expect(J(ns) === J(['3 style-template styled-components | styled-components template — not read yet']), `[1] through a namespace import: S.css is found (got ${J(ns)})`)
}

// ── 2. what is not found ──
{
  const none = (label, src) => { const u = read(src).unread; expect(!u.length, `[2] ${label} (got ${J(u)})`) }
  none('a local css / styled / style / recipe function is not CSS-in-JS', 'const css = (s) => s\nconst styled = { div: (s) => s }\nconst style = (o) => o\nconst recipe = (o) => o\nconst a = css`x`\nconst b = styled.div`y`\nconst c = style({ padding: 4 })\nconst d = recipe({ base: {} })')
  none('css / styled imported from a module of the project is not followed', "import { css } from '@/lib/css'\nimport styled from './styled'\nconst a = css`color: red;`\nconst b = styled.div`x`\nconst c = css({ color: 'red' })")
  none('an import of inline types only does not make the file a styled-components / MUI one: its css and sx props are not counted', "import { type DefaultTheme } from 'styled-components'\nimport { type SxProps } from '@mui/material'\nexport const X = () => <div css={'color: red'}><Foo sx={{ p: 2 }} /></div>")
  none('a type-only import is no binding',"import type { CSSObject } from 'styled-components'\nimport { type css } from '@emotion/react'\nconst a = css`x`")
  none('style props on an element that is not the library\'s (a plain div, the app\'s own Box) are not counted', "import { Button } from '@chakra-ui/react'\nconst Box = (p) => <div {...p} />\nexport const X = () => <><div p=\"4\" bg=\"red\" /><Box p=\"4\" color=\"red\" /><Button size=\"sm\" variant=\"solid\" /></>")
  none('a style prop with no value is not counted', "import { Box } from '@chakra-ui/react'\nexport const X = () => <Box p />")
  none('the factory call a template or object style uses is not counted on its own; styled(X, options) alone is not a style', "import { styled } from '@mui/material/styles'\nimport { Button } from '@mui/material'\nconst make = styled(Button, { shouldForwardProp: () => true })")
  none('sx in a file that imports nothing from MUI is not counted (by name alone it could be anything)', 'export const X = () => <Thing sx={{ p: 2 }} />')
  none('css prop in a file that imports neither Emotion nor styled-components is not counted', 'export const X = () => <div css={{ padding: 4 }} />')
  none('a cva from class-variance-authority is a class helper, not Panda', "import { cva } from 'class-variance-authority'\nconst b = cva('p-2', { variants: { size: { sm: 'p-1' } } })")
  none('a call of an MUI default import that is not styled (a hook) is not a style', "import useMediaQuery from '@mui/material/useMediaQuery'\nconst m = useMediaQuery((t) => t.breakpoints.up('md'))")
  expect(STYLE_PROPS.Chakra.has('p') && STYLE_PROPS.Chakra.has('bg') && !STYLE_PROPS.Chakra.has('display') && !STYLE_PROPS.Chakra.has('w') && STYLE_PROPS.Mantine.has('c') && STYLE_PROPS.Mantine.has('fz') && !STYLE_PROPS.Mantine.has('size') && STYLE_PROPS.Panda === STYLE_PROPS.Chakra, '[2] the fixed style-prop lists: colour, spacing, font and radius props; no layout props')
}

// ── 3. a mixed file: Tailwind classes and an sx prop ──
// ghost-tokens off: the one token is used by no file here, and its warning is not what is tested
const config = JSON.stringify({ engine: 'old', includePaths: ['app'], tokenSources: ['app/tokens.css'], rules: { 'ghost-tokens': { severity: 'off' } } })
const IDENTITY = 'palette:\n  brand: { value: "#2f79da", from: code, at: 2026-11-13 }\nscales:\n  spacing: { value: "4", from: code, at: 2026-11-13 }\n'
const BASE = { 'ds-lint.config.json': config, '.dna/identity.yaml': IDENTITY, 'app/tokens.css': ':root { --brand: #2f79da; }\n' }
const MIXED = [
  "import Box from '@mui/material/Box'",
  'export const A = () => (',
  '  <Box className="p-[13px] bg-red-500" sx={{ p: 2, color: "primary.main" }}>',
  '    <span className="p-[17px]" />',
  '  </Box>',
  ')',
].join('\n')
const PLAIN = MIXED.replace(" sx={{ p: 2, color: \"primary.main\" }}", '').replace("import Box from '@mui/material/Box'", "const Box = (p) => <div {...p} />")
{
  const mixed = project({ ...BASE, 'app/A.tsx': MIXED })
  const plain = project({ ...BASE, 'app/A.tsx': PLAIN })
  const m = await quiet(() => runLint({ root: mixed, audit: true }))
  const p = await quiet(() => runLint({ root: plain, audit: true }))
  const fs_ = (r) => [...r.errors, ...r.warnings].map((f) => `${f.line} ${f.rule} ${f.value}`).sort()
  expect(fs_(m).length > 0 && J(fs_(m)) === J(fs_(p)), `[3] the Tailwind classes beside an sx prop are judged exactly as without it (got ${J(fs_(m))}, without sx ${J(fs_(p))})`)
  expect(J(m.unread) === J([{ file: 'app/A.tsx', line: 3, construct: 'style-prop', reason: 'MUI sx prop — not read yet', library: 'MUI' }]) && !p.unread, `[3] the sx prop is unread, named (got ${J(m.unread)})`)
}

// ── 4. reporting ──
const SC_FILES = {
  'app/Card.tsx': [
    "import styled, { css } from 'styled-components'",
    'export const Card = styled.div`padding: 13px; color: #ff0000;`',
    'export const Title = styled.h2`margin: 0;`',
    'export const tone = css`color: red;`',
    "export const Row = () => <div className=\"p-[13px]\" />",
  ].join('\n'),
  'app/Box.tsx': "import { Box } from '@chakra-ui/react'\nexport const B = () => <Box p=\"4\" bg=\"red.500\" />\n",
}
{
  const root = project({ ...BASE, ...SC_FILES })
  const text = dna(root, ['check', '--audit', '--only=lint'])
  const out = text.stdout
  const head = out.split('\n').find((l) => /ds-lint/.test(l) && /—/.test(l)) ?? ''
  expect(/^[✗⚠] ds-lint — \d+ error\(s\)/.test(head.trim()) && head.endsWith(' · 4 style blocks not read (styled-components, Chakra)'), `[4] the headline names the unread blocks and their libraries (got ${J(head)})`)
  const info = out.split('\n').filter((l) => l.includes('ℹ') && l.includes('not read yet'))
  expect(info.length === 1 && info[0] === '  ℹ 4 style blocks not read yet (styled-components template ×3, Chakra style props ×1) — reported, not judged; see `dna doctor`', `[4] one ℹ line, counted per kind (got ${J(info)})`)
  expect(text.status === 1, `[4] the exit code is the findings' as before (got ${text.status})`)
  const j = dna(root, ['check', '--audit', '--only=lint', '--json'])
  const doc = JSON.parse(j.stdout)
  const lint = doc.stepResults.find((s) => s.id === 'lint')
  expect(lint.unread.length === 4 && lint.unread.every((u) => u.reason.endsWith(' — not read yet') && u.library) && J(lint.unread.map((u) => `${u.file}:${u.line}`)) === J(['app/Box.tsx:2', 'app/Card.tsx:2', 'app/Card.tsx:3', 'app/Card.tsx:4']), `[4] --json: every block in the lint step's unread (got ${J(lint.unread)})`)
  expect(J(doc.unreadStyling) === J({ total: 4, counts: { 'styled-components template': 3, 'Chakra style props': 1 }, libraries: ['styled-components', 'Chakra'], files: { 'app/Box.tsx': 1, 'app/Card.tsx': 3 }, summary: '4 style blocks not read yet (styled-components template ×3, Chakra style props ×1)' }), `[4] --json: unreadStyling counts per kind and per file (got ${J(doc.unreadStyling)})`)
  const doctor = dna(root, ['doctor'])
  const dl = doctor.stdout.split('\n')
  const at = dl.findIndex((l) => l.includes('unread-styling:'))
  expect(at >= 0 && dl[at] === '  ⚠ unread-styling: 4 style blocks not read yet (styled-components template ×3, Chakra style props ×1) — reported, not judged: their values are checked by no rule' && dl[at + 1].trim() === 'app/Card.tsx  3' && dl[at + 2].trim() === 'app/Box.tsx  1' && /^\s+fix: nothing to change in the code: dna does not read styled-components, Chakra styling yet/.test(dl[at + 3]), `[4] dna doctor: an unread-styling check with the files (got ${J(dl.slice(at, at + 4))})`)
  const dj = JSON.parse(dna(root, ['doctor', '--json']).stdout)
  const c = dj.checks.find((x) => x.id === 'unread-styling')
  expect(c && c.status === 'warn' && c.unreadStyling.total === 4 && J(c.unreadStyling.files) === J({ 'app/Box.tsx': 1, 'app/Card.tsx': 3 }), `[4] dna doctor --json carries the counts (got ${J(c)})`)
}
{
  // a clean run with styling unread: never ✓; and with more blocks unread than facts read, not "clean"
  const few = project({ ...BASE, 'app/A.tsx': "import { Box } from '@chakra-ui/react'\nexport const A = () => <Box p=\"4\" className=\"p-4 m-4 gap-4\" />\n" })
  const fewHead = dna(few, ['check', '--audit', '--only=lint']).stdout.split('\n').find((l) => l.includes('ds-lint')) ?? ''
  expect(fewHead.startsWith('⚠ ds-lint clean — 2 file(s), 3 declaration(s)') && fewHead.endsWith(' · 1 style block not read (Chakra)'), `[4] fewer blocks unread than facts read: "⚠ ds-lint clean", never ✓, the blocks named (got ${J(fewHead)})`)
  const most = project({ ...BASE, 'app/A.tsx': "import styled from 'styled-components'\nexport const A = styled.div`padding: 4px;`\nexport const B = styled.span`margin: 4px;`\nexport const C = () => <div className=\"p-4\" />\n" })
  const mostHead = dna(most, ['check', '--audit', '--only=lint']).stdout.split('\n').find((l) => l.includes('ds-lint')) ?? ''
  expect(mostHead.startsWith('⚠ ds-lint — no findings, but most styling was not read — 2 file(s), 1 declaration(s)') && mostHead.endsWith(' · 2 style blocks not read (styled-components)'), `[4] as many blocks unread as facts read or more: the headline does not say "clean" (got ${J(mostHead)})`)
  const only = project({ ...BASE, 'app/A.tsx': "import styled from 'styled-components'\nexport const A = styled.div`padding: 4px;`\n" })
  const onlyHead = dna(only, ['check', '--audit', '--only=lint']).stdout.split('\n').find((l) => l.includes('ds-lint')) ?? ''
  expect(onlyHead.startsWith('ds-lint — nothing to check (') && onlyHead.endsWith(' · 1 style block not read (styled-components)'), `[4] only CSS-in-JS: nothing to check, and the blocks named (got ${J(onlyHead)})`)
}

// ── 5. no CSS-in-JS: exactly as before ──
{
  const root = project({ ...BASE, 'app/A.tsx': 'export const A = () => <div className="p-4" style={{ padding: 8 }} />\n' })
  const out = dna(root, ['check', '--audit', '--only=lint']).stdout
  const head = out.split('\n').find((l) => l.includes('ds-lint')) ?? ''
  expect(head.startsWith('✓ ds-lint clean — ') && !out.includes('not read'), `[5] a ✓ clean headline and no unread line (got ${J(head)})`)
  const doc = JSON.parse(dna(root, ['check', '--audit', '--only=lint', '--json']).stdout)
  expect(!('unreadStyling' in doc) && J(doc.stepResults.find((s) => s.id === 'lint').unread) === '[]', '[5] --json: no unreadStyling, an empty unread')
  const dj = JSON.parse(dna(root, ['doctor', '--json']).stdout)
  expect(!dj.checks.some((x) => x.id === 'unread-styling'), '[5] dna doctor: no unread-styling check')
}

if (failures) { console.log(`✗ css-in-js-unread — ${failures} failure(s).`); process.exit(1) }
console.log('✓ css-in-js-unread — CSS-in-JS styling is found by import source, never read, and named as not read yet.')
