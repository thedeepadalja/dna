/**
 * Which axis a declared LENGTH token belongs to — the one name rule (issue #328).
 *
 * A length says nothing about what it is for: `16px` is a spacing step, a radius or a
 * type size. dna decides by the token's NAME, never by guessing from the value:
 *   - a CSS custom property (`--font-size-body: 16px`, `--spacing-4`, `--radius-sm`) —
 *     the rule #140 introduced in core/start.mjs, moved here unchanged so the second
 *     token kind below cannot disagree with it (design-law test 4);
 *   - a W3C design token (DTCG, core/dtcg.mjs) of type `dimension` or `number`, by the
 *     name dna records for it: its dotted path joined with `-` (`spacing.4` → `spacing-4`).
 * A name the rule does not route is NOT guessed onto an axis. A CSS custom property then
 * falls through to `scales.declaredScale`, as it always has (#124); a DTCG token is named
 * `unmapped-dimension` unless the config's `tokenAxes` key places it.
 *
 * `tokenAxes` (DTCG tokens only — a CSS custom property is routed exactly as before):
 *   "tokenAxes": [ { "path": "space.*", "axis": "spacing" }, { "path": "radii.**", "axis": "radius" } ]
 * `path` is a glob over the token's DOTTED path as the file writes it: `*` matches any run
 * of characters inside one segment, `**` any number of whole segments (one or more), and
 * every other character is itself. `axis` is `spacing`, `radius`, `type` or `palette`. The
 * FIRST entry whose `path` matches decides, before the name rule. A size token placed on
 * `palette`, or a colour token placed on a length axis, is not recorded and is named
 * (`axis-mismatch`). Everything in the key that cannot do what its author meant is a
 * sentence in `problems`, and every entry that matches no token is reported (`unmatched`),
 * as `tokenScopes` (core/token-scopes.mjs) does.
 */

// Issue #140 — the CSS custom-property rule, verbatim (moved from core/start.mjs).
const LENGTH_ROUTE_RULES = [
  { re: /^font-size-/, target: 'type' },
  { re: /^spacing-/, target: 'spacing' },
  { re: /^(?:border-radius-|radius-)/, target: 'radius' },
]
/** The axis (`type` | `spacing` | `radius`) a length token's name routes it to, or null. */
export function routeLengthByName(name) {
  return LENGTH_ROUTE_RULES.find((r) => r.re.test(name))?.target ?? null
}

/** The axes a `tokenAxes` entry may name. */
export const TOKEN_AXES = ['spacing', 'radius', 'type', 'palette']
const ENTRY_KEYS = new Set(['path', 'axis'])

/** A `tokenAxes` path glob as a RegExp over a dotted path. */
function pathGlobRe(glob) {
  let src = ''
  const segs = glob.split('.')
  segs.forEach((seg, i) => {
    if (i) src += '\\.'
    if (seg === '**') { src += '[^.]+(?:\\.[^.]+)*'; return }
    for (const ch of seg) src += ch === '*' ? '[^.]*' : ch.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
  })
  return new RegExp(`^${src}$`)
}

/**
 * The config's `tokenAxes` key, read once. Never throws.
 * → `{ configured, entries: [{ index, path, axis, re, text }], problems: [string] }`
 * `configured` is false when the key is absent, and then nothing else is said.
 */
export function readTokenAxes(cfg) {
  const out = { configured: false, entries: [], problems: [] }
  if (!cfg || !Object.hasOwn(cfg, 'tokenAxes')) return out
  out.configured = true
  const v = cfg.tokenAxes
  if (!Array.isArray(v)) {
    out.problems.push(`"tokenAxes" is ${v === null ? 'null' : Array.isArray(v) ? 'an array' : `a ${typeof v}`}, not a list of { "path": "<glob over the dotted token path>", "axis": "spacing" | "radius" | "type" | "palette" } — it does nothing`)
    return out
  }
  v.forEach((e, index) => {
    const at = `"tokenAxes" entry ${index + 1}`
    if (e === null || typeof e !== 'object' || Array.isArray(e)) { out.problems.push(`${at} is ${JSON.stringify(e)}, not an object { "path", "axis" } — it does nothing`); return }
    const extra = Object.keys(e).filter((k) => !ENTRY_KEYS.has(k))
    if (typeof e.path !== 'string' || !e.path.trim()) { out.problems.push(`${at} has no "path" (a glob over the dotted token path, such as "space.*") — it does nothing`); return }
    if (!TOKEN_AXES.includes(e.axis)) { out.problems.push(`${at} (${JSON.stringify(e.path)}) has "axis" ${JSON.stringify(e.axis)}, which is not one of ${TOKEN_AXES.map((a) => `"${a}"`).join(', ')} — it does nothing`); return }
    const p = e.path.trim()
    if (p.split('.').some((s) => s === '')) { out.problems.push(`${at} has "path" ${JSON.stringify(e.path)}, which has an empty segment (two dots in a row, or a dot at an end) and so matches no token — it does nothing`); return }
    if (extra.length) out.problems.push(`${at} (${JSON.stringify(e.path)}) has key${extra.length === 1 ? '' : 's'} ${extra.map((k) => JSON.stringify(k)).join(', ')} dna does not read — ignored; the entry itself is used`)
    out.entries.push({ index, path: p, axis: e.axis, re: pathGlobRe(p), text: `${p} → ${e.axis}` })
  })
  return out
}

/** The first `tokenAxes` entry whose path matches `dottedPath`, or null. */
export function tokenAxesEntryFor(dottedPath, tokenAxes) {
  return tokenAxes?.entries?.find((e) => e.re.test(dottedPath)) ?? null
}
