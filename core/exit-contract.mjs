/**
 * Issue #500 — dna's exit contract (ADR-0006 §6), in one place, so `dna check`, `dna check
 * --json`, the MCP `dna_check` tool and the single-purpose commands (`figma diff`, `shapes`,
 * `similar`, `inventory`) all answer the same way:
 *
 *   0  checked and clean (findings below error level included), or a diff with no changed
 *      file dna reads ("nothing changed to check");
 *   1  findings at error level, or a real failure (a config that cannot be read, a bad flag,
 *      a module that is not installed, a write that failed, …);
 *   2  dna was expected to read something and could not: no step of the run checked anything,
 *      and at least one step that had to check something checked nothing.
 *
 * Exit 2 is decided for the RUN, not per step (`checkRunExit`):
 *   - each step that ran is `checked` (it checked something: a pass or a fail), `answered` (a
 *     diff run that found nothing to check in what changed — a real answer), `empty` (it had to
 *     check something and checked nothing), or none of these (a step `--only` did not name
 *     that is not configured; no identity);
 *   - the run exits 2 only when there is an `empty` step and no step `checked` or `answered`.
 *     Otherwise the empty steps are named on a closing `ℹ` line and the exit code is the
 *     other steps'.
 * Which steps can be `empty`: lint with `--audit` (0 files examined or 0 declarations), and a
 * cn, render or manifest step `--only` names (a no-op, or a render run that verified 0
 * elements). A diff run's lint is never empty: changed files dna is meant to read and could not
 * (no TypeScript, a parse error, a `.vue` no reader reads) are `answered` and named on a `⚠`
 * line, so a pre-commit hook written by 0.2.30 or earlier never blocks for them; a render step
 * with no render code changed is `answered` too.
 *
 * Precedence: 1 outranks 2, and 2 outranks 0 (`combineExitCodes`).
 *
 * `--allow-empty` turns 2 into 0 (the behaviour before 0.2.31). A pre-commit hook run
 * (`DNA_HOOK=1`, written by `dna hook install`) always behaves as if it were given.
 *
 * A first run with no identity (`status: 'no-identity'`) is not "nothing checked" in this
 * sense: it prints the seed message and exits 0, by design (packages/dna/CLAUDE.md, Isolation).
 *
 * The step functions themselves (`runLint`, `runCheckCn`, …) keep returning `code: 0` for a
 * no-op: their result objects are the library contract. The mapping to 2 is made here, by the
 * layer that knows whether a step was asked for.
 */

export const EXIT_CLEAN = 0
export const EXIT_FAILED = 1
export const EXIT_EMPTY = 2

/** The flag that restores exit 0 for "checked nothing". */
export const ALLOW_EMPTY_FLAG = '--allow-empty'

/** True for a run made by the pre-commit hook `dna hook install` writes (#499's `DNA_HOOK=1`). */
export const isHookEnv = (env = process.env) => env.DNA_HOOK === '1'

/** One exit code from several: any code other than 0 and 2 (a failure) wins, the highest of
 *  them; else 2 when any code is 2; else 0. */
export function combineExitCodes(codes) {
  let failed = 0, empty = false
  for (const c of codes) {
    if (c === EXIT_EMPTY) empty = true
    else if (c) failed = Math.max(failed, c)
  }
  return failed || (empty ? EXIT_EMPTY : EXIT_CLEAN)
}

/** What one `dna check` step result says about the run: `{ state, entry? }`, state one of
 *  `checked`, `answered`, `empty`, `none`; `entry` (for `answered` and `empty`) is
 *  `{ step, reason, requested, ...counts }`, the item `nothingChecked` carries. */
export function classifyCheckStep(id, result, { requested = false } = {}) {
  if (result == null || typeof result !== 'object') return { state: 'none' }
  if (result.status === 'pass' || result.status === 'fail') {
    if (id === 'render' && result.status === 'pass' && result.elements === 0 && requested) return { state: 'empty', entry: { step: id, reason: 'no-elements-verified', requested } }
    return { state: 'checked' }
  }
  if (result.code) return { state: 'none' } // a failure: its code decides the run
  if (result.status !== 'no-op') return { state: 'none' } // no-identity, …
  if (id === 'lint') {
    const examined = result.coverage?.examined ?? 0, skipped = result.coverage?.skipped ?? 0
    const reason = result.emptyReason ?? (examined === 0 ? 'no-files-examined' : 'no-declarations')
    if (reason === 'nothing-changed') return { state: 'answered', entry: { step: 'lint', reason, requested } }
    // a diff whose changed files dna is meant to read were not examined: named (a ⚠ line, and the
    // files here), never exit 2 — a diff run answers for what changed (#500 round 3)
    if (reason === 'changed-files-unexamined') return { state: 'answered', entry: { step: 'lint', reason, requested, unexamined: [...(result.changedUnexamined ?? [])] } }
    return { state: 'empty', entry: { step: 'lint', reason, requested, examined, skipped } }
  }
  // #662 — the hook's similar step in a diff: nothing it reads changed (or similar is turned off in
  // the config) is no gap; its own line says so, and it never decides the run
  if (id === 'similar' && (result.reason === 'no-changes' || result.reason === 'disabled')) return { state: 'none' }
  // render in a diff run with no render code changed is the same answer (#500 round 3)
  if (id === 'render' && result.reason === 'no-changes') return requested ? { state: 'answered', entry: { step: id, reason: result.reason, requested } } : { state: 'none' }
  if (!requested) return { state: 'none' }
  return { state: 'empty', entry: { step: id, reason: result.reason ?? 'no-op', requested } }
}

/** The run's exit from its steps: `steps` is `[{ id, result, requested }]` in step order,
 *  `failures` extra codes (a module `--only` asks for that is not installed, `--fix` changes not
 *  written). Returns `{ code, runEmpty, entries }`: `entries` the steps that checked nothing
 *  (`answered` ones included), `runEmpty` true when the run as a whole checked nothing. */
export function checkRunExit(steps, { failures = [], allowEmpty = false } = {}) {
  const byId = new Map()
  for (const s of steps) byId.set(s.id, s) // a later result for a step replaces it (the --fix re-check)
  const codes = [...failures]
  let satisfied = false, empty = false
  const entries = []
  for (const { id, result, requested } of byId.values()) {
    const code = typeof result === 'number' ? result : (result?.code ?? 0)
    if (code) codes.push(code)
    const c = classifyCheckStep(id, result, { requested })
    if (c.state === 'checked' || c.state === 'answered') satisfied = true
    if (c.state === 'empty') empty = true
    if (c.entry) entries.push(c.entry)
  }
  const runEmpty = empty && !satisfied
  if (runEmpty && !allowEmpty) codes.push(EXIT_EMPTY)
  return { code: combineExitCodes(codes), runEmpty, entries }
}

/** The code a run that checked nothing exits with. */
export const emptyExit = (allowEmpty) => (allowEmpty ? EXIT_CLEAN : EXIT_EMPTY)

/** How a run that checked nothing ends, as a sentence: the exit code it gets, and how to get
 *  the other one. `why`: `'flag'` (`--allow-empty`), `'hook'` (a hook run), or null. */
export function emptyExitText(allowEmpty, why = allowEmpty ? 'flag' : null) {
  if (!allowEmpty) return `exit ${EXIT_EMPTY} (pass ${ALLOW_EMPTY_FLAG} to exit 0 when nothing is checked)`
  return why === 'hook' ? 'exit 0 (a pre-commit hook run, DNA_HOOK=1, never fails for checking nothing)' : `exit 0 (${ALLOW_EMPTY_FLAG})`
}

/** One entry of `classifyCheckStep` as a phrase. */
function emptyPhrase(e) {
  if (e.step === 'lint') {
    if (e.reason === 'nothing-changed') return 'lint: no changed file holds anything dna reads'
    if (e.reason === 'changed-files-unexamined') return `lint: ${e.unexamined.length} changed file(s) not checked (named above)`
    return e.reason === 'no-files-examined' ? `lint examined 0 files (skipped ${e.skipped})` : `lint checked 0 declarations (examined ${e.examined} · skipped ${e.skipped})`
  }
  if (e.reason === 'no-elements-verified') return `${e.step} was asked for with --only and verified 0 elements`
  if (e.step === 'render' && e.reason === 'no-changes') return 'render: no render code changed'
  return `${e.step} was asked for with --only and checked nothing (${e.reason})`
}

/** The closing line of a `dna check` run in which a step checked nothing, or null when none did. */
export function checkEmptyLine({ runEmpty, entries }, allowEmpty, why) {
  if (!entries.length) return null
  const list = entries.map(emptyPhrase).join('; ')
  if (runEmpty) return `${allowEmpty ? 'ℹ' : '✗'} dna check — nothing was checked: ${list} — ${emptyExitText(allowEmpty, why)}`
  return `ℹ dna check — ${list} — this does not change the exit code`
}

/** The closing line of a single-purpose command (`dna figma diff`, `dna shapes`, …) that
 *  checked nothing. */
export function commandEmptyLine(command, allowEmpty) {
  return `${allowEmpty ? 'ℹ' : '✗'} ${command} checked nothing — ${emptyExitText(allowEmpty)}`
}
