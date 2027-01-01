/**
 * Issue #494 — the one builder of `dna check`'s machine-readable result. `dna check --json`
 * (bin/dna.mjs) and the MCP `dna_check` tool (mcp/tools/check-tools.mjs) both call
 * `buildCheckDocument`, so the two return the same objects for the same inputs.
 *
 * It runs the same step functions the human `dna check` runs (`runLint`, `runCheckCn`,
 * `runRendered`, `runCheckManifest`) and builds the document from their RESULT OBJECTS only:
 * the printed text is a human format, the result object is the contract. Nothing here reads
 * a printed line (until #494 the render and manifest findings were parsed back from them).
 *
 * The step functions still print their human lines through `dnaLog` (core/output.mjs); the
 * caller decides where those go: `dna_check` discards them (`silently`), `dna check --json`
 * sends them to stderr (`reserveStdout`), so stdout holds the JSON document alone.
 *
 * Shape (`schema: 1`; the README's "dna check --json" section documents every field):
 *   { schema, status, exitCode, mode?, message?, steps, stepResults, summary?, findings,
 *     findingsTruncated?, nothingChecked?, ...the informational fields `runLint` reports }
 * Ordering is defined, so two runs on the same tree give the same bytes: object keys in the
 * order built here; `stepResults` in step order (lint, cn, render, manifest); `findings` in
 * step order — lint's errors, then lint's warnings (each in the order lint reports them:
 * files in path order, lines ascending), then render's (route order), then manifest's
 * (manifest path order); each step's `skipped` sorted by file, then reason.
 */
import { runLint, loadConfig, ConfigNotFoundError, ConfigInvalidError, FINDINGS_DISPLAY_CAP } from './lint.mjs'
import { runCheckCn } from './check-cn.mjs'
import { buildModel } from './model.mjs'
import { CHECK_STEPS, onlyProblem } from './check-steps.mjs'
import { SHOWN_VALUE, FINDING_KIND } from './rules.mjs'
import { checkRunExit } from './exit-contract.mjs'
import { withParseCache } from './parse-cache.mjs'

/** The version of the document's shape. A change that removes or renames a field, or changes
 *  what one means, bumps it; adding a field does not. */
export const CHECK_JSON_SCHEMA = 1

// the optional steps are loaded only if installed, exactly as `dna check` loads them
async function optional(pkg) {
  try { return await import(pkg) } catch { return null }
}

// ── steps (issue #173) — what each optional step actually verified ───────────────────
// Before this, an agent reading the payload could not tell "render verified 29 elements
// across 3 routes" from "render was a no-op" from "render is not installed": all three
// arrived as zero render findings. That is design-law test 1 (`packages/dna/CLAUDE.md`) —
// a path that looks like success without having done work — on the exact surface agents
// read. `steps` closes it, and is built from each step's RESULT OBJECT.

/** The tri-state a step result may report verbatim. Anything else `runRendered` /
 *  `runCheckManifest` can return (`no-identity`, `error`) is NOT dropped and NOT
 *  promoted: it is placed on the side of the tri-state its own exit code already puts it
 *  on (non-zero → `fail`, zero → `no-op`, never `pass`) while its `reason` says which
 *  case it really was. A status this layer does not recognise can therefore never become
 *  a green tick. */
const STEP_TRISTATE = new Set(['pass', 'no-op', 'fail'])

/** #398 — the reasons a step gives when its config file cannot be used; the step then carries the
 *  result's `message` (the file, why, and what did not run), as the `no-chrome` family does. */
const CONFIG_INVALID_REASONS = new Set(['config-invalid', 'invalid-scope-paths'])

/** `{ status, reason? }` for a step that ran, from its result object alone. */
export function stepFrom(result) {
  const status = STEP_TRISTATE.has(result?.status) ? result.status : (result?.code ? 'fail' : 'no-op')
  const step = { status }
  if (result?.reason) step.reason = result.reason
  // a status outside the tri-state with no reason of its own (cn's `no-identity`) is the reason,
  // so which case it was is never lost
  else if (result?.status && !STEP_TRISTATE.has(result.status)) step.reason = result.status
  return step
}

/** The step value for every optional step when the steps never ran at all — the
 *  `no-identity` short-circuit and a call that stopped on its config. Said explicitly
 *  rather than by omitting `steps`: absence of the key must never be the only signal. */
export function stepsNotRun(reason) {
  return { lint: { status: 'not-run', reason }, cn: { status: 'not-run', reason }, render: { status: 'not-run', reason }, manifest: { status: 'not-run', reason } }
}

/** The step value for an optional module that is not installed at all. One definition, used
 *  by every optional step, so "not installed" can never quietly drift into an omitted key. */
export function stepUnavailable() {
  return { status: 'unavailable' }
}

/** `runRendered`'s result object → `steps.render`. Pure, so every status / reason / notices
 *  combination is unit-testable from a stubbed result without Chrome, vite or a port. */
export function renderStep(result) {
  const step = stepFrom(result)
  // #155's per-route reconciliation, already on the result object as `routes`.
  if (result?.routes) step.routes = result.routes
  // #353 — why a requested render step could not run (`could not run: no Chrome found (looked in: …)`)
  if (result?.status === 'fail' && typeof result.message === 'string' && result.reason?.startsWith('no-')) step.message = result.message
  // #398 — a render config that cannot be used (invalid JSON, or `scopePaths` that is not a list): the file, the reason and what did not run
  if (result?.status === 'fail' && typeof result.message === 'string' && CONFIG_INVALID_REASONS.has(result.reason)) step.message = result.message
  // the element count behind the CLI's ✓ summary line — same number, same run.
  if (typeof result?.elements === 'number') step.checked = result.elements
  // #169's backstop-skip line, #178's "left listener alone" line, #156's unverifiable-
  // colour list — threaded from where they are produced. Absent, never an empty array,
  // when nothing was noticed.
  if (result?.notices?.length) step.notices = [...result.notices]
  // #261 — a theme config that was not read while this step built its token model:
  // `[{ file, reason: 'config-load-error' | 'config-not-read', detail }]`. Absent when
  // every config loaded. (The printed line is in `notices` as well.)
  if (result?.configLoad?.length) step.configLoad = [...result.configLoad]
  return step
}

/** `runCheckManifest`'s result object → `steps.manifest`. */
export function manifestStep(result) {
  const step = stepFrom(result)
  // #398 — manifest.config.json, or a manifests/<screen>.json, is not valid JSON: the file, the line and column, and what did not run
  if (result?.status === 'fail' && (result.reason === 'config-invalid' || result.reason === 'manifest-invalid') && typeof result.message === 'string') step.message = result.message
  // #398 — what was found vs what was checked: manifests not read are counted as that, beside the checked screens' own errors and warnings
  if (result?.reason === 'manifest-invalid' && typeof result.notRead === 'number') Object.assign(step, { checked: result.checked, notRead: result.notRead, errors: result.errors, warnings: result.warnings })
  return step
}

// ── cn (issue #215) — `runCheckCn`'s result object → `steps.cn`. Five of `runCheckCn`'s
// `fail` outcomes are actually "the project's cn() helper could not be LOADED at all"
// (issue #202's classifyCnLoadError reasons) rather than "cn merged tokens wrong" — the
// CLI reports both as a plain failing exit code (1), but a client benefits from telling
// them apart. So THIS layer labels those five reasons `unavailable`, while the overall
// `status` and `exitCode` still follow the result's code — `unavailable` is
// informational, never a way for the load-failure case to escape being a fail.
const CN_UNAVAILABLE_REASONS = new Set([
  'cn-deps-missing',
  'cn-import-not-found',
  'cn-syntax-error',
  'cn-no-export',
  'cn-load-failed',
])

export function cnStep(result) {
  if (CN_UNAVAILABLE_REASONS.has(result?.reason)) {
    return { status: 'unavailable', reason: result.reason }
  }
  const step = stepFrom(result)
  // the ds-lint config could not be read (`✗ ds-lint.config.json is not valid JSON (…) — nothing was checked`): the text, as render and manifest carry theirs
  if (typeof result?.error === 'string') step.message = result.error
  if (typeof result?.pairs === 'number') step.pairs = result.pairs
  if (result?.failingPairs?.length) step.failingPairs = [...result.failingPairs]
  // #261 — same field, same shape, as `steps.render.configLoad`.
  if (result?.configLoad?.length) step.configLoad = [...result.configLoad]
  return step
}

/** Best-effort "what would satisfy this" hint — optional, data only, never applied by
 *  dna itself. Only covers the two rules with an obvious nearest-value: off-grid-spacing
 *  (nearest on-grid px, from the declared scale array if present, else the grid number)
 *  and color-family-allowlist (the allowed family list); font-family-allowlist (#284)
 *  gets the identity's own font families. Anything else gets no hint rather than a
 *  guessed one. */
function hintFor(finding, model, cfg) {
  if (finding.rule === 'off-grid-spacing') {
    const m = /(-?(?<![\d.])[\d.]+)\s*px/.exec(finding.value) // #659: a run of digits is tried from its start only (linear)
    if (!m) return null
    const raw = parseFloat(m[1])
    const px = Math.abs(raw)
    let nearest = null
    if (model.spacingScale?.size) {
      for (const v of model.spacingScale) if (nearest === null || Math.abs(px - v) < Math.abs(px - nearest)) nearest = v
    } else if (model.scale) {
      nearest = Math.round(px / model.scale) * model.scale
    }
    if (nearest === null) return null
    return `nearest on-grid value: ${raw < 0 ? '-' : ''}${nearest}px`
  }
  if (finding.rule === 'color-family-allowlist') {
    const families = [...(cfg.allowedFamilies ?? [])]
    if (!families.length) return null
    return `must belong to an allowed family: ${families.join(', ')}`
  }
  if (finding.rule === 'font-family-allowlist') {
    const fonts = Object.values(cfg.identity?.fonts ?? {}).map((e) => String(e.value))
    return fonts.length ? `your font families: ${fonts.join(', ')}` : null
  }
  return null
}

/** One lint finding as the document carries it. `kind` says what it is about (rules.mjs
 *  `FINDING_KIND`); `message` is the text the human line prints after `file:line` (the
 *  value, with any near-match or ghost-token note the line adds). */
function toFinding(ev, severity, model, cfg) {
  const finding = { rule: ev.rule, severity, file: ev.file ?? null, line: ev.line ?? null, value: ev.value, snippet: ev.snippet ?? null, kind: ev[FINDING_KIND] ?? null, message: ev[SHOWN_VALUE] ?? ev.value }
  const hint = hintFor(finding, model, cfg)
  if (hint) finding.hint = hint
  // #367 — the near-match hint `dna check` prints on the finding's line (core/near-match.mjs)
  if (ev.nearMatch) finding.nearMatch = ev.nearMatch
  // #368 — unknown-utility's suggestions, contradicting-utilities' pair
  if (ev.suggestions) finding.suggestions = ev.suggestions
  if (ev.pair) finding.pair = ev.pair
  // #369 — the exact rewrite `dna check --fix` would make, for the agent to apply itself
  if (ev.fix) finding.fix = { ...ev.fix }
  // #469 — the class of a Tailwind 4 theme colour a prefer-token-class finding names, confirmed by the project's Tailwind
  if (ev.tokenClass) finding.tokenClass = ev.tokenClass
  // #642 review — a finding of a file moved in from outside the checked folder, held at warn
  if (ev.movedInFrom) finding.movedInFrom = ev.movedInFrom
  // #618 — legal only through a declaration this change adds (held at warn), or judged against the base's declared values
  if (ev.declaredInChange) finding.declaredInChange = ev.declaredInChange
  if (ev.identityOutOfDate) finding.identityOutOfDate = ev.identityOutOfDate // #664: held at warn
  if (ev.judgedAgainstBase) finding.judgedAgainstBase = ev.judgedAgainstBase
  // #658 — held at warn by the block policy: "not-confident" or "present-at-base"
  if (ev.blockPolicy) finding.blockPolicy = ev.blockPolicy
  if (ev.frequentUse) finding.frequentUse = ev.frequentUse // #643: { uses, files, near }
  // #692 — the value is allowed, in other files only: where (`[{ rule, in: [path] }]`)
  if (ev.allowedIn) finding.allowedIn = ev.allowedIn.map((a) => ({ rule: a.rule, in: [...a.in] }))
  return finding
}

const byFileThenReason = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0)
const skipEntry = (s) => ({ file: s.file, reason: s.reason, ...(s.detail !== undefined ? { detail: s.detail } : {}) })

/** Issue #494 — one entry of `stepResults`: `{ id, status, reason?, examined, skipped, unread }`.
 *  `status` is pass | no-op | fail | skipped: `steps`' `unavailable` is `fail` for a cn helper
 *  that could not be loaded and for a render/manifest module that `only` asked for (both fail
 *  the run), else `skipped` (reason `module-unavailable`); `not-run` is `skipped` with its reason
 *  (`not-requested` when `only` left the step out). `examined` counts the files the step read
 *  (lint: files examined; manifest: manifests read), null for a step that reads no files (cn
 *  checks class pairs, render checks routes), 0 for a step that did not run. `skipped` lists the
 *  files the step matched and did not examine, `[{ file, reason, detail? }]`. `unread` is
 *  `[{ file, line, construct, reason, library? }]`: what a reader saw and could not read (ADR-0006
 *  §6). #518 — the lint step's comes from the lint result's `unread`; #587 — today the CSS-in-JS
 *  styling (`construct` style-template | style-call | style-prop, `reason` "<label> — not read
 *  yet", `library` the library it is written for). */
function stepResultOf(id, step, raw, requested) {
  let status = step.status, reason = step.reason
  if (status === 'unavailable') {
    if (id === 'cn') status = 'fail'
    else { status = requested ? 'fail' : 'skipped'; reason = 'module-unavailable' }
  } else if (status === 'not-run') {
    status = 'skipped'; reason = reason ?? 'not-requested'
  } else if (!STEP_TRISTATE.has(status)) status = 'fail'
  const ran = raw != null
  let examined = ran ? null : 0
  let skipped = []
  if (ran && id === 'lint') {
    examined = raw.coverage?.examined ?? 0
    skipped = (raw.skipped?.files ?? []).map(skipEntry)
  }
  if (ran && id === 'manifest') {
    examined = typeof raw.examined === 'number' ? raw.examined : 0
    skipped = [...(raw.skipped?.files ?? []), ...(raw.notReadFiles ?? [])].map(skipEntry)
  }
  // #518 — the lint step's `unread`, as the readers reported it (#587: the CSS-in-JS styling, each naming its library)
  const unread = ran && id === 'lint' && Array.isArray(raw.unread) ? raw.unread.map((u) => ({ ...u })) : []
  return { id, status, ...(reason ? { reason } : {}), examined, skipped: skipped.sort(byFileThenReason), unread }
}

/** The fields every document carries, around a payload. */
function documentOf(status, exitCode, rest, stepResults) {
  return { schema: CHECK_JSON_SCHEMA, status, exitCode, ...rest, stepResults }
}

/** A document for a run that stopped before any step ran: `steps` all `not-run` with `reason`. */
function stoppedDocument(status, exitCode, message, reason) {
  const steps = stepsNotRun(reason)
  return documentOf(status, exitCode, { message, findings: [], steps }, CHECK_STEPS.map((id) => stepResultOf(id, steps[id], null, false)))
}

/**
 * Run `dna check` and return its result as one document (see the file header).
 *  - `root`: the project; `audit`: whole repo (true) or changed lines since `base` (false);
 *    `configPath`: the ds-lint config (undefined: the default, missing is fine);
 *  - `only`: the steps to run (undefined: all); `onlyLabel`: how the caller spells it in a message;
 *  - `allFindings`: carry every lint finding (default: at most FINDINGS_DISPLAY_CAP of each
 *    severity, the rest counted in `findingsTruncated`).
 *  - `writeState` (#665; false for a hook run): keep `state.json` (last audit, notice shown) when `record` is off.
 *  - `record` (#665): append this run's decisions to the decision ledger (`dna check --record`);
 *    default false — a check writes no tracked file.
 *  - `allowEmpty` (#500): a run that checked nothing gets `exitCode` 0, not 2 (`--allow-empty`).
 * `exitCode` is the code `dna check` exits with for the same inputs (core/exit-contract.mjs).
 */
export function buildCheckDocument(opts = {}) {
  return withParseCache(() => buildCheckDocumentIn(opts)) // #521: the steps of one call share one parse cache, and no call shares one with another
}
async function buildCheckDocumentIn({ root, audit = false, base = 'HEAD', configPath, only, onlyLabel = 'only', allFindings = false, allowEmpty = false, staged = false, record = false, writeState = true } = {}) {
  // A step name that is not a step selects nothing and would read as a clean run: named, nothing run.
  const onlyIssue = onlyProblem(only, onlyLabel)
  if (onlyIssue) return stoppedDocument('error', 1, onlyIssue, 'invalid-only')
  const want = (step) => !only || only.includes(step)
  // #225 — an explicit `config` path that does not exist fails the same loud, named way
  // `dna check --config=<path>` does: one structured error, never a crash. `dna check` stops on
  // it at the lint step only, so a run whose `only` leaves lint out goes on: each step reports
  // the config itself (cn fails on it; render and manifest read their own configs).
  let cfg = null
  try {
    cfg = loadConfig(root, configPath)
  } catch (e) {
    if (!(e instanceof ConfigNotFoundError) && !(e instanceof ConfigInvalidError)) throw e
    if (want('lint')) {
      if (e instanceof ConfigNotFoundError) return stoppedDocument('error', 1, e.message, 'config-not-found')
      return stoppedDocument('error', 1, `${e.message} — nothing was checked`, 'config-invalid') // #356
    }
  }
  // No identity: lint prints the seed message and `dna check` runs nothing else (exit 0).
  // #173 — `steps` is PRESENT, saying `not-run`: "the step reported nothing" and "the step
  // was never reached" must not look the same. #494 — a run whose `only` leaves lint out
  // runs its steps, as `dna check --only=…` does (each says what it found).
  if (!cfg && want('lint')) return stoppedDocument('no-identity', 0, 'No identity found — nothing to check. Run `dna start` in this project first.', 'no-identity')
  // This model is read for one thing — the "nearest on-grid value" hint on a LINT finding
  // (`hintFor`) — so it is built only on a run that lints. Whether its theme config was read
  // is reported by the lint step itself (`skipped.configLoad`).
  const model = want('lint') ? await buildModel(cfg, root) : null // config-load: reported by runLint as skipped.configLoad
  const runArgs = { root, audit, base, configPath }
  const raw = { lint: null, cn: null, render: null, manifest: null }
  const steps = {}
  // #500 — the exit contract (core/exit-contract.mjs), the same function `dna check` uses
  // (`checkRunExit`: 1 > 2 > 0, 2 only when no step checked anything); `nothingChecked` lists
  // the steps that checked nothing
  const requested = (step) => only?.includes(step) === true
  const codes = [], stepRuns = []
  const ran = (id, r) => { stepRuns.push({ id, result: r, requested: requested(id) }); return r }
  let result = {}
  const findings = []
  let omittedErrors = 0, omittedWarnings = 0
  if (want('lint')) {
    // #557 review — `staged` (a hook run, `DNA_HOOK=1` with no `--base`): the lint step judges the index, as `dna check` does
    result = raw.lint = ran('lint', await runLint({ ...runArgs, fixes: true, staged, ledger: record === true, stateOnly: writeState !== false && record !== true })) // #369: `fix` on each finding with an exact rewrite
    steps.lint = stepFrom(result)
    // Issue #257 — at most FINDINGS_DISPLAY_CAP lint findings of each severity (errors first,
    // then warnings, each in the order lint found them) unless `allFindings`. What is left out
    // is counted and reported as `findingsTruncated` — never dropped silently — and `summary`
    // keeps the full counts.
    const cap = allFindings ? Infinity : FINDINGS_DISPLAY_CAP
    const shown = (list) => (list.length > cap ? list.slice(0, cap) : list)
    for (const e of shown(result.errors)) findings.push(toFinding(e, 'error', model, cfg))
    for (const w of shown(result.warnings)) findings.push(toFinding(w, 'warn', model, cfg))
    omittedErrors = Math.max(0, result.errors.length - cap)
    omittedWarnings = Math.max(0, result.warnings.length - cap)
  } else steps.lint = { status: 'not-run' }
  if (want('cn')) steps.cn = cnStep(raw.cn = ran('cn', await runCheckCn({ root, configPath })))
  else steps.cn = { status: 'not-run' }
  // `dna check` runs no further step once one has said there is no identity (cn, render — lint
  // stopped the run above): the steps after it are not run, and say why
  const noIdentity = () => [raw.cn, raw.render].some((r) => r?.status === 'no-identity')
  if (want('render') && noIdentity()) steps.render = { status: 'not-run', reason: 'no-identity' }
  else if (want('render')) {
    const render = await optional('../render/rendered.mjs')
    if (!render) { steps.render = stepUnavailable(); if (requested('render')) codes.push(1) }
    else {
      raw.render = ran('render', await render.runRendered({ root, audit, base, requested: requested('render') }))
      findings.push(...(raw.render.findings ?? []))
      steps.render = renderStep(raw.render)
    }
  } else steps.render = { status: 'not-run' }
  if (want('manifest') && noIdentity()) steps.manifest = { status: 'not-run', reason: 'no-identity' }
  else if (want('manifest')) {
    const figma = await optional('../figma/index.mjs')
    if (!figma) { steps.manifest = stepUnavailable(); if (requested('manifest')) codes.push(1) }
    else {
      raw.manifest = ran('manifest', await figma.runCheckManifest({ root }))
      findings.push(...(raw.manifest.findings ?? []))
      steps.manifest = manifestStep(raw.manifest)
    }
  } else steps.manifest = { status: 'not-run' }
  // Overall status: when lint ran, lint's own status, upgraded to 'fail' if another step
  // failed and lint itself had not (as `dna_check` always reported it). When lint did not run,
  // the steps that did: any failure — a `fail`, or an `error` (cn and render cannot read the
  // ds-lint config) — -> fail; else any pass -> pass; else (everything that ran was
  // no-op/unavailable, or nothing ran at all) -> no-op, never pass — a path that did no work
  // never looks like success.
  const others = ['cn', 'render', 'manifest']
  const otherFailed = others.some((id) => raw[id]?.status === 'fail')
  let status
  if (want('lint')) status = otherFailed && result.status !== 'fail' ? 'fail' : result.status
  else {
    const ranStatuses = others.filter(want).map((s) => steps[s]?.status)
    if (!ranStatuses.length) status = 'no-op'
    else if (others.some((id) => raw[id]?.status === 'fail' || raw[id]?.status === 'error')) status = 'fail'
    else if (ranStatuses.includes('pass')) status = 'pass'
    else status = 'no-op'
  }
  const payload = {
    mode: audit ? 'audit' : `${staged && !audit ? 'staged' : 'diff'} vs ${base}`, // #557 review — a hook run judges the index
    // #664 — the identity's declared values the code now declares otherwise, and the refresh: near
    // the top, so a payload cut short by the client still carries it
    ...(result?.identityOutOfDate ? { identityOutOfDate: result.identityOutOfDate } : {}),
    // ALWAYS present, one key per step: `{ status: 'pass' | 'no-op' | 'fail' | 'unavailable' |
    // 'not-run', reason?, routes?, checked?, notices?, pairs?, failingPairs?, ... }`.
    steps,
  }
  const stepResults = CHECK_STEPS.map((id) => stepResultOf(id, steps[id], raw[id], requested(id)))
  // `findings`/`summary` are the findings of the steps that RAN (#443): a step ran when its
  // status is pass or fail; a run in which none did has them ABSENT — never an empty list
  // standing in for a check that did not happen; `steps` says why.
  if (want('lint') || ['cn', 'render', 'manifest'].filter(want).some((s) => ['pass', 'fail'].includes(steps[s]?.status))) {
    const errors = findings.filter((f) => f.severity === 'error').length + omittedErrors
    const warnings = findings.filter((f) => f.severity === 'warn').length + omittedWarnings
    payload.summary = { errors, warnings }
    payload.findings = findings
    // Issue #257 — present only when lint findings were left out of `findings`.
    if (omittedErrors || omittedWarnings) {
      payload.findingsTruncated = {
        limitPerSeverity: FINDINGS_DISPLAY_CAP,
        omitted: { errors: omittedErrors, warnings: omittedWarnings },
        log: result.findingsLog?.file ?? null,
        runId: result.findingsLog?.runId ?? null,
        message: `"findings" holds the first ${FINDINGS_DISPLAY_CAP} lint finding(s) of each severity; ${omittedErrors} error(s) and ${omittedWarnings} warning(s) more are not in this payload. "summary" counts all of them, and every one is in ${result.findingsLog?.file ?? 'the log'} under this run's runId.`,
      }
    }
  }
  // What `runLint` reports beside its findings, each present only when it applies (the MCP
  // tool description and the README name each one). `writeFailures` is the one that sets
  // `status` (lint's `error`, above); none of the others does.
  for (const key of [
    'staleness', 'stalenessNotChecked', 'stalenessNotCheckedFix', 'stalenessNotCounted', 'skipped', 'tokenModes', 'typescript', 'lastAudit',
    'agentBlockWarning', 'identityTrackingWarning', 'identityDuplicateKeys', 'identityUnreadValues', 'identityUnreadText', 'pinnedValues',
    'unreviewedValues', 'unreadClassExpressions', 'unreadStyling', 'offGridTopValues', 'inventoryDriftWarning', 'deadLedgerPathsWarning', 'stateWarning',
    'malformedLedgerLines', 'rulesUpgradeNotice', 'decisionsNotRecorded', 'usageNotRecorded', 'ruleWarnings', 'rulesNotRun', 'outsideProject', 'ignoreBlocks', 'unreasonedIgnores', 'writeFailures', 'vendored', 'generated', 'renderTargets', 'testFiles', 'bundledFiles', 'blockPolicy', 'notReadUnsafe',
  ]) {
    if (key === 'stalenessNotCheckedFix') { if (result.stalenessNotChecked) payload.stalenessNotCheckedFix = result.stalenessNotCheckedFix; continue }
    if (result[key]) payload[key] = result[key]
  }
  // #554 — learned engine, diff and hook mode: the findings on changed lines whose value's count did
  // not rise (never blocking, in the shape of `findings`), and the counts of new and existing ones
  if (result.countRose) {
    payload.countRose = result.countRose
    payload.existing = (result.existing ?? []).map((e) => toFinding(e, e.severity, model, cfg))
  }
  // #500 — present only when a step checked nothing: which, and why (`exitCode` is 2 for it, 0
  // with `allowEmpty`)
  const ended = checkRunExit(stepRuns, { failures: codes, allowEmpty })
  if (ended.entries.length) payload.nothingChecked = ended.entries
  return documentOf(status, ended.code, payload, stepResults)
}

/**
 * Write `doc` as `JSON.stringify(doc, null, 2) + '\n'` — the same bytes — through `write`,
 * without building the whole text as one string: each element of a top-level list is
 * serialised on its own, and the text is handed to `write` in chunks of about 64 KB. A run
 * with every finding (`--all-findings`) on a very large repository never holds two copies
 * of its findings, and never meets the longest string JavaScript can hold.
 */
export function writeJsonDocument(doc, write) {
  const CHUNK = 64 * 1024
  let buf = ''
  const out = (s) => { buf += s; if (buf.length >= CHUNK) { write(buf); buf = '' } }
  const indented = (value, pad) => JSON.stringify(value, null, 2).replace(/\n/g, `\n${pad}`)
  const keys = Object.keys(doc).filter((k) => doc[k] !== undefined && typeof doc[k] !== 'function')
  out('{')
  keys.forEach((k, i) => {
    out(`${i ? ',' : ''}\n  ${JSON.stringify(k)}: `)
    const v = doc[k]
    if (Array.isArray(v) && v.length) {
      out('[')
      v.forEach((el, j) => out(`${j ? ',' : ''}\n    ${el === undefined || typeof el === 'function' ? 'null' : indented(el, '    ')}`))
      out('\n  ]')
    } else out(indented(v, '  '))
  })
  out(keys.length ? '\n}\n' : '}\n')
  if (buf) write(buf)
}
