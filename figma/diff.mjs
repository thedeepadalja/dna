/**
 * Structural change detector — `dna figma diff` (issue #146).
 *
 * Compares a freshly-produced Figma dump against the committed BASELINE dump and reports
 * the STRUCTURAL section delta per screen: sections ADDED, REMOVED, and REORDERED (same
 * set, different y-order — a distinct category). Nothing else. This is the "what changed
 * in the frames since I last looked" signal dna otherwise lacks.
 *
 * ── Hermetic, by construction ────────────────────────────────────────────────────────
 * This module imports ONLY `node:fs`, `node:path`, and two sibling figma modules. It has
 * NO network-capable import, reads NO credentials, and NEVER fetches a dump — same
 * isolation guarantee as every other check (see MAINTAINERS.md "Isolation"). The fresh
 * dump is produced OUTSIDE dna, in a Figma MCP session (exactly as `gen-manifest` already
 * expects its dumps); dna only compares two local files.
 *
 * ── Baseline-vs-fresh UX ─────────────────────────────────────────────────────────────
 * BASELINE = the committed dump `gen-manifest` already reads: `<cacheDir>/<screen>.figma.json`
 * (the file tracked in git — the last state you accepted). FRESH = a just-produced dump the
 * user drops into a separate directory, passed as `--fresh=<dir>`; per screen the fresh
 * file is `<freshDir>/<screen>.figma.json` (same `<screen>.figma.json` naming as the
 * baseline, so producing a fresh dump is the identical extractor step aimed at a scratch
 * dir). Choosing a directory arg (not a per-file arg) means one invocation diffs every
 * configured screen at once and mirrors the baseline layout exactly. It also keeps this
 * command from having to know anything about git: "committed baseline" is just the file on
 * disk at `<cacheDir>`, whatever git state put it there.
 *
 * ── Section extraction is REUSED, never reimplemented ────────────────────────────────
 * Both sides go through `extractSections` from manifest.mjs — the SAME prefix-filter +
 * y-order + #145 schema-validation path `gen-manifest` uses. A malformed baseline OR fresh
 * dump therefore fails LOUD at validation (`DumpSchemaError`, naming the file + bad node),
 * never a silent wrong/empty delta.
 *
 * ── Tri-state, middle never green (MAINTAINERS.md §7) ────────────────────────────────
 *   pass  (✓) — both dumps present and structurally identical (verified, with the section list)
 *   no-op (•) — no baseline (or no fresh) dump to diff against — NAMES the reason, never a ✓
 *   delta (Δ) — a real structural delta: added / removed / reordered, reported per screen
 * A per-screen no-op never masks a delta on another screen: every screen is reported on its
 * own line and the run's status is the "worst" outcome across screens.
 *
 * ── Advisory / non-gating (MAINTAINERS.md §2, code-first) ────────────────────────────
 * dna is code-first: a frame changing is INFORMATION, not automatically a code violation
 * (the code side is the truth by default). So a real structural delta is a REPORT, not a
 * gate — the run exits 0 on a delta, exactly like `dna similar`. The only non-zero exit is
 * a hard error: a malformed dump (schema validation) or a usage error (no `--fresh`). Those
 * are "the tool could not compute a trustworthy answer", categorically different from "the
 * answer is: the frames changed". A gate-able mode is a separate, deferred founder decision
 * — deliberately NOT built here.
 *
 * ── Intended next axes (deliberately NOT built here — structural only) ───────────────
 *   • Token-value diff (a colour/radius/spacing value changing in a frame). #145's schema is
 *     already forward-compatible to carry those values, but the consumer is a separate future
 *     issue (adjacent to a per-token authority primitive dna does not yet have).
 *   • Shape-delta diff (a recurring shape crossing the `dna shapes` threshold between dumps) —
 *     re-clustering across two dumps; a larger, separate follow-on.
 */
import fs from 'node:fs'
import path from 'node:path'
import { extractSections, loadManifestConfig, ConfigInvalidError, screensProblem, figmaDumpLinkProblem } from './manifest.mjs'
import { DumpSchemaError, reportDumpError } from './dump-schema.mjs'

/**
 * Pure structural delta between two ordered section-slug lists. Returns `{ added,
 * removed, reordered, changed }`:
 *   - added    — slugs in `fresh` not in `baseline`
 *   - removed  — slugs in `baseline` not in `fresh`
 *   - reordered — the sections present in BOTH, in fresh order, when their relative order
 *     differs from baseline (a distinct category from add/remove: same set, moved). Empty
 *     when the common subsequence order is unchanged.
 * `changed` is true iff any of the three is non-empty.
 */
export function diffSections(baseline, fresh) {
  const baseSet = new Set(baseline)
  const freshSet = new Set(fresh)
  const added = fresh.filter((s) => !baseSet.has(s))
  const removed = baseline.filter((s) => !freshSet.has(s))
  // Reorder is measured over ONLY the sections common to both, so an add/remove doesn't
  // masquerade as a reorder. If the common sections appear in a different relative order,
  // that's a reorder.
  const baseCommon = baseline.filter((s) => freshSet.has(s))
  const freshCommon = fresh.filter((s) => baseSet.has(s))
  const reordered = JSON.stringify(baseCommon) === JSON.stringify(freshCommon) ? [] : freshCommon
  return { added, removed, reordered, changed: added.length > 0 || removed.length > 0 || reordered.length > 0 }
}

/**
 * Run the structural diff for one or all configured screens. `freshDir` is the directory
 * holding the freshly-produced `<screen>.figma.json` dumps. Returns `{ code, status, reason? }`
 * where status is the worst per-screen outcome ('pass' · 'no-op' · 'delta'), and code is
 * 0 unless a hard error occurred (malformed dump / usage error → 1) or nothing was compared
 * (#500, the exit contract: 'no-op' → 2, 0 with `allowEmpty`; `reason` says which:
 * no-manifest-config, no-screens, no-fresh-dump, nothing-diffable). Advisory: a delta alone
 * never sets a non-zero code.
 */
export function runFigmaDiff({ root = process.cwd(), freshDir, screen, configPath, allowEmpty = false } = {}) {
  const ROOT = root
  // #500 — the code of a diff that compared nothing (core/exit-contract.mjs's EXIT_EMPTY; this
  // module stays hermetic, so it is written here). `dna figma diff` prints the closing line.
  const empty = (reason) => ({ code: allowEmpty ? 0 : 2, status: 'no-op', reason })
  let cfg
  try { cfg = loadManifestConfig(ROOT, configPath) } catch (e) {
    if (!(e instanceof ConfigInvalidError)) throw e
    // #398 — one named line, not a SyntaxError stack
    console.error(`✗ ${e.message} — figma diff did not run; nothing was compared`)
    return { code: 1, status: 'fail' }
  }
  if (!cfg) { console.log('figma diff — nothing to diff (no manifest config)'); return empty('no-manifest-config') }
  // #398 — the same check `gen-manifest` makes: a `screens` that is not an object is named, not read as screen names
  const problem = screensProblem(cfg.screens)
  if (problem) { console.error(`✗ ${configPath ?? 'manifest.config.json'} — ${problem} — figma diff did not run; nothing was compared`); return { code: 1, status: 'fail' } }
  if (!freshDir) {
    console.error('figma diff — needs a fresh dump directory: `dna figma diff --fresh=<dir>`')
    console.error('  Produce a fresh dump (same extractor step as gen-manifest) into <dir>/<screen>.figma.json, then diff it against the committed baseline.')
    return { code: 1, status: 'fail' }
  }
  const prefix = cfg.sectionPrefix || 'Sec-'
  const cacheDir = cfg.cacheDir || '.dna/figma'
  if (screen && !Object.hasOwn(cfg.screens || {}, screen)) { console.error(`unknown screen '${screen}'`); return { code: 1, status: 'fail' } }
  const screens = screen ? { [screen]: cfg.screens[screen] } : (cfg.screens || {})

  let hadError = false, anyDelta = false, anyDiffed = false
  const linkRefused = [] // #543 (s) — screens refused for a link problem (their own line is already printed)
  let schemaFailed = false
  const missingFresh = [] // #498 — screens with a baseline and no fresh dump: nothing was compared for them
  const names = Object.keys(screens)
  if (!names.length) { console.log('figma diff — nothing to diff (no screens configured)'); return empty('no-screens') }

  for (const name of names) {
    // #498 — `path.resolve`: an absolute cacheDir or --fresh is used as given (`path.join(ROOT, '/abs')`
    // read `<root>/abs`, found no dump and exited 0)
    const linkIssue = figmaDumpLinkProblem(ROOT, cfg, name) // #523: the default cache directory is not read through a link leading outside
    if (linkIssue) { console.error(`✗ ${name}: ${linkIssue} — nothing was compared for it`); hadError = true; linkRefused.push(name); continue }
    const baselinePath = path.resolve(ROOT, cacheDir, `${name}.figma.json`)
    const freshPath = path.resolve(ROOT, freshDir, `${name}.figma.json`)
    const relBaseline = path.relative(ROOT, baselinePath)
    const relFresh = path.relative(ROOT, freshPath)

    // no-op: name the missing side + the fix, never a green tick (MAINTAINERS §7).
    if (!fs.existsSync(baselinePath)) {
      console.log(`• ${name}: no committed baseline dump at ${relBaseline} — nothing to diff (commit a baseline dump, e.g. via the gen-manifest extractor step, first)`)
      continue
    }
    if (!fs.existsSync(freshPath)) {
      console.log(`• ${name}: no fresh dump at ${relFresh} — nothing to diff (produce a fresh dump into ${path.relative(ROOT, path.resolve(ROOT, freshDir))}/ first)`)
      missingFresh.push(name) // #498
      continue
    }

    let baseSections, freshSections
    try {
      baseSections = extractSections(JSON.parse(fs.readFileSync(baselinePath, 'utf8')), { prefix, file: relBaseline })
      freshSections = extractSections(JSON.parse(fs.readFileSync(freshPath, 'utf8')), { prefix, file: relFresh })
    } catch (e) {
      if (e instanceof DumpSchemaError) { for (const l of reportDumpError(e, { label: name, relFile: e.file })) console.error(l); hadError = true; schemaFailed = true; continue }
      throw e
    }

    anyDiffed = true
    const { added, removed, reordered, changed } = diffSections(baseSections, freshSections)
    if (!changed) {
      console.log(`✓ ${name}: [${freshSections.join(' · ')}] — structurally identical (no sections added/removed/reordered)`)
      continue
    }
    anyDelta = true
    console.log(`Δ ${name}: baseline [${baseSections.join(' · ') || '—'}] → fresh [${freshSections.join(' · ') || '—'}]`)
    for (const s of added) console.log(`    + added     '${s}'`)
    for (const s of removed) console.log(`    - removed   '${s}'`)
    if (reordered.length) console.log(`    ~ reordered [${reordered.join(' · ')}] (same set, new order)`)
  }

  // Overall status: worst outcome. A malformed dump is a loud, non-zero error (couldn't
  // compute a trustworthy delta). A real delta is advisory — reported, exit 0.
  if (hadError) {
    // #543 (s) — say what happened: a dump that failed validation, a link refusal, or both
    const why = schemaFailed && linkRefused.length ? 'a dump failed schema validation and a screen was refused for a link problem' : schemaFailed ? 'a dump failed schema validation' : `${linkRefused.length === 1 ? 'a screen was' : 'screens were'} refused for a link problem`
    console.error(`\n✗ figma diff — ${why}; delta could not be computed (see above).`)
    return { code: 1, status: 'fail' }
  }
  // #498 — a fresh dump that is not there is not a pass: named. #500 — a requested diff that
  // compared nothing for a screen: exit 2 (0 with --allow-empty), not 1 (nothing failed)
  if (missingFresh.length) {
    console.error(`\n${allowEmpty ? '•' : '✗'} figma diff — no fresh dump found for ${missingFresh.map((n) => `'${n}'`).join(', ')} in ${path.resolve(ROOT, freshDir)} — nothing was compared for ${missingFresh.length === 1 ? 'it' : 'them'}; write <screen>.figma.json there, or point --fresh at the directory that holds it.`)
    return empty('no-fresh-dump')
  }
  if (anyDelta) {
    console.log('\nΔ figma diff — structural change detected (advisory: a frame change is information, not a code violation — code is truth by default).')
    return { code: 0, status: 'delta' }
  }
  if (!anyDiffed) {
    console.log('\n• figma diff — nothing to diff (no screen had both a committed baseline and a fresh dump).')
    return empty('nothing-diffable')
  }
  console.log('\n✓ figma diff — all diffable screens structurally identical.')
  return { code: 0, status: 'pass' }
}
