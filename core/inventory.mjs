/**
 * dna inventory — emit the current component inventory: name · props · one-line
 * "use when" · file path.
 *
 * For components the failure mode is IGNORANCE, not defiance: an agent writes an
 * off-palette hex knowing tokens exist, but rebuilds a Card because it never looked.
 * Detection can't fix that; information can. This is designed to be read by an agent at
 * session start: compact, stable ordering (alphabetical), `--json` for machines.
 *
 * Source of truth is the CODE, parsed fresh on every run (a hand-maintained list would
 * drift): exported capitalized bindings from the configured dirs, props from the
 * destructured parameter, "use when" from the export's JSDoc (else the file header).
 * Which files, and what counts as a component or a re-export, is `readLibrary`
 * (core/library.mjs) — the one reading `dna similar` uses too (#331). Every exported
 * capitalised binding is listed (`kind: 'component' | 're-export'`) or named in the skip
 * report. Config: `inventory: { dirs: [...] }` in the lint config. Needs a usable
 * `typescript`; without it (or without config) it says so and lists nothing —
 * never a fabricated inventory.
 */
import { withReadGuard, escapeName } from './safe-read.mjs'
import { loadConfig, ConfigNotFoundError, ConfigInvalidError } from './lint.mjs'
import { activeTypescript, withProjectTypescript, logTypescriptNote } from './ts-capability.mjs'
import { withParseCache } from './parse-cache.mjs'
import { readLibrary, NOT_A_COMPONENT } from './library.mjs'
import { dnaLog } from './output.mjs'

// Absent OR present-but-API-incompatible (see ts-capability.mjs) → reported below.
// Issue #330 — the typescript of the running command (`activeTypescript()`), looked up
// for its root by `runInventory`; nothing is loaded at module evaluation.

// Same `{ count, byReason, files }` / null shape #105/#107's skip reports use elsewhere
// (core/lint.mjs's coverageSkips, core/start.mjs's skippedResult) — null when nothing was
// skipped, so a clean run's return shape is unchanged from before this fix. #331 — a skip
// that concerns one export of a file (not the whole file) also carries that export's `name`.
function skippedResult(skips) {
  if (!skips.length) return null
  const byReason = {}
  for (const s of skips) byReason[s.reason] = (byReason[s.reason] || 0) + 1
  return { count: skips.length, byReason, files: skips.map((s) => ({ file: s.file, reason: s.reason, detail: s.detail, ...(s.name ? { name: s.name } : {}) })) }
}

/** How many exports that are no components one line names. */
const OTHERS_SHOWN = 5

/** What the props column says for an entry: its props, or (#331) what it re-exports. */
function propsColumn(it) {
  if (it.kind === 're-export') {
    // #331 review — a relative re-export whose file is not read says why
    const target = it.target === 'outside' ? ` — ${it.targetPath}, outside inventory.dirs; not read`
      : it.target === 'missing' ? ' — no such file'
        : it.target === 'not-read' ? ' — that file is not read (see skipped)'
          : it.resolvesTo ? ` — ${it.resolvesTo}` : ''
    return `(re-export of ${it.sourceName ? `${it.sourceName} from ${it.source}` : it.source}${target})`
  }
  return it.props.length ? '{' + it.props.join(', ') + '}' : '—'
}
/** `dna inventory` for `root`, with the project's typescript (issue #330: async since then). */
export async function runInventory(opts = {}) {
  const used = { note: null }
  const result = await withParseCache(() => withProjectTypescript(opts.root ?? process.cwd(), () => withReadGuard(opts.root ?? process.cwd(), () => inventoryIn(opts, used))))
  // #330 — the project's own typescript could not be used and dna's was: on the result too
  return used.note && result && typeof result === 'object' ? { ...result, typescriptNote: used.note } : result
}

function inventoryIn({ root = process.cwd(), configPath, json = false } = {}, used = {}) {
  // #225 — an explicit `--config` path that doesn't exist fails loudly and by name, the
  // same as `dna check`/`dna doctor` (`ConfigNotFoundError`, core/lint.mjs), instead of
  // throwing uncaught out of this function.
  let cfg
  try {
    cfg = loadConfig(root, configPath)
  } catch (e) {
    if (e instanceof ConfigNotFoundError) {
      const message = e.message // #399: the default path's directory has its own wording
      console.error(`✗ ${message}`)
      return { code: 1, status: 'error', count: 0, components: [], message }
    }
    if (e instanceof ConfigInvalidError) { // #356
      const message = `${e.message} — nothing was listed`
      console.error(`✗ ${message}`)
      return { code: 1, status: 'error', count: 0, components: [], message }
    }
    throw e
  }
  const dirs = cfg?.inventory?.dirs
  if (!dirs?.length) { const message = 'inventory — nothing to list (no inventory.dirs configured in lint config)'; dnaLog(json ? JSON.stringify({ status: 'no-op', reason: 'no-inventory-dirs', count: 0, components: [], skipped: null, message }, null, 2) : message); return { code: 0, status: 'no-op', reason: 'no-inventory-dirs', count: 0, components: [], message } }
  // #330 — the one reason (core/ts-capability.mjs) every command gives, with what to install
  // #524 — under --json the no-op is still one JSON document (`reason` says which), never plain text
  if (!activeTypescript().ts) { const message = `inventory — nothing to list (${activeTypescript().reason})`; dnaLog(json ? JSON.stringify({ status: 'no-op', reason: 'typescript-unavailable', count: 0, components: [], skipped: null, message }, null, 2) : message); return { code: 0, status: 'no-op', reason: 'typescript-unavailable', count: 0, components: [], message } }
  // #330 — said, never a silent switch (the same line `dna check` and `dna start` print); in
  // --json it is a key of the printed object instead, so the output stays one JSON document
  used.note = activeTypescript().note
  if (!json) logTypescriptNote(activeTypescript(), dnaLog)
  // Issue #111 (fabrication class, bug 2) — a file the reader rejects (real syntax errors
  // via `parseDiagnostics`, or a reserved-word prop name as a second parser-recovery
  // signal) must be NAMED as skipped, not just silently dropped with zero trace — the same
  // disclosure standard #105/#107/#109 established elsewhere in this package. #331 — so is
  // an export that is not listed, a file past the depth guard, and a dirs entry that reads
  // nothing (`missingDirs`). One reader for inventory and similar (core/library.mjs).
  const library = readLibrary(root, dirs)
  const items = [...library.entries]
  const skips = library.skips
  const missingDirs = library.missingDirs.map(({ dir, problem }) => ({ dir, problem }))
  const missingExtra = missingDirs.length ? { missingDirs } : {}
  items.sort((a, b) => a.name.localeCompare(b.name))
  const skipped = skippedResult(skips)
  const status = items.length ? 'report' : 'no-op'
  const logSkips = () => {
    for (const s of skips) if (s.reason !== NOT_A_COMPONENT) dnaLog(`  ⚠ skipped: ${s.file} — ${s.detail}`)
    // #3: a schema, a context, a store: what it is is known, so one line names them, and --json lists each
    const others = skips.filter((s) => s.reason === NOT_A_COMPONENT)
    if (others.length) dnaLog(`  ℹ ${others.length} exported value(s) not listed, not components (schemas, contexts, stores, class variants, themes): ${others.slice(0, OTHERS_SHOWN).map((s) => `${escapeName(s.name)} (${escapeName(s.file)})`).join(', ')}${others.length > OTHERS_SHOWN ? `, and ${others.length - OTHERS_SHOWN} more: \`dna inventory --json\` lists each` : ''}`)
    for (const p of library.missingDirs) dnaLog(`  ⚠ ${p.message}`)
  }
  // count/components are returned alongside status/code on every branch (not just the
  // --json print path) so a library caller (the MCP server) gets the same structured
  // data without re-parsing stdout.
  if (json) { dnaLog(JSON.stringify({ status, count: items.length, components: items, skipped, ...missingExtra, ...(used.note ? { typescriptNote: used.note } : {}) }, null, 2)); return { code: 0, status, count: items.length, components: items, skipped, ...missingExtra } }
  if (!items.length) {
    const message = 'inventory — nothing to list (configured dirs contain no exported components)'
    dnaLog(message)
    logSkips()
    return { code: 0, status, count: 0, components: [], message, skipped, ...missingExtra }
  }
  dnaLog(`\ninventory — ${items.length} component(s). Check here BEFORE building anything new.\n`)
  // Issue #167 — when several exports in the same file share the file-header fallback,
  // print that shared header once per file (the first time it's encountered) rather
  // than repeating it for every export that fell back to it; each such export is
  // instead marked as having no description of its own.
  const shownFileHeader = new Set()
  for (const it of items) {
    dnaLog(`  ${it.name.padEnd(18)} ${propsColumn(it)}`)
    if (it.descriptionSource === 'own') {
      dnaLog(`  ${''.padEnd(18)} ${it.useWhen}  ·  ${it.path}`)
    } else if (it.descriptionSource === 'file') {
      if (!shownFileHeader.has(it.path)) {
        shownFileHeader.add(it.path)
        dnaLog(`  ${''.padEnd(18)} (no description — file header: ${it.useWhen})  ·  ${it.path}`)
      } else {
        dnaLog(`  ${''.padEnd(18)} (no description — see file header above)  ·  ${it.path}`)
      }
    } else {
      dnaLog(`  ${''.padEnd(18)} (no description)  ·  ${it.path}`)
    }
  }
  logSkips()
  return { code: 0, status, count: items.length, components: items, skipped, ...missingExtra }
}
