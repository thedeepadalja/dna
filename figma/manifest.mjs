/**
 * Structural manifests — design-source population.
 *
 * gen: derive a screen's manifest (ordered content sections) from its design frame.
 * The source of truth is the frame's `<sectionPrefix>*` children in y-order, dumped to
 * `<cacheDir>/<screen>.figma.json` by the extractor (see extract-sections.js — run via a
 * Figma MCP session; this package NEVER talks to the network or reads credentials).
 * This module hardcodes NO section names — rename a frame, re-dump, re-run, and the
 * manifest moves.
 *
 * check: gate the built page against the manifest. STRUCTURAL only, by design:
 *   - manifest section missing from the page, or out of order → ERROR
 *   - page section not in the manifest (closed-world)         → warn (additions are
 *     usually intentional; omissions almost never are)
 * Density, hierarchy, and "does it feel right" are deliberately NOT here — a manifest
 * gating on feel produces false positives and gets disabled. The built side is read from
 * `data-section="…"` markers in source order — the page's own declaration. This is
 * deliberately based on the page's SOURCE declaration order, not rendered output — do
 * NOT wire this into render/rendered.mjs's Puppeteer/headless-Chrome infrastructure,
 * that's a separate, unrelated module for visual/style conformance (see issue #117's
 * correction comment).
 *
 * Issue #117 (fabrication, bug 1): `builtSections` used to regex-scan the raw page
 * source text for `data-section="…"`, with no awareness of JS/JSX comments — a
 * commented-out, dead marker (`{/* <div data-section="footer"> *\/}`) was harvested as
 * if it were live structure. Fixed by parsing the page with the TypeScript compiler
 * (same infrastructure as core/reader-jsts.mjs/core/inventory.mjs/core/similar.mjs) and
 * walking real JSX attribute AST nodes named `data-section` — a comment's text never
 * becomes a real JSX attribute node, so this structurally excludes comments with no
 * comment-stripping heuristic needed. Since this now goes through a real TS parse, the
 * same `parseDiagnostics` check used in #105/#111/#118 applies — a page that fails to
 * parse is reported with a `parse-error` reason, not silently treated as having zero
 * sections. Reuses `JsTsParseError` from core/reader-jsts.mjs rather than a new type.
 */
import fs from 'node:fs'
import path from 'node:path'
import { sortByProjectPath } from '../core/path-order.mjs'
import { activeTypescript, withProjectTypescript } from '../core/ts-capability.mjs'
import { parsedSourceFile, withParseCache } from '../core/parse-cache.mjs'
import { JsTsParseError } from '../core/resolvers.mjs'
import { validateSectionDump, validateSectionOrdering, DumpSchemaError, reportDumpError } from './dump-schema.mjs'
import { dnaLog } from '../core/output.mjs'
import { parseJsonText } from '../core/json-text.mjs'
import { parseConfigText, ConfigInvalidError } from '../core/lint.mjs'
import { insideRoot, locationText } from '../core/inside-root.mjs'
import { figmaDumpLinkProblem } from '../core/dna-state.mjs'
import { makeDirFor, writeFileSafe } from '../core/safe-write.mjs'
export { figmaDumpLinkProblem } // (figma diff reads the same check through here: it imports nothing from core/)
// (#356 — re-exported: figma/diff.mjs is hermetic and imports only its sibling modules)
export { parseJsonText, ConfigInvalidError }

// Absent OR present-but-API-incompatible (see ts-capability.mjs) → reported via
// `runCheckManifest`'s `tsUnavailableReason` branch below, same degrade-cleanly
// contract as every other JS/TS-aware module in this package. Issue #330 — the
// typescript of the running command (`activeTypescript()`), looked up for its root by
// `runCheckManifest`; nothing is loaded at module evaluation.

/** Issue #398 — the parsed manifest config (`null` when the file does not exist). The one
 *  read every reader of `manifest.config.json` goes through (`gen-manifest`,
 *  `check:manifest`, `figma diff`, `shapes`): a file that is not valid JSON, or whose top
 *  level is not an object, throws `ConfigInvalidError` naming the file, the line and column
 *  and the reason (the form #356 gives `ds-lint.config.json`), never a raw `SyntaxError`.
 *  Each caller catches it and says what did not run. */
export const loadManifestConfig = (ROOT, configPath = 'manifest.config.json') => {
  const p = path.resolve(ROOT, configPath)
  return fs.existsSync(p) ? parseConfigText(fs.readFileSync(p, 'utf8'), configPath) : null
}

/** Real JSX `data-section="…"` attribute nodes, in tree (source) order. Throws
 *  `JsTsParseError` if the file fails to parse — same signal/type as
 *  core/reader-jsts.mjs's `readJsTs`, core/inventory.mjs's `scanFile`, and
 *  core/similar.mjs's `parse`. */
function builtSections(file, src) {
  const { ts } = activeTypescript()
  const sf = parsedSourceFile(ts, file, src, ts.ScriptKind.TSX) // #521: parsed once per run
  const diags = sf.parseDiagnostics
  if (Array.isArray(diags) && diags.length) {
    const first = diags[0]
    const firstMessage = typeof first.messageText === 'string' ? first.messageText : first.messageText?.messageText ?? 'syntax error'
    throw new JsTsParseError(file, diags.length, firstMessage)
  }
  const out = []
  const visit = (node) => {
    if (ts.isJsxAttribute(node) && node.name.getText(sf) === 'data-section' && node.initializer && ts.isStringLiteral(node.initializer)) {
      out.push(node.initializer.text)
    }
    node.forEachChild(visit)
  }
  visit(sf)
  return out
}

/** Frame-dump name → section slug: strip the prefix, normalize to kebab-case.
 *  Hoisted to module scope (was a `runGenManifest`-local closure) so the ONE
 *  section-slug rule is shared by every consumer — `gen-manifest` and `figma diff`
 *  (#146) — rather than each package reimplementing it. */
const toSection = (name, prefix) => name.slice(prefix.length).trim().toLowerCase().replace(/\s+/g, '-')

/**
 * The single home of the structural section-extraction rule (prefix filter + y-order),
 * shared by `gen-manifest` and `figma diff` (#146) so neither reimplements it. Takes a
 * PARSED dump (`JSON.parse` output) and returns the ordered list of section slugs.
 *
 * Schema-validates the dump through #145's shared validator BEFORE reading any structure
 * out of it: `validateSectionDump` guarantees an array of node objects each with a string
 * `name` (so `.filter`/`.startsWith` cannot throw or silently mis-filter), and
 * `validateSectionOrdering` (the single home of #117's y-check) guarantees every
 * prefix-matched child carries a numeric `y` before it is used as the sort key. A
 * malformed dump throws `DumpSchemaError` naming the file + the bad node — the caller
 * decides how to surface it (both callers use `reportDumpError`), so a wrong-shape or
 * truncated dump fails loud, never a silent partial/empty result read as success.
 */
export function extractSections(dumpData, { prefix, file }) {
  const children = validateSectionDump(dumpData, { file })
  const candidates = children.filter((c) => c.name.startsWith(prefix))
  validateSectionOrdering(candidates, { file })
  return candidates.sort((a, b) => a.y - b.y).map((c) => toSection(c.name, prefix))
}

/** What a JSON value is, in a few words (for "got …" in a named config error). */
const kindOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'a list' : typeof v === 'string' ? 'a string' : typeof v === 'number' ? 'a number' : typeof v === 'boolean' ? 'a boolean' : 'an object')

/** Issue #398 — `screens` is an object of `{ name: { figma, page } }` entries. Returns the
 *  problem as a sentence (the config file name is the caller's to add), or `null`. An absent
 *  `screens` is not a problem here: each caller says "no screens configured" itself. */
export function screensProblem(screens) {
  if (screens === undefined) return null
  if (screens === null || typeof screens !== 'object' || Array.isArray(screens)) return `"screens" must be an object mapping each screen name to { "figma": …, "page": … } (got ${kindOf(screens)})`
  for (const [name, s] of Object.entries(screens)) {
    if (s === null || typeof s !== 'object' || Array.isArray(s)) return `screen "${name}" must be an object of the form { "figma": …, "page": … } (got ${kindOf(s)})`
  }
  return null
}

/** Issue #398 — what is wrong with a parsed `manifests/<screen>.json` that `check:manifest` needs
 *  (`page`: a path string; `sections`: a list of strings), as a sentence, or `null`. `gen-manifest`
 *  writes a manifest with no `page` for a screen that has none. */
export function manifestShapeProblem(m) {
  if (m.page === undefined) return '"page" is missing'
  if (typeof m.page !== 'string' || !m.page.trim()) return `"page" must be a path string (got ${typeof m.page === 'string' ? 'an empty string' : kindOf(m.page)})`
  if (m.sections === undefined) return '"sections" is missing'
  if (!Array.isArray(m.sections)) return `"sections" must be a list of strings (got ${kindOf(m.sections)})`
  const bad = m.sections.findIndex((x) => typeof x !== 'string')
  if (bad !== -1) return `"sections[${bad}]" must be a string (got ${kindOf(m.sections[bad])})`
  return null
}

/** #422 — why a `*.json` in the manifest dir is not a manifest file (`null` when it is a regular file). */
function notAFileProblem(abs, rel) {
  let st
  try { st = fs.statSync(abs) } catch (e) { return e.code === 'ENOENT' ? `${rel} is a link to nothing, not a manifest` : `${rel} cannot be read (${e.code || 'error'}), not a manifest` }
  if (st.isFile()) return null
  let link = false
  try { link = fs.lstatSync(abs).isSymbolicLink() } catch { /* stat worked */ }
  const what = st.isDirectory() ? 'a directory' : st.isFIFO() ? 'a named pipe' : 'something that is not a regular file'
  return `${rel} is ${link ? `a link to ${what}` : what}, not a manifest`
}

/** Issue #498 — why `name` cannot be a screen's file name (`<name>.json`, `<name>.figma.json`), as
 *  the rest of the sentence after the name, or `null`. A name holding a separator (`/`, `\\`) or
 *  naming `.`/`..` is a path, not a file name, so it could place the file outside the manifest
 *  directory (or, with `..`, outside the project). */
export function screenNameProblem(name) {
  if (name === '' || name === '.' || name === '..') return 'is not a usable file name'
  if (/[\\/\0]/.test(name)) return 'holds a path separator or a NUL character'
  return null
}

export function runGenManifest({ root = process.cwd(), screen, configPath = 'manifest.config.json' } = {}) {
  const ROOT = root
  let cfg
  try { cfg = loadManifestConfig(ROOT, configPath) } catch (e) {
    if (!(e instanceof ConfigInvalidError)) throw e
    // #398 — one named line, not a SyntaxError stack
    console.error(`✗ ${e.message} — gen-manifest did not run; no manifest was written`)
    return 1
  }
  if (!cfg) { dnaLog('gen-manifest — nothing to generate (no manifest config)'); return 0 }
  const problem = screensProblem(cfg.screens)
  if (problem) { console.error(`✗ ${configPath} — ${problem} — gen-manifest did not run; no manifest was written`); return 1 }
  if (cfg.screens === undefined) {
    if (screen) { console.error(`unknown screen '${screen}' (no screens configured in ${configPath})`); return 1 }
    dnaLog('gen-manifest — nothing to generate (no screens configured)'); return 0
  }
  const prefix = cfg.sectionPrefix || 'Sec-'
  const cacheDir = cfg.cacheDir || '.dna/figma'
  const manifestDir = cfg.manifestDir || 'manifests'
  if (screen && !Object.hasOwn(cfg.screens, screen)) { console.error(`unknown screen '${screen}'`); return 1 }
  const screens = screen ? { [screen]: cfg.screens[screen] } : cfg.screens
  // #498 — every manifest is written under the project: the directory, and each screen's file name
  // (a name is one file name, never a path), checked before the first one is written
  const outDir = path.resolve(ROOT, manifestDir)
  if (!insideRoot(ROOT, outDir)) {
    const which = cfg.manifestDir ? `${configPath}: "manifestDir": ${JSON.stringify(manifestDir)}` : `${configPath}: the default manifestDir ${JSON.stringify(manifestDir)}`
    console.error(`✗ ${which} resolves to ${locationText(ROOT, outDir)}, outside the project — gen-manifest did not run; no manifest was written (use a directory inside the project${cfg.manifestDir ? '' : ', or set "manifestDir"'})`)
    return 1
  }
  for (const name of Object.keys(screens)) {
    const bad = screenNameProblem(name)
    if (bad) { console.error(`✗ ${configPath}: screen ${JSON.stringify(name)} ${bad} — gen-manifest did not run; no manifest was written (a screen name is used as a file name: rename it)`); return 1 }
  }

  let wrote = 0
  for (const [name, s] of Object.entries(screens)) {
    const cachePath = path.resolve(ROOT, cacheDir, `${name}.figma.json`) // #498: an absolute cacheDir is honoured
    const linkIssue = figmaDumpLinkProblem(ROOT, cfg, name) // #523: the default cache directory is not read through a link leading outside
    if (linkIssue) { console.error(`✗ ${name}: ${linkIssue} — gen-manifest did not run for it; nothing was read through it`); return 1 }
    if (!fs.existsSync(cachePath)) { console.error(`✗ ${name}: no design dump at ${path.relative(ROOT, cachePath)} — run the extractor first`); return 1 }
    const relCache = path.relative(ROOT, cachePath)
    // Section extraction (schema-validate → prefix filter → y-order) is the shared
    // `extractSections` helper — the SAME code path `figma diff` uses (#146), so the two
    // can never drift. A malformed dump throws `DumpSchemaError` and is reported here.
    let sections
    try {
      sections = extractSections(JSON.parse(fs.readFileSync(cachePath, 'utf8')), { prefix, file: relCache })
    } catch (e) {
      if (e instanceof DumpSchemaError) { for (const l of reportDumpError(e, { label: name, relFile: relCache })) console.error(l); return 1 }
      throw e
    }
    const manifest = { screen: name, figma: s.figma, page: s.page, sections }
    const out = path.join(outDir, `${name}.json`)
    // #653 — contained in the repository: a manifest file that is a link leading out of it is named, not written through
    try {
      makeDirFor(ROOT, out)
      writeFileSafe(ROOT, out, JSON.stringify(manifest, null, 2) + '\n')
    } catch (e) {
      if (e?.code !== 'EDNAUNSAFEWRITE') throw e
      console.error(`✗ ${name}: ${e.message} — gen-manifest stopped; manifests written before it are kept`)
      return 1
    }
    dnaLog(`✓ ${name}: [${sections.join(' · ')}] → ${path.relative(ROOT, out)}`)
    // #398 — written as before, but check:manifest cannot check a manifest with no usable page
    if (typeof s.page !== 'string' || !s.page.trim()) {
      const what = s.page === undefined ? 'without a page' : `with a "page" that is not a path string (got ${typeof s.page === 'string' ? 'an empty string' : kindOf(s.page)})`
      dnaLog(`⚠ ${name}: ${path.relative(ROOT, out)} written ${what} — check:manifest cannot check it until you ${s.page === undefined ? 'add' : 'fix'} "page" in ${configPath}`)
    }
    wrote++
  }
  dnaLog(`\n${wrote} manifest(s) generated.`)
  return 0
}

/** `check:manifest` for `root`, with the project's typescript (issue #330: async since then). */
export async function runCheckManifest(opts = {}) {
  return withParseCache(() => withProjectTypescript(opts.root ?? process.cwd(), () => checkManifestIn(opts)))
}

function checkManifestIn({ root = process.cwd(), screen, configPath = 'manifest.config.json' } = {}) {
  const ROOT = root
  let cfg
  try { cfg = loadManifestConfig(ROOT, configPath) } catch (e) {
    if (!(e instanceof ConfigInvalidError)) throw e
    // #398 — one named line, not a SyntaxError stack; `message` is for the MCP payload
    const message = `${e.message} — the manifest check did not run`
    console.error(`✗ check:manifest — ${message}`)
    return { code: 1, status: 'fail', reason: 'config-invalid', message }
  }
  if (!cfg) { dnaLog('check:manifest — nothing to check (no manifest config)'); return { code: 0, status: 'no-op', reason: 'no-config' } }
  const dir = path.join(ROOT, cfg.manifestDir || 'manifests')
  if (!fs.existsSync(dir)) { dnaLog('check:manifest — nothing to check (no manifests generated yet — run gen-manifest)'); return { code: 0, status: 'no-op', reason: 'no-manifest-dir' } }
  // #405 — the manifests in path order (core/path-order.mjs), so the lines are the same on every file system
  const files = sortByProjectPath(fs.readdirSync(dir)).filter((f) => f.endsWith('.json') && (!screen || f === `${screen}.json`))
  if (screen && !files.length) { console.error(`no manifest for '${screen}' in ${path.relative(ROOT, dir)}`); return { code: 1, status: 'fail', reason: 'screen-not-found' } }
  if (!files.length) { dnaLog('check:manifest — nothing to check (manifest dir exists but holds no manifests)'); return { code: 0, status: 'no-op', reason: 'no-manifests' } }
  // `builtSections` needs a real TS parse (see file header, issue #117) — degrade the
  // same way every other JS/TS-aware module in this package does when
  // `typescript` is absent/incompatible, rather than falling back to the old,
  // fabrication-prone regex scan.
  const { ts, reason: tsUnavailableReason } = activeTypescript()
  if (!ts) { dnaLog(`check:manifest — nothing to check (${tsUnavailableReason})`); return { code: 0, status: 'no-op', reason: 'typescript-unavailable' } }

  const skips = []
  const unreadable = [] // #398 — manifests that cannot be used (not valid JSON, no page, bad sections): named, not checked
  // #494 — the same, as data: `[{ file, reason, detail }]`, reason not-a-file | unreadable | invalid-json | invalid-shape
  const notReadFiles = []
  // #494 — this step's findings, built here where each is printed (never parsed back from the
  // printed lines): `{ rule, severity, file, line: null, value, source: 'manifest', kind, message }`
  const findings = []
  const finding = (rule, severity, file, value, kind) => findings.push({ rule, severity, file, line: null, value, source: 'manifest', kind, message: value })
  let errors = 0, warnings = 0
  for (const f of files) {
    let manifest
    const rel = path.relative(ROOT, path.join(dir, f)).split(path.sep).join('/')
    // #422 — a `*.json` that is not a regular file (a directory, a link to one, a FIFO, a dangling link) is named and not
    // checked; it is never read (a FIFO would block), and the manifests after it are still checked
    const notFile = notAFileProblem(path.join(dir, f), rel)
    if (notFile) { dnaLog(`✗ ${notFile} — not checked`); unreadable.push(`${notFile} — not checked`); notReadFiles.push({ file: rel, reason: 'not-a-file', detail: notFile }); continue }
    try { manifest = parseConfigText(fs.readFileSync(path.join(dir, f), 'utf8'), rel) } catch (e) {
      if (e?.code && !(e instanceof ConfigInvalidError)) { // #422 — an unreadable file (EACCES, EIO …)
        const why = `${rel} cannot be read (${e.code}) — not checked`
        dnaLog(`✗ ${why}`); unreadable.push(why); notReadFiles.push({ file: rel, reason: 'unreadable', detail: e.code }); continue
      }
      if (!(e instanceof ConfigInvalidError)) throw e
      dnaLog(`✗ ${e.message} — this screen was not checked; fix the file or re-run gen-manifest`)
      unreadable.push(e.message)
      notReadFiles.push({ file: rel, reason: 'invalid-json', detail: e.message })
      continue
    }
    const shape = manifestShapeProblem(manifest)
    if (shape) {
      const hint = manifest.page === undefined ? `add "page" to the screen in ${configPath} and re-run gen-manifest` : 'fix the file or re-run gen-manifest'
      dnaLog(`✗ ${rel}: ${shape} — this screen was not checked; ${hint}`)
      unreadable.push(`${rel}: ${shape}`)
      notReadFiles.push({ file: rel, reason: 'invalid-shape', detail: shape })
      continue
    }
    // #422 — a manifest with no `screen` name is checked (the name is only a label), under its file name, and says so
    let label = manifest.screen
    // a finding's `file`: the screen's name, or the manifest's path when it has none
    let screenFile = manifest.screen
    if (typeof label !== 'string' || !label.trim()) {
      label = `${rel} (no screen name)`
      screenFile = rel
      const why = `"screen" is ${manifest.screen === undefined ? 'missing' : 'not a name'} — checked anyway; re-run gen-manifest to write it`
      dnaLog(`⚠ ${rel}: ${why}`)
      finding('manifest-no-screen', 'warn', rel, why, 'screen')
      warnings++
    }
    const want = manifest.sections
    const pagePath = path.join(ROOT, manifest.page)
    if (!fs.existsSync(pagePath)) {
      dnaLog(`✗ ${label}: page not found (${manifest.page})`)
      finding('manifest-page-not-found', 'error', screenFile, `page not found (${manifest.page})`, 'screen')
      errors++
      continue
    }
    let got
    try { got = builtSections(manifest.page, fs.readFileSync(pagePath, 'utf8')) }
    catch (e) {
      if (e instanceof JsTsParseError) {
        dnaLog(`✗ ${label}: page failed to parse (${manifest.page}) — ${e.message}`)
        finding('manifest-page-parse-error', 'error', screenFile, `page failed to parse (${manifest.page}) — ${e.message}`, 'screen')
        skips.push({ file: manifest.page, reason: 'parse-error', detail: e.message })
        errors++
        continue
      }
      throw e
    }

    const problems = []
    // presence + order: `want` must appear as an in-order subsequence of `got`.
    let gi = 0
    for (const s of want) {
      const at = got.indexOf(s, gi)
      if (at === -1) problems.push(got.includes(s) ? { kind: 'error', rule: 'manifest-section-order', msg: `section '${s}' is out of order` } : { kind: 'error', rule: 'manifest-section-missing', msg: `section '${s}' is MISSING from the page` })
      else gi = at + 1
    }
    // closed-world: any built section not in the manifest → warn.
    for (const s of got.filter((s) => !want.includes(s))) problems.push({ kind: 'warn', rule: 'manifest-extra-section', msg: `page has extra section '${s}' (not in the frame manifest)` })

    const errs = problems.filter((p) => p.kind === 'error')
    errors += errs.length; warnings += problems.length - errs.length

    if (!problems.length) dnaLog(`✓ ${label}: [${got.join(' · ')}] matches frame [${want.join(' · ')}]`)
    else {
      dnaLog(`${errs.length ? '✗' : '⚠'} ${label}: frame [${want.join(' · ')}] vs page [${got.join(' · ') || '—'}]`)
      for (const p of problems) {
        dnaLog(`    ${p.kind === 'error' ? 'ERROR' : 'warn '}  ${p.msg}`)
        finding(p.rule, p.kind, screenFile, p.msg, 'section')
      }
    }
  }
  const checked = files.length - unreadable.length
  // #398 — what was found is reconciled with what was checked: a manifest that could not be read is counted as that, never as an error of a screen that was checked
  const notRead = unreadable.length ? `, ${unreadable.length} manifest(s) not read` : ''
  dnaLog(`\n${errors || unreadable.length ? '✗' : '✓'} check:manifest — ${checked} screen(s) checked${notRead}: ${errors} error(s), ${warnings} warning(s) — structural (presence + order); density/hierarchy stay with the visual audit.`)
  // Same `{ count, byReason, files }` / null shape #105/#107's skip reports use elsewhere
  // (core/inventory.mjs's `skippedResult`, core/similar.mjs's `skippedResult`) — null
  // when nothing was skipped, so a clean run's return shape is unchanged.
  const skipped = skips.length
    ? { count: skips.length, byReason: skips.reduce((acc, s) => ((acc[s.reason] = (acc[s.reason] || 0) + 1), acc), {}), files: skips }
    : null
  const failed = errors > 0 || unreadable.length > 0
  const result = { code: failed ? 1 : 0, status: failed ? 'fail' : 'pass', skipped, examined: checked, findings, ...(notReadFiles.length ? { notReadFiles } : {}) }
  // #398 — the files that were not checked, for the MCP step (`steps.manifest.message`)
  if (unreadable.length) { Object.assign(result, { reason: 'manifest-invalid', checked, notRead: unreadable.length, errors, warnings }); result.message = unreadable.map((m) => (m.endsWith(' — not checked') ? m : `${m} — this screen was not checked`)).join('; ') }
  return result
}
