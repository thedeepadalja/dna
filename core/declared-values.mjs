/**
 * Issue #757 — does any definition in the token sources hold this value? `dna start --force` leaves a
 * value seen in usage out of the identity when only a scoped `dna allow` holds it, and must be sure
 * for that: a value a token source holds is recorded as before. So this reads the files WIDER than the
 * identity's own extraction does, which keeps one definition per property and names what it cannot
 * place. Asked only when a scoped entry holds the value; nothing it reads is recorded or printed.
 *
 *   - every definition counts, wherever it sits (`:root`, `.dark`, `@media`, `@theme`, `@property`): a
 *     custom property, an SCSS or Less variable, a DTCG token, a Tailwind theme key;
 *   - the values inside it count too: in a gradient, a shadow, `light-dark()`, a `var()` fallback, a
 *     map, and the result of `calc()` or plain arithmetic over other definitions;
 *   - a LENGTH counts on the axis its name is placed on (`routeLengthByName`, or a DTCG token's own),
 *     and on every axis when the name says none (`--radius`, `--gutter`);
 *   - an ordinary rule (`.card { color: #123456 }`) is usage, not a definition;
 *   - a file dna does not read by structure (a script, a stylesheet that does not parse) counts for
 *     every value in its text; a file that cannot be read, or a theme config that did not load or lists
 *     `presets` (which dna does not read), for everything.
 */
import path from 'node:path'
import { parseStylesheet, STYLESHEET_RE, toPx, roundPx } from './style-syntax.mjs'
import { EMBEDDED_COLOR_RE, URL_CALL_RE, stripCssComments, hslChannelsAsColor } from './color-forms.mjs'
import { CUSTOM_PROP_NAME_SRC } from './custom-props.mjs'
import { routeLengthByName, readTokenAxes } from './token-axes.mjs'
import { DTCG_FILE_RE, dtcgColor } from './dtcg.mjs'
import { readSourceText } from './source-read.mjs'
import { factOf, factHolds } from './allow-scope.mjs'
import { sourceResultsOf } from './model.mjs'
import { TAILWIND_CONFIG } from './source-tailwind-config.mjs'

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

// ── the definitions: `{ key, axis, text, bare? }` ────────────────────────────────────────────
// `key` is how a reference names it (`--x`, `$x`, `@x`, `{a.b}` as `a-b`), null when nothing can;
// `axis` where its lengths count, null for every axis; `bare`: a number with no unit is a length.
const styleKey = (prop) => (prop[0] === '$' ? prop.replace(/_/g, '-') : prop)
const cleaned = (text) => stripCssComments(String(text)).replace(/!\s*(?:default|global|important)\b/gi, '').trim()
const named = (prop, text) => ({ key: styleKey(prop), axis: routeLengthByName(prop.replace(/^(?:--|[$@])/, '')), text: cleaned(text) })

function stylesheetDefinitions(file, text) {
  const out = []
  parseStylesheet(file, text).walk((n) => {
    if (n.type === 'decl') {
      if (/^(?:--|\$)/.test(n.prop)) out.push(named(n.prop, n.value))
      else if (n.prop.toLowerCase() === 'initial-value' && n.parent?.name === 'property') out.push(named(String(n.parent.params).trim(), n.value))
    } else if (n.type === 'atrule') {
      if (n.variable && typeof n.value === 'string') out.push(named(`@${n.name}`, n.value)) // Less
      else if (/^(?:use|forward)$/.test(n.name) && /\bwith\s*\(/.test(n.params)) out.push({ key: null, axis: null, text: n.params }) // SCSS `@use … with ($ink: …)`
    }
  })
  return out
}

function jsonDefinitions(doc, axisOf) {
  const out = []
  const walk = (node, segs, token) => {
    const key = segs.filter((s) => s !== '$root').join('-')
    const put = (text, bare = false) => out.push({ key, axis: axisOf(segs, key), text, bare })
    // (a JSON Pointer, `#/spacing/s/$value`, names the token `{spacing.s}` does)
    if (typeof node === 'string') return put(node.startsWith('#/') ? `{${node.slice(2).split('/').filter((s) => s !== '$value').join('.')}}` : node)
    if (typeof node === 'number') return put(String(node), true)
    if (Array.isArray(node)) { for (const v of node) walk(v, segs, token); return }
    if (!isObj(node)) return
    if (node.colorSpace !== undefined) { const c = dtcgColor(node); if (c.value) put(c.value) }
    if (typeof node.value === 'number' && typeof node.unit === 'string') return put(`${node.value}${node.unit}`)
    // the parts of a token's value keep the token's name
    for (const [k, v] of Object.entries(node)) if (k !== '$type' && k !== '$description') walk(v, token || k.startsWith('$') ? segs : [...segs, k], token || k === '$value')
  }
  walk(doc, [], false)
  return out
}

function definitionsOf(files, root, model, cfg) {
  const out = []
  const { entries } = readTokenAxes(cfg)
  const axisOf = (segs, key) => entries.find((e) => e.re.test(segs.join('.')))?.axis ?? routeLengthByName(key)
  const config = model.tokenConfig?.loaded ? model.tokenConfig.file : null
  for (const f of files) {
    let text
    try { text = readSourceText(f) } catch { out.unreadable = true; continue } // (the run names it)
    try {
      if (STYLESHEET_RE.test(f)) { out.push(...stylesheetDefinitions(f, text)); continue }
      if (DTCG_FILE_RE.test(f)) { out.push(...jsonDefinitions(JSON.parse(text), axisOf)); continue }
    } catch { /* not read by structure: as text, below */ }
    out.push({ key: null, axis: null, text, bare: path.relative(root, f) !== config, config: path.relative(root, f) === config })
  }
  // the loaded theme config: what its sections came to, on their axis
  const at = (axis, v) => out.push({ key: null, axis, text: typeof v === 'number' ? `${v}px` : String(v) })
  for (const px of model.declaredFontTokens?.values() ?? []) at('type', px)
  for (const px of model.spacingScale ?? []) at('spacing', px)
  for (const t of model.themeConfigTokens ?? []) at('radius', t.px ?? t.value)
  for (const s of model.themeFontStacks ?? []) at(null, JSON.stringify(s.stack))
  for (const v of model.themeValuesNotRead ?? []) at({ 'theme.fontSize': 'type', 'theme.spacing': 'spacing', 'theme.borderRadius': 'radius' }[v.section] ?? null, v.value)
  return out
}

const MAX_TEXT = 500 // characters of a family name or an expression
const MAX_HOPS = 64, MAX_LENGTHS = 2000 // of a chain of references, and the lengths one definition can hold

// ── what a definition's text holds ───────────────────────────────────────────────────────────
const NUM = String.raw`(?:\d+(?:\.\d+)?|\.\d+)`
const LENGTH_RE = new RegExp(String.raw`(?<![\w.#])${NUM}(px|rem|pt)(?![\w%])`, 'gi')
const NUMBER_RE = new RegExp(String.raw`(?<![\w.#])${NUM}(?![\w%.])`, 'g')
const COLOR_RE = new RegExp(EMBEDDED_COLOR_RE.source, 'gi')
const REF_RE = new RegExp(String.raw`(?:--|[$@])${CUSTOM_PROP_NAME_SRC}|\{[^{}]+\}`, 'g')
const refKey = (r) => (r[0] === '{' ? r.slice(1, -1).trim().replaceAll('.', '-') : styleKey(r))
const KEYWORDS = { black: '#000000', white: '#ffffff' }

function coloursIn(text) {
  const t = text.replace(URL_CALL_RE, ' ')
  const out = (t.match(COLOR_RE) ?? []).concat((t.match(/\b(?:black|white)\b/gi) ?? []).map((w) => KEYWORDS[w.toLowerCase()]))
  // bare channels, composed where they are used: `210 65% 20%`, `18 52 86`
  const hsl = hslChannelsAsColor(t)
  if (hsl) out.push(hsl)
  if (/^\d{1,3}(?:\s*,\s*|\s+)\d{1,3}(?:\s*,\s*|\s+)\d{1,3}$/.test(t)) out.push(`rgb(${t})`)
  return out
}

/** The family names a text may hold: every piece between quotes, commas and brackets, and what
 *  follows the size of a `font` shorthand. */
function familiesIn(text) {
  // (a longer piece is no family name: a data URI, minified code)
  return text.split(/["'`\\,:;()[\]{}\n]+/).filter((s) => s.length <= MAX_TEXT).map((s) => s.trim()).flatMap((s) => {
    const m = /\d\S*\s+(\D+)$/.exec(s)
    return m ? [s, m[1]] : [s]
  }).filter(Boolean)
}

// ── arithmetic: `calc(var(--radius) - 1px)`, `$space * 2` ────────────────────────────────────
const MAX_COMBINATIONS = 512 // of the values its references have

/** The px of `expr` (numbers, px / rem / pt, `+ - * /`, parentheses), or null. */
function evaluate(expr) {
  const tokens = expr.match(new RegExp(String.raw`${NUM}(?:px|rem|pt)?(?![\w%.])|calc(?=\()|[-+*/()]|\S`, 'gi')) ?? []
  let i = 0
  const atom = () => {
    const t = tokens[i++]
    if (t === '-' || t === '+') return (t === '-' ? -1 : 1) * atom()
    if (/^calc$/i.test(t ?? '')) return atom()
    if (t === '(') { const v = sum(); return tokens[i++] === ')' ? v : NaN }
    return toPx(t) ?? NaN
  }
  const product = () => { let v = atom(); while (tokens[i] === '*' || tokens[i] === '/') v = tokens[i++] === '*' ? v * atom() : v / atom(); return v }
  const sum = () => { let v = product(); while (tokens[i] === '+' || tokens[i] === '-') v = tokens[i++] === '+' ? v + product() : v - product(); return v }
  if (tokens.length > 200) return null
  const v = sum()
  return i === tokens.length && Number.isFinite(v) ? roundPx(v) : null
}

/** The expressions of a text: each outermost `calc(…)`, and all of a preprocessor variable's value. */
function expressionsIn(h) {
  const t = h.text, out = []
  if (/^[$@]/.test(h.key ?? '') && /[-+*/]/.test(t)) out.push(t.replace(/^~?(["'])(.*)\1$/, '$2'))
  for (let from = 0, m; (m = /calc\(/i.exec(t.slice(from))); ) {
    const start = from + m.index
    let depth = 0, end = start + 4
    for (; end < t.length; end++) { if (t[end] === '(') depth++; else if (t[end] === ')' && --depth === 0) break }
    out.push(t.slice(start, end + 1))
    from = end + 1
  }
  return out.filter((x) => x.length <= MAX_TEXT)
}

const OPERAND_RE = new RegExp(String.raw`var\(\s*--(${CUSTOM_PROP_NAME_SRC})\s*(?:,([^()]*))?\)|#\{\s*(\$[\w-]+)\s*\}|(?:[A-Za-z_][\w-]*\.)?(\$[\w-]+)|(@[\w-]+)`, 'g')

/**
 * `(axis, value) => boolean`, for the token sources of one run. `files`: the token sources, absolute;
 * `model`: the token model WITHOUT the identity; `unread[axis]`: truthy when the theme config, or its
 * section for that axis (`palette`, `type`, `radius`, `spacing`, `fonts`), could not be read.
 */
export function declaredInSources({ files, root, model, cfg, unread = {} }) {
  const defs = definitionsOf(files, root, model, cfg)
  // a loaded config's `darkMode` record says whether it lists presets, or has no answer when reading the config threw
  const setting = sourceResultsOf(model)?.get(TAILWIND_CONFIG.id)?.outcome?.darkMode
  const presets = setting != null && setting.presets !== false
  const byKey = new Map()
  for (const h of defs) if (h.key != null) { if (!byKey.has(h.key)) byKey.set(h.key, []); byKey.get(h.key).push(h) }

  // the lengths of one definition, those of the definitions it refers to included
  const lengths = new Map()
  let hops = 0, inDoubt = false // past the limits dna does not follow a value: in doubt, every length counts as declared
  const lengthsOf = (h) => {
    if (lengths.has(h)) return lengths.get(h)
    const own = new Set()
    if (hops >= MAX_HOPS) { inDoubt = true; return own }
    hops++
    lengths.set(h, own) // (a cycle sees what is known so far)
    const t = h.text
    for (const re of h.bare ? [LENGTH_RE, NUMBER_RE] : [LENGTH_RE]) for (const m of t.match(re) ?? []) own.add(toPx(m.toLowerCase()))
    const whole = toPx(t)
    if (whole != null) own.add(Math.abs(whole))
    const valuesOf = (key) => new Set((byKey.get(key) ?? []).flatMap((d) => [...lengthsOf(d)]))
    if (h.key != null) for (const r of t.match(REF_RE) ?? []) for (const px of valuesOf(refKey(r))) own.add(px)
    for (const expr of expressionsIn(h)) {
      let texts = [expr]
      for (const [ref, prop, fallback, inter, scss, less] of new Set(expr.matchAll(OPERAND_RE))) {
        const values = [...valuesOf(prop ? `--${prop}` : styleKey(inter ?? scss ?? less))].map((px) => `${px}px`)
        if (fallback?.trim()) values.push(`(${fallback})`)
        texts = texts.flatMap((x) => values.map((v) => x.replace(ref, () => v))).slice(0, MAX_COMBINATIONS)
      }
      for (const x of texts) { const px = evaluate(x); if (px != null) own.add(px) }
    }
    hops--
    if (own.size > MAX_LENGTHS) { inDoubt = true; own.clear() }
    return own
  }

  const read = new Map() // definition → what `coloursIn` / `familiesIn` finds in it
  const literalsOf = (h, reader) => { let r = read.get(h); if (!r) read.set(h, r = new Map()); if (!r.has(reader)) r.set(reader, reader(h.text)); return r.get(reader) }
  const holds = (axis, literals, fact) => literals.some((value) => factHolds({ axis, entry: { value } }, fact))
  // a Tailwind config's text: a length one of its sections has counts there only
  const placed = new Set(defs.filter((h) => h.key == null && h.axis != null).flatMap((h) => [...lengthsOf(h)]))
  const lengthOn = (axis, fact) => defs.some((h) => (h.axis == null || h.axis === axis)
    && holds(axis, [...lengthsOf(h)].filter((px) => !(h.config && placed.has(px))), fact))

  return (axis, value) => {
    if (defs.unreadable || presets || unread[{ color: 'palette', font: 'fonts' }[axis] ?? axis]) return true
    const fact = factOf(axis, value)
    if (axis === 'color') return defs.some((h) => holds(axis, literalsOf(h, coloursIn), fact))
    if (axis === 'font') return defs.some((h) => holds(axis, literalsOf(h, familiesIn), fact))
    return lengthOn(axis, fact) || inDoubt
  }
}
