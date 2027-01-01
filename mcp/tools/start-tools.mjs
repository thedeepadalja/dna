/**
 * dna_start_preview — shows what `dna start` would extract and write, as structured
 * MCP data, WITHOUT writing anything. Lets an AI chat agent show a user "here's what
 * I'm about to set up, does this look right?" before the user actually runs `dna
 * start` themselves. `dna start` remains a CLI-only, user-initiated write; this tool
 * only previews it.
 *
 * Library-call, not shell-out — same rationale as check-tools.mjs/inventory-tools.mjs/
 * similar-tools.mjs: this calls `computeIdentity` (packages/dna/core/start.mjs), the
 * newly-split extraction half of the exact same logic `runStart` (the `dna start` CLI
 * command) calls. `computeIdentity` performs no filesystem writes at all — it only
 * reads the codebase and returns the would-be `.dna/identity.yaml` content (plus a
 * starter `ds-lint.config.json`, if one would be written) as data. This tool never
 * calls `fs.writeFileSync`/`fs.mkdirSync` itself, and neither does anything it calls —
 * same hard, non-negotiable "detector/preview only" boundary as issue #46/#51.
 */
import { z } from 'zod'
import { withExecConfig, EXEC_CONFIG_DESCRIPTION } from '../../core/exec-config.mjs'
import { withEngine, engineProblem, ENGINE_DESCRIPTION } from '../../core/engine.mjs'
import { computeIdentity, forceDiffReport, priorIdentityTextOf } from '../../core/index.mjs'
import { legalisedByRefresh } from '../../core/start.mjs'
import { withEol, fileFormOf } from '../../core/identity.mjs'

/** `{ forceDiff: { lines, diff } }` for a `force` preview over an identity on disk, else `{}`. */
async function forceDiffOf(draft, force, root) {
  if (!force) return {}
  const prior = priorIdentityTextOf(draft)
  if (prior == null) return {}
  // #674 — what the refresh would make legal: the same comparison `dna start --force` makes
  const legalised = await legalisedByRefresh({ root, priorText: prior, newText: draft.identityContent, observedPaletteNames: draft.observedPaletteNames })
  const { diff, lines } = forceDiffReport(draft, prior, { root, all: true, legalised })
  return { forceDiff: { lines, diff } }
}

/** @type {import('../registry.mjs').MCPToolGroup} */
export const startToolGroup = {
  name: 'start',
  register(server, getContext) {
    server.tool(
      'dna_start_preview',
      "Preview what `dna start` would extract and write — the palette (declared + " +
        'observed-in-usage), type scale, spacing grid/scale, Tailwind color families, ' +
        'and per-rule provenance annotations — as structured data, WITHOUT writing ' +
        'anything to disk. Use this to show a user what `dna start` is about to set up ' +
        'before they run it themselves. When a `tailwind.config.*` among the token sources ' +
        'could not be loaded (a plugin import with dependencies not installed, a syntax ' +
        'error), the payload carries `themeConfigNotLoaded` ({ file, reason: ' +
        '"config-load-error", detail }) — nothing the theme declares was read — and, with ' +
        '`force` over an existing identity, `carriedForward` ([{ rule, axis, name, value }]): ' +
        'the type steps, `spacingScale` values and `fonts` entries kept unchanged from the existing identity ' +
        'for that reason. Those are in the draft but NOT re-verified (each such `typeScale` ' +
        'entry also has `carried: true`); do not present them as freshly extracted. Both ' +
        'keys are absent when the config loaded or there is none. In the same case ' +
        '`notesNotReevaluated` ([{ rule, axis, name, value, note: "present" | "absent" }]) ' +
        'lists each adopted type / spacing entry the scan did not see: its "not seen by ' +
        'the static scan" note (present or absent) is the previous run\'s, kept as it was, ' +
        'because the unread config may be what declares the value. A further ' +
        'tailwind.config.* that matched the token sources and was not the one executed ' +
        '(dna reads one theme config per project) is in `skipped.files` with reason ' +
        '"config-not-read". `skipped` ({ count, ' +
        'byReason, files: [{ file, reason, detail }] }) names everything the extraction ' +
        'looked at and did NOT put in the draft — a file it could not read or parse, a ' +
        'custom property whose value is no colour, length or font stack in use ' +
        '(`unclassified-value`) or whose ' +
        'name dna does not carry (`unsupported-token-name`), a colour seen in usage it ' +
        'could not name (`unnamable-observed-color`; when a `ds-lint-ignore` covers some of its ' +
        'sites the entry also has `ignored` ({ sites, covered, bare, at: [{ file, line, via, ' +
        'reason }], bareAt? }) and `detail` says so); for a token or a value, `file` holds ' +
        'the token name or the value, not a path. `summary` only counts them. ' +
        '`fonts` ([{ name, family, declared, count, provenance }], adopted entries ' +
        'with `adopted` and `stillObserved`) lists the font families the draft\'s `fonts` ' +
        'block holds — the primary family of each font usage; absent when none was found. ' +
        '`redefinedTokens` ([{ name, value, context, file, line, others: [{ value, ' +
        'definitions: [{ context, file, line }] }] }]) lists every custom property declared ' +
        'with more than one value: the draft records `value` (the LAST one declared — outside ' +
        'the project\'s declared dark-mode variant: the selector its Tailwind `darkMode` names, ' +
        'and `@media (prefers-color-scheme: dark)`, when another definition exists) and ' +
        'none of `others` — so a themed project\'s other theme is not in the identity. ' +
        'When that dark-mode rule changed a choice, the payload carries `darkModeVariant` ' +
        '({ variant, selector, config, declared, notRead, applied }) and each record `reason` ' +
        '("last-declared-outside-dark-mode" among them) and `passed` ([{ context, file, line, how }], ' +
        'the dark-mode definitions passed over); `darkModeVariant` is also there, with `notRead` ' +
        'saying why, when properties are redefined and the `darkMode` setting could not be read ' +
        '(or a token source declares Tailwind 4\'s `@custom-variant dark`, which dna does not read). ' +
        'When the project\'s ds-lint config sets `tokenScopes.prefer`, `value` is instead ' +
        'the one declared in a preferred scope (a later entry overrides an earlier one), ' +
        'each record adds `reason` ("tokenScopes.prefer" | "last-declared") and, for the ' +
        'former, `preferred` (the entry that matched), and the payload carries ' +
        '`tokenScopes` ({ prefer, problems, unmatched, outsidePreferred: [{ name, context, ' +
        'file, line }] }): the entries in use, the parts of the key that do nothing, the ' +
        'entries no declaration sits in, and the properties no preferred scope declares ' +
        '(read as last declared). Without that key both additions are absent. ' +
        'Without that key, and with a property declared with more than one value, the payload ' +
        'carries `tokenScopesHint` ({ suggestions: [{ entry, snippet, count, names, contexts }], ' +
        'keep: { entry, snippet } | null, unreachable: [{ name, value, context, file, line, instead }], ' +
        'unspellable: [context], lines }): each `snippet` is a ' +
        '`"tokenScopes": { "prefer": [entry] }` member to add to the ds-lint config, after which ' +
        '`dna start --force` records `count` properties (`names`) from that context instead; ' +
        '`contexts` are where it reads them from; `keep` is the entry that keeps every value read ' +
        'now; `unreachable` each value no one-entry list reads (with the declaration read ' +
        '`instead`); `unspellable` each context no entry can name; `lines` the text `dna start` prints. Give the user the snippet rather than ' +
        'editing the config yourself. ' +
        '`declaredShadowed` lists declared names an adopted entry holds instead (`declaredAt`: where ' +
        'the value read is declared; `adoptedMatches`: the other declaration the adopted value is). ' +
        '`scopedNotRecorded` ([{ axis, value, allowedBy: [{ rule, name, in }], usedOutside }]) lists values seen in usage that ' +
        'only a `dna allow … --in` entry holds: not recorded, since an entry from usage is legal in every file; `usedOutside` are ' +
        'the files outside every `in`; the key is absent when there is no such value. ' +
        '`seedNotApplied` ([{ rule, name, entry, seedRule, seedLine, stamp, line }]) lists hand fixes a ' +
        'live provenanceSeed rule did not overwrite: an entry is seed-governed only while its from, at ' +
        'and reason are what the rule stamps (`stamp`; under a glob rule, its from alone — a reason on the entry is ' +
        'its own and is kept), and an edited one is kept as recorded; ' +
        '`globNewlyMatched` ([{ rule, seedRule, seedLine, kind, from, at, reason?, seedAt?, seedReason? }]) lists ' +
        'tokens a glob seed rule begins to govern on this run — `kind` "new" (new on this run: its from, today\'s date ' +
        'and no reason) or "claimed" (recorded `from: code` before: its from, the date moved to today only when the ' +
        'from changes; `reason` the one written on the entry, kept) — never with the glob\'s own at or reason; both are ' +
        'top-level and in `structured`, and the ' +
        '`forceDiff` lines name both. All three ' +
        'are absent when there is nothing to report. `seedMissing` (the configured provenanceSeed path) ' +
        'is present when that file does not exist: no seed rule was applied; `seedMissingOutside` (its real path, symlinks followed) ' +
        'is present too when that missing file is outside the project — `dna allow` will not create it there. ' +
        '`seedObservedSkipped` ([{ rule, line }]) lists the seed rules that would stamp an entry of scales.spacingObserved or ' +
        'scales.fontSizeObserved: those are always from: code, so the rule is not applied there (a glob still applies to the other blocks it matches). `seedInvalidLines` ([{ line, problem, fix }]) ' +
        'lists seed lines that are not applied because they are no seed rule (a `rule`, `from`, `at` or `reason` that is ' +
        'not text, or a line that is not a JSON object). A provenanceSeed that is ' +
        'a directory or cannot be read gives status "error" and a message naming it. With `force` over an existing identity, ' +
        '`forceDiff` ({ lines, diff }) is the diff `dna start --force` would print against the ' +
        'identity on disk — `lines` exactly as it prints them (every row, as with `--all`), ' +
        '`diff` the same comparison as data: per axis `added`, `removed`, `valueChanged`, ' +
        '`valueReformatted`, `provenanceChanged` (an item of scales.spacingObserved or scales.fontSizeObserved whose `from` is turned back to code — ' +
        'observed scales are always from: code — carries `observedScale: { keep }`, `keep` the `dna allow` command that records a decision instead, or null), `annotationChanged` (a change in the review state of an entry — declared ↔ seen in usage, a REVIEW note added or removed, a decision made or undone — is an item with `kind: "review"` and `from`, `to`, `text`, `rule`), plus hand-written notes ' +
        'and comments not carried forward (`handNotesDropped`, `blockCommentsDropped`, ' +
        '`dropped`, …), and `wouldMakeLegal` ([{ axis, rule, name, value, errors }], #674): the values the refresh would ' +
        'record as observed entries on which `dna check --audit` reports errors under the identity on disk and none ' +
        'under the refreshed one (`wouldMakeLegalError` when that comparison could not run) — show ' +
        'that list and have each one fixed or recorded with `dna allow` before the identity is committed. ' +
        'Read it before telling a user what `--force` would remove or not carry ' +
        'forward; absent without `force` or with no identity on disk. `identityContent` is the ' +
        'file exactly as `dna start` would write it: with `force` over an existing identity, in ' +
        'that file\'s own form — its line endings, BOM and final newline — which `fileForm` ' +
        '({ eol: "\\n" | "\\r\\n" | "\\r", bom, finalNewline }) states (LF, no BOM, a final newline ' +
        'when there is no file on disk); `eolNormalised` (a count) is present when the file mixes ' +
        'CRLF and LF line endings and would be written as LF. This call can take a ' +
        'minute or more on a large project (it reads the whole codebase, and executes the theme ' +
        'config). Preview only: this tool never writes ' +
        '`.dna/identity.yaml`, `ds-lint.config.json`, or anything else — `dna start` ' +
        'itself (CLI, user-initiated) is the only thing that writes.',
      {
        force: z
          .boolean()
          .optional()
          .describe('Preview as if --force were passed to `dna start` (i.e. show the draft even when an identity.yaml already exists). Defaults to false, matching `dna start`\'s own default.'),
        execConfig: z.boolean().optional().describe(EXEC_CONFIG_DESCRIPTION),
        engine: z.string().optional().describe(ENGINE_DESCRIPTION),
        cwd: z.string().optional().describe('Absolute path to the project root to preview. Defaults to the MCP client workspace root, else the server process cwd.'),
      },
      async ({ force, cwd, execConfig, engine }) => withExecConfig(execConfig, async () => {
        const engineError = engine === undefined ? null : engineProblem(engine) // #544
        if (engineError) return { content: [{ type: 'text', text: JSON.stringify({ status: 'error', message: `${engineError} — nothing was run` }, null, 2) }] }
      return withEngine(engine, async () => {
        const root = cwd || (await getContext()).root // an explicit cwd never asks the client for roots (#287)
        const draft = await computeIdentity({ root, force: force ?? false })

        // Issue #229 — computeIdentity refuses (writes nothing, names why) when the draft
        // would carry a duplicate key; the preview reports that instead of a half-draft.
        if (draft.status === 'error') {
          const payload = { status: 'error', message: draft.message, ...(draft.duplicateKeys?.length ? { duplicateKeys: draft.duplicateKeys } : {}) }
          return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] }
        }

        if (draft.status === 'no-op') {
          // Issue #253 — "nothing to extract" while the theme config could not be read is
          // not the same answer as "nothing to extract": the config is named.
          // Issue #263 — and so are the skips: a project where the only token source failed
          // to parse is "nothing to extract" BECAUSE of that file.
          const payload = { status: 'no-op', message: draft.message, ...(draft.builtinFontSizes?.length ? { builtinFontSizes: draft.builtinFontSizes } : {}), ...(draft.themeConfigNotLoaded ? { themeConfigNotLoaded: draft.themeConfigNotLoaded } : {}), ...(draft.skipped ? { skipped: draft.skipped } : {}) }
          return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] }
        }

        const payload = {
          status: 'draft',
          wouldWrite: {
            identityPath: draft.identityPath,
            starterConfigPath: draft.starterConfigPath,
          },
          // Issue #322 — the file exactly as `dna start` would write it: the draft written in
          // the form of the identity on disk (CRLF, CR-only, a BOM, no final newline), by the
          // same `withEol` + `fileForm` `runStart` writes with; `fileForm` states that form,
          // and `eolNormalised` the CRLF endings a mixed file would lose (absent when none).
          identityContent: withEol(draft.identityContent, draft.fileForm),
          fileForm: fileFormOf(draft.fileForm),
          ...(draft.eolNormalised ? { eolNormalised: draft.eolNormalised } : {}),
          starterConfig: draft.starterConfig,
          // #331 — no folder named components/ was found for `inventory.dirs` (starter config, or
          // the backfill of an existing config): `{ searched, configFile }`, absent otherwise
          ...(draft.inventoryDirsNotFound ? { inventoryDirsNotFound: draft.inventoryDirsNotFound } : {}),
          summary: draft.summaryLine,
          // Issue #159 — same conditional-inclusion convention as the check tools:
          // absent when empty, never null/[]. `deadSeedRules` covers both rules that
          // matched no identity entry (`kind: 'dead'`) and rules that matched only an
          // adopted (`dna allow`) entry, which bypasses seed lookup entirely and so is
          // seed-independent rather than truly dead (`kind: 'adopted-only'`).
          ...(draft.deadSeedRules?.length ? { deadSeedRules: draft.deadSeedRules } : {}),
          // Issue #444 — seed rules not applied to the observed scales (always from: code)
          ...(draft.seedObservedSkipped?.length ? { seedObservedSkipped: draft.seedObservedSkipped } : {}),
          ...(draft.seedMalformedLines?.length ? { seedMalformedLines: draft.seedMalformedLines } : {}),
          // Issue #409 — seed lines that parse but are no seed rule (`"reason":42`): not applied
          ...(draft.seedInvalidLines?.length ? { seedInvalidLines: draft.seedInvalidLines } : {}),
          // Issue #399 — the configured `provenanceSeed` file does not exist: no seed rule applied
          ...(draft.seedMissing != null ? { seedMissing: draft.seedMissing } : {}),
          // Issue #444 — that missing file is outside the project: its real path (`dna allow` will not create it)
          ...(draft.seedMissingOutside != null ? { seedMissingOutside: draft.seedMissingOutside } : {}),
          // Issue #362 — hand fixes a seed rule did not overwrite; tokens a glob newly matched
          ...(draft.seedNotApplied?.length ? { seedNotApplied: draft.seedNotApplied } : {}),
          ...(draft.globNewlyMatched?.length ? { globNewlyMatched: draft.globNewlyMatched } : {}),
          // Issue #218 — font-size px values seen ONLY through a built-in Tailwind size
          // utility. Deliberately absent from `scales.fontSizeObserved` (Tailwind's default
          // table is not this project's scale), so they are surfaced here instead of
          // vanishing from the one view an agent reads.
          ...(draft.builtinFontSizes?.length ? { builtinFontSizes: draft.builtinFontSizes } : {}),
          // Issue #263 — the NAMED skips. `summary` has always counted them ("3 token(s)
          // skipped (…) — see warnings"), but the warnings are `runStart`'s console lines,
          // which this tool never prints: an agent was told that something was left out
          // and had no way to learn what. Same `{ count, byReason, files }` shape as
          // `dna_check`'s `skipped`, absent when nothing was skipped.
          ...(draft.skipped ? { skipped: draft.skipped } : {}),
          ...draft.structured,
          // Issue #278 (item 4) — what `--force` would print about the identity it replaces:
          // the SAME computation `runStart` prints (`forceDiffReport`), never a second diff.
          ...(await forceDiffOf(draft, force, root)),
        }
        return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] }
      })
      })
    )
  },
}
