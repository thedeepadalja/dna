/**
 * Issue #588 (ADR-0006, "Replay at scale" proposal 2) — a file's OWN theme, until per-theme scope
 * lands (M5, #363). The learned verdict (core/learn-tiers.mjs `verdictOf`) uses it: a near miss
 * whose only targets are declared by TS/JS theme objects (core/source-ts-theme.mjs, #570) that are
 * not the file's own is an `unusual-value` (warn), never an `off-system-near-miss` ("did you mean"
 * another template's colour). Only TS/JS theme objects are scoped: a project can hold many, one
 * beside each set of templates; every other system source (custom properties, a theme config, DTCG
 * tokens, framework defaults, the identity) is the whole project's.
 *
 * The own theme, deterministically, from paths alone (root-relative, `/`-separated):
 *   1. the theme files in the NEAREST ENCLOSING directory that holds any — the file's own
 *      directory, then its parent, and so on up to the root (a theme governs the tree under it);
 *   2. when no enclosing directory holds one: the theme files of the directory NEAREST in the
 *      tree (the fewest steps up to a shared directory and down again: `ui/theme/` is 2 steps
 *      from `ui/cards/`), when exactly one directory is nearest;
 *   3. otherwise (two or more directories equally near, or no theme at all): NO own theme.
 * Every theme file in the chosen directory is own (`theme.ts` beside `colors.ts`: both).
 *
 * A file with no own theme has no theme target: dna cannot tell which of several equally near
 * themes the file follows, and naming one as "did you mean" would be a guess presented as the
 * project's rule. A guess may legalise a value, never accuse it (the rule core/system-declared.mjs
 * applies to guessed lengths), so such a near miss is reported as an unusual value, with the
 * other theme's value named beside it.
 */
const dirOf = (f) => { const i = f.lastIndexOf('/'); return i < 0 ? '.' : f.slice(0, i) }
const partsOf = (d) => (d === '.' || d === '' ? [] : d.split('/'))
const norm = (f) => String(f).split('\\').join('/').replace(/^\.\//, '')

/** The own theme of `file` among `themeFiles`: a Set of theme files (empty: no own theme). */
export function ownThemeOf(file, themeFiles) {
  const byDir = new Map()
  for (const t of themeFiles) {
    const f = norm(t)
    const d = dirOf(f)
    if (!byDir.has(d)) byDir.set(d, new Set())
    byDir.get(d).add(f)
  }
  if (!byDir.size) return new Set()
  const here = partsOf(dirOf(norm(file)))
  // 1. the nearest enclosing directory
  for (let n = here.length; n >= 0; n--) {
    const d = n ? here.slice(0, n).join('/') : '.'
    if (byDir.has(d)) return new Set(byDir.get(d))
  }
  // 2. the one nearest directory in the tree; 3. a tie: none
  let best = null, tied = false
  for (const [d, files] of byDir) {
    const there = partsOf(d)
    let shared = 0
    while (shared < here.length && shared < there.length && here[shared] === there[shared]) shared++
    const steps = here.length - shared + there.length - shared
    if (!best || steps < best.steps) { best = { steps, files }; tied = false }
    else if (steps === best.steps) tied = true
  }
  return tied ? new Set() : new Set(best.files)
}

/** A memo of `ownThemeOf` over one list of theme files: `file → Set`. */
export function themeScope(themeFiles) {
  const list = [...new Set(themeFiles.map(norm))].sort()
  const memo = new Map()
  return (file) => {
    const f = norm(file)
    let s = memo.get(f)
    if (!s) { s = ownThemeOf(f, list); memo.set(f, s) }
    return s
  }
}
