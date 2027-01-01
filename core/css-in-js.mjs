/**
 * Issue #587 — the CSS-in-JS styling of a JS/TS file, FOUND, never read: which constructs are
 * styling written for a CSS-in-JS library, so the JS/TS file reader (core/reader-jsts.mjs) can
 * hand them to the style dialects as material and, while no dialect reads them, report each as
 * `unread` with the library named. No value is read here: a construct is recognised by its
 * syntax and by what its identifier is imported from, nothing more.
 *
 * Detection is by IMPORT SOURCE: `css`, `styled`, `style` and `recipe` are common names, and an
 * "unread" line on a plain function of that name would be noise. A name counts only when this
 * file imports it (by name, as the default export, or through a namespace) from a module of the
 * library (`LIBRARIES`); a re-export through a module of the project's own is not followed.
 *
 * What is found, per library (the `label` each entry is reported under):
 *   styled-components (`styled-components`, `styled-components/*`) and Emotion (`@emotion/*`):
 *     - a tagged template whose tag is `styled.x`, `styled(X)`, a `.attrs(…)` / `.withConfig(…)`
 *       of either, `css`, `keyframes`, `createGlobalStyle` or `injectGlobal` → "<lib> template";
 *     - a call of a styled factory (`styled.x(…)`, `styled(X)(…)`) or of `css` / `keyframes`
 *       with an object, array or function argument → "<lib> object style";
 *     - a JSX `css` prop, in a file that imports from the library → "<lib> css prop".
 *   MUI (`@mui/*`, `@material-ui/*`):
 *     - `styled(X)` / `styled('div')` used as a template tag or called with object styles →
 *       "MUI styled template" / "MUI styled() object style";
 *     - a JSX `sx` prop on an element imported from MUI, or on any element of a file that
 *       imports from MUI (a wrapper of the app's own forwards `sx`) → "MUI sx prop".
 *   Chakra (`@chakra-ui/*`), Mantine (`@mantine/*`) and Panda JSX (`…styled-system/jsx`):
 *     - style props: on a JSX element whose component this file imports from that library
 *       (`<Box>`, `<chakra.div>`, `<Card.Root>`), the attributes named in that library's fixed
 *       list (`STYLE_PROPS`), one entry per element → "<lib> style props";
 *     - an `sx` or `css` prop on such an element → "<lib> sx prop" / "<lib> css prop".
 *   vanilla-extract (`@vanilla-extract/*`): a call of `style`, `styleVariants`, `globalStyle`,
 *     `keyframes`, `fontFace` or `recipe` → "vanilla-extract <name>()" (a `.css.ts` file imports
 *     them, so it is found by the same rule).
 *   Panda (`…styled-system/css`, `…styled-system/jsx`, `…styled-system/patterns`, `@pandacss/*`):
 *     a call of `css`, `cva` or `sva`, of `styled` with style arguments, of a pattern
 *     (`stack({…})`), or of `defineRecipe` / `defineSlotRecipe` / `defineGlobalStyles` →
 *     "Panda css()", "Panda cva()", "Panda sva()", "Panda styled()", "Panda pattern",
 *     "Panda recipe".
 *   Linaria (`@linaria/*`, `linaria`, `linaria/*`): `styled.x` / `styled(X)` and `css` tagged
 *     templates → "Linaria template".
 *
 * The style-prop list (`STYLE_PROPS`). Many props look like style props on any component (`color`,
 * `p`, `bg`), so they count only on an element imported from the library, and only the names
 * below: the style props whose CSS property is one dna judges (colour, spacing, font size and
 * family, radius) — layout props (`display`, `w`, `flex`, `pos`) carry no design-system value
 * and are left out. An attribute with no value (`<Box p>`) is not counted.
 *   Chakra and Panda JSX:
 *     spacing  m mt mr mb ml mx my ms me margin marginTop marginRight marginBottom marginLeft
 *              marginX marginY marginInline marginInlineStart marginInlineEnd marginBlock
 *              marginBlockStart marginBlockEnd marginStart marginEnd p pt pr pb pl px py ps pe
 *              padding paddingTop paddingRight paddingBottom paddingLeft paddingX paddingY
 *              paddingInline paddingInlineStart paddingInlineEnd paddingBlock paddingBlockStart
 *              paddingBlockEnd paddingStart paddingEnd gap rowGap columnGap gapX gapY spaceX
 *              spaceY inset
 *     colour   color bg bgColor background backgroundColor bgGradient bgImage backgroundImage
 *              borderColor borderTopColor borderRightColor borderBottomColor borderLeftColor
 *              outlineColor fill stroke border boxShadow shadow
 *     type     fontSize fontFamily textStyle
 *     radius   borderRadius rounded roundedTop roundedRight roundedBottom roundedLeft
 *              roundedTopLeft roundedTopRight roundedBottomLeft roundedBottomRight roundedStart
 *              roundedEnd borderTopRadius borderRightRadius borderBottomRadius borderLeftRadius
 *              borderTopLeftRadius borderTopRightRadius borderBottomLeftRadius
 *              borderBottomRightRadius
 *   Mantine (its style props, and the component props that take a theme value):
 *     spacing  m mt mr mb ml mx my ms me p pt pr pb pl px py ps pe gap rowGap columnGap inset
 *     colour   c bg bd color
 *     type     fz ff
 *     radius   bdrs radius
 *
 * Not found (said, so nothing is claimed): MUI system props (`<Box p={2}>`); a `css` prop in a file that imports nothing from
 * Emotion or styled-components (a `jsxImportSource` set in tsconfig); style props on a component
 * of the app's own that wraps a library one; theme definitions (`createTheme`, `defineConfig`,
 * Chakra recipes) — those declare the system, they are not usage. A plain CSS literal inside an
 * object style (`sx={{ color: '#fff' }}`) is still read by the inline style object dialect, as
 * before (core/dialect-style-object.mjs): "not read" names what dna does not read as that
 * library's styling (its shorthands, theme paths, breakpoints, nesting).
 *
 * `cssInJsFinder(ts, sf)` → null when the file imports from none of the libraries (the walk then
 * pays nothing), else `{ at(node) }`: called for every node in the reader's one walk, it returns
 * the constructs found AT that node — `[{ kind, node, material: { library, label, names? } }]` —
 * or null. `kind`: `style-template` (a tagged template), `style-call` (a call holding style
 * objects), `style-prop` (JSX props). It imports no other dna module.
 */

const SC = 'styled-components', EMOTION = 'Emotion', MUI = 'MUI', CHAKRA = 'Chakra', MANTINE = 'Mantine', VE = 'vanilla-extract', PANDA = 'Panda', LINARIA = 'Linaria'

/** The library a module specifier belongs to, and which part of it (Panda's outdir modules). */
function libraryOf(spec) {
  const under = (pkg) => spec === pkg || spec.startsWith(pkg + '/')
  if (under('styled-components')) return { library: SC, styledDefault: true }
  if (spec.startsWith('@emotion/')) return { library: EMOTION, styledDefault: under('@emotion/styled') || spec.startsWith('@emotion/styled/') }
  if (spec.startsWith('@mui/') || spec.startsWith('@material-ui/')) return { library: MUI, styledDefault: /(?:^@mui\/styled-engine(?:-sc)?|\/styled)$/.test(spec) }
  if (spec.startsWith('@chakra-ui/')) return { library: CHAKRA }
  if (spec.startsWith('@mantine/')) return { library: MANTINE }
  if (spec.startsWith('@vanilla-extract/')) return { library: VE }
  if (spec.startsWith('@pandacss/')) return { library: PANDA, part: 'dev' }
  // the outdir's module, also named by its index file (`styled-system/css/index.mjs`, for ESM resolution)
  const panda = /(?:^|\/)styled-system\/(css|jsx|patterns)(?:\/index(?:\.[cm]?[jt]s)?)?$/.exec(spec)
  if (panda) return { library: PANDA, part: panda[1] }
  if (spec.startsWith('@linaria/') || under('linaria')) return { library: LINARIA }
  return null
}

// the names that are styling, per library: as a template tag, as a call holding style objects
const STYLED = new Set([SC, EMOTION, MUI, LINARIA])
const TEMPLATE_TAGS = {
  [SC]: new Set(['styled', 'css', 'keyframes', 'createGlobalStyle']),
  [EMOTION]: new Set(['styled', 'css', 'keyframes', 'injectGlobal']),
  [MUI]: new Set(['styled', 'css', 'keyframes']),
  [LINARIA]: new Set(['styled', 'css']),
}
const OBJECT_CALLS = { [SC]: new Set(['css', 'keyframes']), [EMOTION]: new Set(['css', 'keyframes', 'injectGlobal']), [MUI]: new Set(['css', 'keyframes']) }
const VE_CALLS = new Set(['style', 'styleVariants', 'globalStyle', 'keyframes', 'fontFace', 'recipe'])
const PANDA_CSS_CALLS = new Set(['css', 'cva', 'sva'])
const PANDA_RECIPES = new Set(['defineRecipe', 'defineSlotRecipe', 'defineGlobalStyles'])

const words = (s) => s.trim().split(/\s+/)
const CHAKRA_PROPS = new Set(words(`
  m mt mr mb ml mx my ms me margin marginTop marginRight marginBottom marginLeft marginX marginY
  marginInline marginInlineStart marginInlineEnd marginBlock marginBlockStart marginBlockEnd marginStart marginEnd
  p pt pr pb pl px py ps pe padding paddingTop paddingRight paddingBottom paddingLeft paddingX paddingY
  paddingInline paddingInlineStart paddingInlineEnd paddingBlock paddingBlockStart paddingBlockEnd paddingStart paddingEnd
  gap rowGap columnGap gapX gapY spaceX spaceY inset
  color bg bgColor background backgroundColor bgGradient bgImage backgroundImage
  borderColor borderTopColor borderRightColor borderBottomColor borderLeftColor outlineColor fill stroke border boxShadow shadow
  fontSize fontFamily textStyle
  borderRadius rounded roundedTop roundedRight roundedBottom roundedLeft roundedTopLeft roundedTopRight
  roundedBottomLeft roundedBottomRight roundedStart roundedEnd borderTopRadius borderRightRadius borderBottomRadius
  borderLeftRadius borderTopLeftRadius borderTopRightRadius borderBottomLeftRadius borderBottomRightRadius
`))
const MANTINE_PROPS = new Set(words(`
  m mt mr mb ml mx my ms me p pt pr pb pl px py ps pe gap rowGap columnGap inset
  c bg bd color
  fz ff
  bdrs radius
`))
/** The fixed style-prop list of each library whose components take style props. */
export const STYLE_PROPS = Object.freeze({ [CHAKRA]: CHAKRA_PROPS, [MANTINE]: MANTINE_PROPS, [PANDA]: CHAKRA_PROPS })

/** This file's imports from the libraries: local name → `{ library, part, imported }`
 *  (`imported`: the exported name, `default`, or `*` for a namespace). Top-level statements only
 *  (an import is one), so no walk. */
function bindingsOf(ts, sf) {
  const names = new Map()
  const libraries = new Set()
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !st.importClause || st.importClause.isTypeOnly) continue
    const lib = libraryOf(st.moduleSpecifier.text)
    if (!lib) continue
    const ic = st.importClause, nb = ic.namedBindings
    // an import of types only (`import { type DefaultTheme } from …`) binds no value: it does not make
    // the file one that uses the library (its `css` / `sx` props stay uncounted)
    if (ic.name || (nb && ts.isNamespaceImport(nb)) || (nb && ts.isNamedImports(nb) && nb.elements.some((el) => !el.isTypeOnly))) libraries.add(lib.library)
    // a default import is `styled` only from a module whose default export is it
    if (ic.name) names.set(ic.name.text, { ...lib, imported: lib.styledDefault ? 'styled' : 'default' })
    if (nb && ts.isNamespaceImport(nb)) names.set(nb.name.text, { ...lib, imported: '*' })
    if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) if (!el.isTypeOnly) names.set(el.name.text, { ...lib, imported: (el.propertyName ?? el.name).text })
  }
  return libraries.size ? { names, libraries } : null
}

export function cssInJsFinder(ts, sf) {
  const bound = bindingsOf(ts, sf)
  if (!bound) return null
  const { names, libraries } = bound

  /** The import an expression's chain starts from, and the name it stands for: `styled` for
   *  `styled.div`, `styled(X)`, `styled.div.attrs(…)`; `css` for `S.css` with `S` a namespace. */
  const rootOf = (expr) => {
    let e = expr, firstMember = null
    for (;;) {
      if (ts.isCallExpression(e)) e = e.expression
      else if (ts.isPropertyAccessExpression(e)) { firstMember = e.name.text; e = e.expression }
      else if (ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e)) e = e.expression
      else break
    }
    if (!ts.isIdentifier(e)) return null
    const b = names.get(e.text)
    if (!b) return null
    const name = b.imported === '*' ? firstMember : b.imported
    return name ? { ...b, name } : null
  }
  const isStyleArg = (a) => ts.isObjectLiteralExpression(a) || ts.isArrayLiteralExpression(a) || ts.isArrowFunction(a) || ts.isFunctionExpression(a)
  // a call that only builds the tag or factory another construct uses (`styled(X)` in `styled(X)``…```
  // or in `styled(X)({…})`, `styled.div.attrs({…})` before its template) is that construct's
  const feedsAnother = (node) => {
    const p = node.parent
    return !!p && ((ts.isTaggedTemplateExpression(p) && p.tag === node) || (ts.isCallExpression(p) && p.expression === node) || (ts.isPropertyAccessExpression(p) && p.expression === node))
  }
  // `styled` itself, or `S.styled` through a namespace: the factory's maker, not a styled factory
  const isBareName = (e) => ts.isIdentifier(e) || (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && names.get(e.expression.text)?.imported === '*')
  const one = (kind, node, library, label, extra) => [{ kind, node, material: { library, label, ...extra } }]

  const atTemplate = (node) => {
    const r = rootOf(node.tag)
    if (!r || !TEMPLATE_TAGS[r.library]?.has(r.name)) return null
    return one('style-template', node, r.library, r.library === MUI ? 'MUI styled template' : `${r.library} template`)
  }
  const atCall = (node) => {
    if (feedsAnother(node)) return null
    const r = rootOf(node.expression)
    if (!r) return null
    const lib = r.library
    if (lib === VE) return VE_CALLS.has(r.name) ? one('style-call', node, VE, `vanilla-extract ${r.name}()`) : null
    if (lib === PANDA) {
      if (r.part === 'css' && PANDA_CSS_CALLS.has(r.name)) return one('style-call', node, PANDA, `Panda ${r.name}()`)
      if (r.part === 'jsx' && r.name === 'styled' && node.arguments.length > 1) return one('style-call', node, PANDA, 'Panda styled()')
      if (r.part === 'patterns' && node.arguments.some(isStyleArg)) return one('style-call', node, PANDA, 'Panda pattern')
      if (r.part === 'dev' && PANDA_RECIPES.has(r.name)) return one('style-call', node, PANDA, 'Panda recipe')
      return null
    }
    if (!node.arguments.some(isStyleArg)) return null
    // a styled factory called with styles: `styled.div({…})`, `styled(X)((p) => ({…}))` — never the
    // bare `styled(X, options)` that makes the factory
    if (STYLED.has(lib) && r.name === 'styled' && !isBareName(node.expression)) {
      return one('style-call', node, lib, lib === MUI ? 'MUI styled() object style' : `${lib} object style`)
    }
    if (OBJECT_CALLS[lib]?.has(r.name) && (ts.isIdentifier(node.expression) || ts.isPropertyAccessExpression(node.expression))) return one('style-call', node, lib, `${lib} object style`)
    return null
  }
  const atElement = (node) => {
    const tag = node.tagName
    let root = tag
    while (ts.isPropertyAccessExpression(root)) root = root.expression
    const b = ts.isIdentifier(root) ? names.get(root.text) : null
    const lib = b && (b.library !== PANDA || b.part === 'jsx') ? b.library : null
    const propsList = lib ? STYLE_PROPS[lib] : null
    const out = []
    const styleProps = []
    for (const a of node.attributes.properties) {
      if (!ts.isJsxAttribute(a) || !a.initializer || !ts.isIdentifier(a.name)) continue
      const n = a.name.text
      if (n === 'sx') {
        const owner = lib === MUI || lib === CHAKRA || lib === MANTINE ? lib : libraries.has(MUI) ? MUI : null
        if (owner) out.push(...one('style-prop', a, owner, `${owner} sx prop`))
      } else if (n === 'css') {
        const owner = lib === CHAKRA || lib === MANTINE || lib === PANDA ? lib : libraries.has(EMOTION) ? EMOTION : libraries.has(SC) ? SC : null
        if (owner) out.push(...one('style-prop', a, owner, `${owner} css prop`))
      } else if (propsList?.has(n)) styleProps.push(n)
    }
    if (styleProps.length) out.unshift(...one('style-prop', node, lib, `${lib} style props`, { names: styleProps }))
    return out.length ? out : null
  }

  return {
    at(node) {
      if (ts.isTaggedTemplateExpression(node)) return atTemplate(node)
      if (ts.isCallExpression(node)) return atCall(node)
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) return atElement(node)
      return null
    },
  }
}
