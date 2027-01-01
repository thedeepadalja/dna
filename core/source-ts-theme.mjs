/**
 * Issue #570 (ADR-0006 §1, a "later" source) — a TypeScript / JavaScript THEME OBJECT as a SYSTEM
 * SOURCE (core/system-sources.mjs has the contract and the registry). Learned engine only: it
 * detects only for the learned engine's model (`opts.defaults`, #537), so the old engine's model,
 * and everything it prints, is what it was.
 *
 * Which files: the JS/TS token sources and the JS/TS files in scope (`scanFiles`, core/scope.mjs —
 * the files `dna check` reads), each once, never a Tailwind config (`TOKEN_CONFIG_RE`: that file is
 * the Tailwind source's, which runs it; reading it twice could make two extractors disagree).
 * A theme in a file of the project is its declared system wherever it sits: a theme written beside
 * the emails or components that use it is still the theme.
 *
 * How: parsed with the TypeScript compiler API (the parser of the JS/TS reader, through the run's
 * parse cache) and read by core/ts-theme.mjs, statically. Nothing is imported, required or run.
 * Without a usable typescript nothing is read: a JS/TS token source is named
 * (`resolver-unavailable`); a file in scope is already named by `dna check`'s coverage line.
 *
 * → `{ declared, modes, notes, outcome }`:
 *   - `declared`: `{ kind, name, value, px?, stack?, file, line, section, theme }` per value read —
 *     colour, spacing, fontSize, radius, fontFamily; `buildModel` (core/model.mjs) keeps them as
 *     `tsThemes.declared`, and core/system-declared.mjs declares each VALUE (origin `source`);
 *   - `modes`: none (themes and modes are M5);
 *   - `notes`: everything not read, each with its file, line and reason: a theme value
 *     (`theme-value-not-read`, `unclassified-value`), a binding that looks like a theme and is not
 *     read (`theme-not-read`), a JS/TS token source with no theme (`no-theme-found`) or that could
 *     not be read (`unreadable`, `parse-error`, `resolver-unavailable`);
 *   - `outcome`: `{ themes: [{ file, name, line, shape, counts, keysNotRead }] }`.
 */
import path from 'node:path'
import { activeTypescript, scriptKindOf } from './ts-capability.mjs'
import { parsedSourceFile } from './parse-cache.mjs'
import { readTsThemes, mayHoldTheme, themeFileLabel } from './ts-theme.mjs'
import { scanFiles } from './scope.mjs'
import { TOKEN_CONFIG_RE } from './source-tailwind-config.mjs'
import { readSourceText, sourceFileList } from './source-read.mjs'

const JSTS_RE = /\.[cm]?[jt]sx?$/
/** The note of a JS/TS token source holding no theme dna reads. */
export const NO_THEME_FOUND = 'no-theme-found'

export const TS_THEME = Object.freeze({
  id: 'ts-theme',
  detect: (root, { defaults = false } = {}) => !!defaults,
  load(root, { cfg = {}, files = [] } = {}) {
    const declared = [], notes = [], themes = []
    const own = files.filter((f) => JSTS_RE.test(f) && !TOKEN_CONFIG_RE.test(f)).map((f) => path.relative(root, f))
    const tokenSources = new Set(own)
    let inScope = []
    try { inScope = sourceFileList('scan', [...scanFiles(root, cfg)]).filter((f) => JSTS_RE.test(f) && !TOKEN_CONFIG_RE.test(f)) } catch { /* the scope's own problems are `dna check`'s and doctor's lines */ }
    const { ts, reason } = activeTypescript()
    if (!ts) {
      for (const f of own) notes.push({ file: themeFileLabel(f), reason: 'resolver-unavailable', detail: `no theme object was read from this token source: ${reason}` })
      return { declared, modes: [], notes, outcome: { themes } }
    }
    for (const f of [...new Set([...own, ...inScope])]) {
      const file = themeFileLabel(f)
      const isSource = tokenSources.has(f)
      let src
      try { src = readSourceText(path.join(root, f)) } // #618
      catch (e) { if (isSource) notes.push({ file, reason: 'unreadable', detail: `no theme object was read: ${e.code ?? e.message}` }); continue }
      const noTheme = () => { if (isSource) notes.push({ file, reason: NO_THEME_FOUND, detail: 'a JS/TS token source with no theme object dna reads (an exported object named theme, a Tailwind-style { theme: { extend } } config, or a default export in a theme file, written as literals); nothing in it is declared' }) }
      if (!mayHoldTheme(f, src)) { noTheme(); continue }
      // a file that does not parse is `dna check`'s parse-error line; a token source is named here.
      // The parser itself can throw (a file nested thousands deep runs its stack out): the same
      let sf
      try { sf = parsedSourceFile(ts, f, src, scriptKindOf(f)) } catch (e) { if (isSource) notes.push({ file, reason: 'parse-error', detail: `no theme object was read: the file does not parse (${e.message})` }); continue }
      if (Array.isArray(sf.parseDiagnostics) && sf.parseDiagnostics.length) { if (isSource) notes.push({ file, reason: 'parse-error', detail: 'no theme object was read: the file does not parse' }); continue }
      // core/ts-theme.mjs bounds every walk; should it still fail, the file is named and the run
      // goes on (the reader then lints the file's facts as usage, core/reader-jsts.mjs)
      let r
      try { r = readTsThemes(ts, sf, f) } catch (e) { notes.push({ file, line: 1, name: 'this file', reason: 'theme-not-read', detail: `dna could not read its theme objects (${e.message}), so nothing in it is declared` }); continue }
      for (const t of r.themes) {
        const counts = {}
        for (const d of t.declared) counts[d.kind] = (counts[d.kind] ?? 0) + 1
        themes.push({ file, name: t.name, line: t.line, shape: t.shape, counts, keysNotRead: t.keysNotRead })
        for (const d of t.declared) declared.push({ ...d, file, theme: t.name })
        for (const n of t.notRead) notes.push({ file, theme: t.name, ...n })
      }
      for (const c of r.candidates) notes.push({ file, ...c })
      if (!r.themes.length && !r.candidates.length) noTheme()
    }
    return { declared, modes: [], notes, outcome: { themes } }
  },
})

/** How many items a closing line names before it counts the rest (`--json` lists every one). */
const SHOWN = 5
const listed = (items, show) => `${items.slice(0, SHOWN).map(show).join(' · ')}${items.length > SHOWN ? ` · … and ${items.length - SHOWN} more (--json lists each)` : ''}`
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const KIND_WORDS = { color: ['colour', 'colours'], spacing: ['spacing step', 'spacing steps'], fontSize: ['font size', 'font sizes'], radius: ['radius', 'radii'], fontFamily: ['font list', 'font lists'] }
const countsText = (counts) => Object.entries(counts).map(([k, n]) => plural(n, ...(KIND_WORDS[k] ?? [k]))).join(', ') || 'no value'
const VALUE_REASONS = new Set(['theme-value-not-read', 'unclassified-value'])

/** Issue #570 — the closing lines `dna check` prints for the TS/JS themes of a learned model
 *  (`model.tsThemes`): `[{ mark, text }]`, empty when there is no theme and nothing to name. One line
 *  for the themes read, one for the theme values not read, one for what looks like a theme and was
 *  not read, one for a JS/TS token source with no theme read. */
export function tsThemeLines(tsThemes) {
  if (!tsThemes) return []
  const out = []
  const { themes = [], notes = [] } = tsThemes
  if (themes.length) out.push({ mark: 'ℹ', text: `${plural(themes.length, 'TS/JS theme object')} read as a declared system source (statically: no code run): ${listed(themes, (t) => `${t.file}:${t.line} ${t.name} (${countsText(t.counts)})`)} (learned engine)` })
  const values = notes.filter((n) => VALUE_REASONS.has(n.reason))
  if (values.length) out.push({ mark: '⚠', text: `${plural(values.length, 'theme value')} not read, so not declared: ${listed(values, (n) => `${n.file}:${n.line} ${n.section} — ${n.detail}`)}; write ${values.length === 1 ? 'it' : 'them'} as literal values in the theme, or declare ${values.length === 1 ? 'it' : 'them'} in a token source dna reads (CSS custom properties, DTCG JSON) (learned engine)` })
  const candidates = notes.filter((n) => n.reason === 'theme-not-read')
  if (candidates.length) out.push({ mark: '⚠', text: `${plural(candidates.length, 'export')} named or shaped like a theme not read: ${listed(candidates, (n) => `${n.file}:${n.line} ${n.name} — ${n.detail}`)}; nothing in ${candidates.length === 1 ? 'it' : 'them'} is declared — export the theme as a literal object (export const theme = { colors: { … }, spacing: { … } }), or declare its values in a token source dna reads (learned engine)` })
  const files = notes.filter((n) => !VALUE_REASONS.has(n.reason) && n.reason !== 'theme-not-read')
  if (files.length) out.push({ mark: '⚠', text: `${plural(files.length, 'JS/TS token source')} with no theme read: ${listed(files, (n) => `${n.file} (${n.reason}) — ${n.detail}`)} (learned engine)` })
  return out
}

/** …and the same as data (`check --json`'s `learnedSystem.tsThemes`, MCP): null when there is no
 *  theme and nothing to name. */
export function tsThemesResult(tsThemes) {
  if (!tsThemes || (!tsThemes.themes?.length && !tsThemes.notes?.length)) return null
  return {
    themes: tsThemes.themes.map((t) => ({ file: t.file, name: t.name, line: t.line, shape: t.shape, declared: t.counts, ...(t.keysNotRead.length ? { keysNotRead: t.keysNotRead } : {}) })),
    ...(tsThemes.notes.length ? { notRead: tsThemes.notes } : {}),
  }
}
