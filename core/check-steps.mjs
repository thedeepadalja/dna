/**
 * Issue #352 (review) — the steps `dna check` runs, and what `--only` / the MCP `only` input
 * may name. One list, read by the CLI and by `dna_check`, so they cannot disagree about what
 * a step is.
 *
 * A name that is not a step used to select nothing: `dna check --only=lnt` ran no step at all,
 * printed nothing and exited 0, so a typo in a CI file was a gate that always passed. It is
 * now a named failure that runs nothing.
 */
export const CHECK_STEPS = ['lint', 'cn', 'render', 'manifest']
/**
 * #662 — steps the human `dna check` runs only when `--only` names them: `similar` (the
 * pre-commit hook asks for it with DNA_HOOK_SIMILAR=1 instead). Not part of a bare `dna check`, and not of the
 * `--json` document or `dna_check` (those keep CHECK_STEPS; `dna similar` / `dna_similar` give
 * its findings).
 */
export const NAMED_ONLY_STEPS = ['similar']
export const CLI_STEPS = [...CHECK_STEPS, ...NAMED_ONLY_STEPS]

/**
 * `null` when every item of `items` is a step; otherwise the sentence that names each item
 * that is not (once each, in order, an empty item as `(empty)`) and lists the valid steps.
 * An empty item (`lint,,cn`, `--only=,`) is NOT ignored: it is a mistake in the list, and
 * saying so costs one line. `what` is how the caller spells the input (`--only`, `only`).
 */
export function onlyProblem(items, what = '--only', steps = CHECK_STEPS) {
  if (!Array.isArray(items)) return null
  const bad = []
  for (const item of items) {
    const name = item === '' ? '(empty)' : JSON.stringify(item)
    if (!steps.includes(item) && !bad.includes(name)) bad.push(name)
  }
  if (!bad.length) return null
  // #662 — a step the human `dna check` runs but this one does not (`similar` in --json / dna_check)
  const elsewhere = steps === CHECK_STEPS && items.some((i) => NAMED_ONLY_STEPS.includes(i)) ? ` (similar runs in the human \`dna check --only=…,similar\` and in \`dna similar\`, not in ${what === 'only' ? 'dna_check' : '--json'})` : ''
  return `${what} names ${bad.length === 1 ? 'a step' : 'steps'} dna does not have: ${bad.join(', ')}. The steps are ${steps.join(', ')} (separate several with commas, no empty items)${elsewhere}; nothing was run`
}
