/**
 * Figma frame-dump schema — the one input this package consumes that had NO systematic
 * validation until now (issue #145). The dump (`<cacheDir>/<screen>.figma.json` and the
 * `shapes.dump` file) is produced OUTSIDE dna, in a Figma MCP session via the
 * extract-sections.js template — this package NEVER fetches it, it only validates a
 * committed file. A truncated, wrong-shape, or partial dump used to flow straight through
 * `gen-manifest` / `check:manifest` / `dna shapes` and produce a partial-or-empty
 * structural result that read as SUCCESS — the exact false-green class the 0.2.x arc
 * (#98/#105/#111/#117) killed everywhere else. This module is the schema + fail-loud
 * validator that closes it, generalizing #117's inline `invalid-frame-data` y-check into
 * one shared shape instead of a per-consumer parallel check.
 *
 * ── The two dump shapes ───────────────────────────────────────────────────────────────
 * There are two distinct committed shapes, one per consuming pipeline:
 *
 *   A. SECTION dump — `<cacheDir>/<screen>.figma.json`, read by gen-manifest.
 *      A JSON ARRAY of a frame's direct children:
 *        [ { name: string, y?: number, ...optional values }, ... ]
 *      Every element must be a node object with a string `name` (the code does
 *      `child.name.startsWith(prefix)` — a missing/non-string name throws or silently
 *      mis-filters). A `y` is REQUIRED (numeric) only on the SECTION children — the
 *      prefix-matched subset — because `y` IS the ordering signal the manifest exists to
 *      capture (#117); non-section children need not carry it. That prefix-scoped y-rule
 *      is `validateSectionOrdering` below — the single home of #117's check now.
 *
 *   B. FRAME dump — the `shapes.dump` file, read by `dna shapes`.
 *      A JSON OBJECT with a `frames` array; each frame carries `children`; the shape
 *      signature recurses `node.type` + `node.children`:
 *        { frames: [ { name?: string, children?: Node[] }, ... ] }
 *        Node = { type: string, children?: Node[], ...optional values }
 *      Every recursed node must have a string `type` — `signature()` is `node.type + …`,
 *      so a missing `type` fabricates an `"undefined[…]"` signature (see the design law:
 *      structured data entering an artifact is validated well-formed first). `children`,
 *      when present, must be an array.
 *
 * ── Tri-state: absence ≠ malformation ────────────────────────────────────────────────
 * This module ONLY validates a dump that is present and parsed. An ABSENT dump is a
 * DIFFERENT state (the tri-state middle) and stays each consumer's existing honest no-op
 * / "run the extractor first" — the consumers guard existence BEFORE calling in here. A
 * malformed dump is a hard error (`✗`, non-zero, names the file + the exact node/field),
 * never a silent skip and never a green tick over a partial scan. An EMPTY-but-valid dump
 * (e.g. `[]`) is neither absent nor malformed — it validates and flows through honestly.
 *
 * ── Forward-compatibility: OPTIONAL per-node value fields ────────────────────────────
 * A Figma MCP node actually carries far more than structure — fills (hex), cornerRadius,
 * typography (fontSize), spacing. Today extract-sections.js throws these away and every
 * consumer here is structure-only, which is exactly why a colour/radius VALUE changing in
 * a frame is invisible to dna. A future token-value diff (`dna figma diff`, a SEPARATE
 * issue — deliberately NOT implemented here) will need those values from this same
 * pipeline. So the schema RECOGNIZES them now, ahead of any consumer:
 *
 *   fills?         — array of paint objects, or a string (hex), matching Figma's node shape
 *   cornerRadius?  — number
 *   fontSize?      — number
 *   spacing?       — number (itemSpacing / gap)
 *
 * These are strictly OPTIONAL. When ABSENT nothing changes — the structure-only consumers
 * behave exactly as before. When PRESENT they are type-checked (so the future diff can
 * trust them per the design law) and then IGNORED by the current consumers — a
 * present-but-unused value field must never turn a valid dump into an error. This is the
 * whole reason the schema is defined now: so that future diff needs a new CONSUMER, not a
 * schema rewrite. New optional value fields can be added here later without touching any
 * current consumer, precisely because unknown extra fields are allowed (dumps are open).
 */

/** Human-readable type label for an error message (`array`/`null`/`object`/…). */
const typeName = (v) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v)

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/**
 * A schema violation. Carries the offending file, a machine reason, and the list of
 * concrete problems (each `{ path, message }`). Generalizes #117's `invalid-frame-data`:
 *   - `invalid-dump-shape`  — the top-level container is the wrong kind entirely
 *     (not an array / not an object-with-frames).
 *   - `invalid-frame-data`  — the container is right but one or more nodes/fields are
 *     malformed (the reason #117 established; reused verbatim so its fixtures still hold).
 * Consumers format this with `reportDumpError` so every dump error reads identically.
 */
export class DumpSchemaError extends Error {
  constructor({ file, reason, problems }) {
    super(`${reason}: ${problems.length} problem(s) in ${file}`)
    this.name = 'DumpSchemaError'
    this.file = file
    this.reason = reason
    this.problems = problems
  }
}

/**
 * Type-check the OPTIONAL forward-compat value fields when present. Absent → no-op (the
 * common, current case). Present-but-wrong-type → a problem, so the future token diff can
 * trust the field. Present-and-well-typed → silently accepted and ignored by today's
 * consumers. See the module header for why these exist ahead of any consumer.
 */
function collectOptionalValueProblems(node, nodePath, problems) {
  if ('cornerRadius' in node && typeof node.cornerRadius !== 'number')
    problems.push({ path: nodePath, message: `optional 'cornerRadius' must be a number when present (got ${typeName(node.cornerRadius)})` })
  if ('fontSize' in node && typeof node.fontSize !== 'number')
    problems.push({ path: nodePath, message: `optional 'fontSize' must be a number when present (got ${typeName(node.fontSize)})` })
  if ('spacing' in node && typeof node.spacing !== 'number')
    problems.push({ path: nodePath, message: `optional 'spacing' must be a number when present (got ${typeName(node.spacing)})` })
  if ('fills' in node && !(Array.isArray(node.fills) || typeof node.fills === 'string'))
    problems.push({ path: nodePath, message: `optional 'fills' must be an array or string when present (got ${typeName(node.fills)})` })
}

/**
 * Validate a SECTION dump (shape A) — the array of a frame's direct children read by
 * gen-manifest. Enforces: top-level is an array; every element is a node object with a
 * string `name`; any present optional value fields are well-typed. Does NOT check `y`
 * here — that is prefix-scoped and lives in `validateSectionOrdering` (below), called
 * after the caller has filtered to the section children. Returns `data` on success;
 * throws `DumpSchemaError` otherwise.
 */
export function validateSectionDump(data, { file }) {
  if (!Array.isArray(data)) {
    throw new DumpSchemaError({
      file,
      reason: 'invalid-dump-shape',
      problems: [{ path: '(root)', message: `expected a JSON array of frame children, got ${typeName(data)}` }],
    })
  }
  const problems = []
  data.forEach((node, i) => {
    const p = `[${i}]`
    if (!isPlainObject(node)) { problems.push({ path: p, message: `expected a node object, got ${typeName(node)}` }); return }
    if (typeof node.name !== 'string') problems.push({ path: p, message: `missing/non-string 'name' (got ${typeName(node.name)})` })
    collectOptionalValueProblems(node, p, problems)
  })
  if (problems.length) throw new DumpSchemaError({ file, reason: 'invalid-frame-data', problems })
  return data
}

/**
 * Validate the ORDERING signal on section children — the single home of #117's y-check,
 * now expressed through the shared schema instead of an inline parallel check in
 * manifest.mjs. `candidates` is the prefix-matched subset (the actual sections); each
 * must carry a numeric, non-NaN `y` or ordering cannot be trusted. Throws
 * `DumpSchemaError` (`invalid-frame-data`) naming each bad child, else returns
 * `candidates`.
 */
export function validateSectionOrdering(candidates, { file }) {
  const problems = []
  for (const c of candidates) {
    if (typeof c.y !== 'number' || Number.isNaN(c.y))
      problems.push({ path: c.name ?? '(unnamed)', message: `missing/non-numeric 'y' (got ${JSON.stringify(c.y)}) — ordering cannot be trusted` })
  }
  if (problems.length) throw new DumpSchemaError({ file, reason: 'invalid-frame-data', problems })
  return candidates
}

/** Recursively validate a node subtree: every node is an object with a string `type`,
 *  `children` (when present) is an array, optional value fields are well-typed. Collects
 *  problems with dotted/indexed paths (`frames[2].children[0].children[3]`). */
function collectNodeTreeProblems(children, basePath, problems) {
  if (children == null) return
  if (!Array.isArray(children)) {
    problems.push({ path: basePath, message: `'children' must be an array when present (got ${typeName(children)})` })
    return
  }
  children.forEach((node, i) => {
    const p = `${basePath}[${i}]`
    if (!isPlainObject(node)) { problems.push({ path: p, message: `expected a node object, got ${typeName(node)}` }); return }
    if (typeof node.type !== 'string')
      problems.push({ path: p, message: `missing/non-string 'type' (got ${typeName(node.type)}) — the shape signature depends on it` })
    collectOptionalValueProblems(node, p, problems)
    collectNodeTreeProblems(node.children, `${p}.children`, problems)
  })
}

/**
 * Validate a FRAME dump (shape B) — the object-with-`frames` read by `dna shapes`.
 * Enforces: top-level is an object with a `frames` array; each frame is an object with an
 * optional string `name` and optional array `children`; every recursed node has a string
 * `type` and (when present) an array `children`; optional value fields are well-typed.
 * Returns `data` on success; throws `DumpSchemaError` otherwise.
 */
export function validateFrameDump(data, { file }) {
  if (!isPlainObject(data)) {
    throw new DumpSchemaError({
      file,
      reason: 'invalid-dump-shape',
      problems: [{ path: '(root)', message: `expected an object with a 'frames' array, got ${typeName(data)}` }],
    })
  }
  if (!Array.isArray(data.frames)) {
    throw new DumpSchemaError({
      file,
      reason: 'invalid-dump-shape',
      problems: [{ path: 'frames', message: `expected a 'frames' array, got ${typeName(data.frames)}` }],
    })
  }
  const problems = []
  data.frames.forEach((frame, i) => {
    const fp = `frames[${i}]`
    if (!isPlainObject(frame)) { problems.push({ path: fp, message: `expected a frame object, got ${typeName(frame)}` }); return }
    if ('name' in frame && typeof frame.name !== 'string')
      problems.push({ path: fp, message: `'name' must be a string when present (got ${typeName(frame.name)})` })
    collectNodeTreeProblems(frame.children, `${fp}.children`, problems)
  })
  if (problems.length) throw new DumpSchemaError({ file, reason: 'invalid-frame-data', problems })
  return data
}

/**
 * Format a `DumpSchemaError` into console lines, prefixed with the screen/command label,
 * so every dump violation across all three consumers reads identically. Names the reason,
 * the file, and each concrete problem. `label` is the screen name (gen-manifest) or a
 * command tag (`shapes`).
 */
export function reportDumpError(err, { label, relFile }) {
  const lines = [`✗ ${label}: ${err.reason} — ${err.problems.length} problem(s) in ${relFile}:`]
  for (const p of err.problems) lines.push(`    ${p.path}: ${p.message}`)
  return lines
}
