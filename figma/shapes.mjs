/**
 * Shape extractor — derive the COMPONENT SET from design frames, the same way the token
 * audit derived the palette: extract, don't guess.
 *
 * For every node subtree in a committed frame dump, compute a shape signature:
 * element types + nesting structure, with text content, data values, and absolute
 * positions discarded (two cards with different addresses are the same shape), and
 * consecutive runs of identical children collapsed (a 3-pill row and a 4-pill row are
 * the same shape — the repeated child is the component, the run length is layout).
 *
 * Group by signature; rank by DISTRIBUTION ACROSS FRAMES first, then count — the same
 * rule as the token extractor. A shape 40× inside one frame is that frame's layout; a
 * shape 4× across 5 frames is a component. The rule of three (configurable) splits the
 * report into "propose" and "leave inline" — premature abstraction is a real cost, so
 * near-misses are named explicitly, never silently promoted.
 *
 * Reads a committed dump (like gen-manifest) — no live design-tool access, no network,
 * no credentials. All names in the output come from the dump, never from this code.
 */
import fs from 'node:fs'
import path from 'node:path'
import { validateFrameDump, DumpSchemaError, reportDumpError } from './dump-schema.mjs'
import { loadManifestConfig, ConfigInvalidError } from './manifest.mjs'

// ── signature: structure only ────────────────────────────────────────────────
function signature(node) {
  const kids = (node.children || []).map(signature)
  if (!kids.length) return node.type
  const collapsed = []
  for (const k of kids) {
    const last = collapsed[collapsed.length - 1]
    if (last && last.sig === k) last.n++
    else collapsed.push({ sig: k, n: 1 })
  }
  return node.type + '[' + collapsed.map((c) => (c.n > 1 ? c.sig + '+' : c.sig)).join(',') + ']'
}
const nodeCount = (n) => 1 + (n.children || []).reduce((a, c) => a + nodeCount(c), 0)
const hasText = (n) => n.type === 'text' || (n.children || []).some(hasText)

export function extractShapes({ root = process.cwd(), configPath } = {}) {
  const ROOT = root
  let cfg
  try { cfg = loadManifestConfig(ROOT, configPath) } catch (e) {
    if (!(e instanceof ConfigInvalidError)) throw e
    // #398 — a named error, not a SyntaxError stack; `runShapes` exits 1
    return { configError: `${e.message} — shapes did not run` }
  }
  const sh = cfg?.shapes
  if (!sh?.dump) return { error: 'no shapes.dump configured in manifest config', reason: 'no-dump-configured' }
  const dumpPath = path.resolve(ROOT, sh.dump)
  if (!fs.existsSync(dumpPath)) return { error: `dump not found: ${sh.dump}`, reason: 'dump-not-found' }
  // Schema-validate the committed dump BEFORE recursing structure out of it (#145). An
  // ABSENT dump was already handled above as the honest no-op (`dump not found`, exit 2 since #500)
  // — the tri-state middle. A PRESENT-but-malformed dump (not an object-with-frames, a
  // node missing its `type`, a non-array `children`) is a HARD error, surfaced as
  // `schemaError` so `runShapes` exits non-zero and names the bad node — never a silent
  // partial/empty shape scan that reads as success.
  const relDump = path.relative(ROOT, dumpPath)
  let dump
  try {
    dump = validateFrameDump(JSON.parse(fs.readFileSync(dumpPath, 'utf8')), { file: relDump })
  } catch (e) {
    if (e instanceof DumpSchemaError) return { schemaError: e, relFile: relDump }
    throw e
  }
  const { frames } = dump
  const exclude = new Set(sh.excludeFrames || [])
  const minOcc = sh.minOccurrences ?? 3
  const minFrames = sh.minFrames ?? 2
  const minNodes = sh.minNodes ?? 3

  const groups = new Map() // sig → group
  const visit = (node, frameName, ancestors) => {
    const sig = signature(node)
    const nc = nodeCount(node)
    if (nc >= minNodes) {
      let g = groups.get(sig)
      if (!g) groups.set(sig, (g = { sig, count: 0, frames: new Set(), names: new Map(), widths: new Set(), heights: new Set(), text: false, nodes: nc, ancestorSets: [] }))
      g.count++
      g.frames.add(frameName)
      if (node.name) g.names.set(node.name, (g.names.get(node.name) || 0) + 1)
      if (node.w != null) g.widths.add(node.w)
      if (node.h != null) g.heights.add(node.h)
      g.text ||= hasText(node)
      g.ancestorSets.push(new Set(ancestors))
    }
    const next = nc >= minNodes ? [...ancestors, sig] : ancestors
    for (const c of node.children || []) visit(c, frameName, next)
  }
  for (const f of frames) {
    if (exclude.has(f.name)) continue
    for (const c of f.children || []) visit(c, f.name, []) // top-level frames are screens, not shapes
  }

  const enrich = (g) => {
    const topNames = [...g.names.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, c]) => `${n}×${c}`)
    const varies = []
    if (g.widths.size > 1) varies.push('width')
    if (g.heights.size > 1) varies.push('height')
    if (g.text) varies.push('text content')
    if (g.sig.includes('+')) varies.push('repeat count')
    if (g.names.size > 1) varies.push(`name (${g.names.size} distinct)`)
    return { sig: g.sig, count: g.count, frameCount: g.frames.size, frames: [...g.frames].sort(), topNames, varies, nodes: g.nodes }
  }
  const all = [...groups.values()]
  const proposedGroups = all.filter((g) => g.count >= minOcc && g.frames.size >= minFrames)
  // containment: a shape whose every occurrence sits inside one single proposed shape is
  // that component's internals, not its own component.
  const proposedSigs = new Set(proposedGroups.map((g) => g.sig))
  const subsumedBy = (g) => {
    let common = null
    for (const s of g.ancestorSets) {
      const inProposed = new Set([...s].filter((x) => proposedSigs.has(x)))
      common = common === null ? inProposed : new Set([...common].filter((x) => inProposed.has(x)))
      if (!common.size) return null
    }
    return common?.size ? [...common][0] : null
  }
  const proposed = [], internals = []
  for (const g of proposedGroups) {
    const parent = subsumedBy(g)
    ;(parent ? internals : proposed).push({ ...enrich(g), ...(parent ? { partOf: parent } : {}) })
  }
  const nearMiss = all
    .filter((g) => !(g.count >= minOcc && g.frames.size >= minFrames) && g.count >= 2 && g.nodes >= minNodes)
    .map(enrich)
  const bySpread = (a, b) => b.frameCount - a.frameCount || b.count - a.count
  proposed.sort(bySpread); internals.sort(bySpread); nearMiss.sort(bySpread)
  return { thresholds: { minOcc, minFrames, minNodes }, framesScanned: frames.filter((f) => !exclude.has(f.name)).length, proposed, internals, nearMiss: nearMiss.slice(0, sh.maxReport ?? 40) }
}

export function runShapes({ root = process.cwd(), configPath, json = false, allowEmpty = false } = {}) {
  const r = extractShapes({ root, configPath })
  // A malformed dump fails loud and non-zero (#145) — distinct from the honest no-op
  // skips (`r.error`, absent/unconfigured dump). #500 — those checked nothing: exit 2
  // (0 with --allow-empty, the exit contract in core/exit-contract.mjs), and with --json
  // they are a JSON document too, `{ status: 'skipped', reason, message }`, never plain text.
  if (r.schemaError) { for (const l of reportDumpError(r.schemaError, { label: 'shapes', relFile: r.relFile })) console.error(l); return 1 }
  if (r.configError) { console.error(`✗ ${r.configError}`); return 1 }
  if (r.error) {
    const code = allowEmpty ? 0 : 2
    const exitText = allowEmpty ? 'exit 0 (--allow-empty)' : 'exit 2 (pass --allow-empty to exit 0 when nothing is checked)'
    if (json) console.log(JSON.stringify({ status: 'skipped', reason: r.reason, message: `shapes — skipped (${r.error})`, exitCode: code }, null, 2))
    else console.log(`shapes — skipped (${r.error}) — ${exitText}`)
    return code
  }
  if (json) { console.log(JSON.stringify(r, null, 2)); return 0 }
  const line = (g, i) => {
    const name = g.topNames[0] ? g.topNames[0].replace(/×\d+$/, '') : '(unnamed)'
    console.log(`  ${String(i + 1).padStart(2)}. ${name.padEnd(26)} ${String(g.count).padStart(3)}× across ${String(g.frameCount).padStart(2)} frame(s) · ~${g.nodes} nodes${g.partOf ? ' · part of a proposed component' : ''}`)
    console.log(`      varies: ${g.varies.join(', ') || '—'}   names: ${g.topNames.join(' · ')}`)
    console.log(`      frames: ${g.frames.slice(0, 6).join(' · ')}${g.frames.length > 6 ? ` · +${g.frames.length - 6} more` : ''}`)
  }
  console.log(`\nshapes — ${r.framesScanned} frame(s) scanned · propose ≥${r.thresholds.minOcc}× across ≥${r.thresholds.minFrames} frames\n`)
  console.log(`PROPOSED COMPONENTS (${r.proposed.length}):`)
  r.proposed.forEach(line)
  console.log(`\nINTERNALS of proposed components (${r.internals.length}) — build as part of the parent, not standalone:`)
  r.internals.forEach(line)
  console.log(`\nLEAVE INLINE — near-misses, explicitly not proposed (${r.nearMiss.length}):`)
  r.nearMiss.forEach(line)
  return 0
}
