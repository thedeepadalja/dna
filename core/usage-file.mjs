/**
 * Issue #538 (M3, ADR-0006 §2 Persistence) — `.dna/usage.json` on disk: the learned engine's
 * usage counts as structured JSON with a `version` key (core/learn.mjs `usageToJSON`).
 *   - `writeUsage` writes it (`dna start`, refreshed by `dna check --audit`);
 *   - `readUsage` loads it as Maps (core/model.mjs, learned engine only).
 * The file goes through the same link checks as the other `.dna` files (core/dna-state.mjs
 * `usageLinkProblem`): a `.dna` or a `usage.json` that is a link leading outside the project, a
 * dangling link or a loop is never read or written through. Kept apart from core/usage.mjs (the
 * counting walk) so the model can load it without importing the scan scope.
 */
import { readProjectText } from './safe-read.mjs'
import path from 'node:path'
import { usageText, usageFromJSON } from './learn.mjs'
import { usageLinkProblem, usageKindProblem, USAGE_PATH } from './dna-state.mjs'
import { writeFileAtomic } from './atomic-write.mjs'
import { makeDirFor, writeFailureText } from './safe-write.mjs'
import { parseJsonText } from './json-text.mjs'

export { USAGE_PATH }

/** Writes `usage` to `<root>/.dna/usage.json`. `{ written: true, path }`, or `{ written: false,
 *  problem }`: a link the file must not be written through, or the system's error. */
export function writeUsage(root, usage) {
  const problem = usageLinkProblem(root) ?? usageKindProblem(root) // #613: never written into a FIFO
  if (problem) return { written: false, path: USAGE_PATH, problem }
  try {
    makeDirFor(root, USAGE_PATH) // #653: contained in the repository, no directory made on the way to a refused place
    writeFileAtomic(path.join(root, USAGE_PATH), usageText(usage), { root })
    return { written: true, path: USAGE_PATH }
  } catch (e) {
    return { written: false, path: USAGE_PATH, problem: `${USAGE_PATH} could not be written (${writeFailureText(e)})` }
  }
}

/** `<root>/.dna/usage.json` loaded: `{ usage }` (Maps, core/learn.mjs `usageFromJSON`), `{ usage:
 *  null }` when there is no such file, or `{ usage: null, problem }`: a link it must not be read
 *  through, unreadable, not JSON, or not the shape this dna writes. */
export function readUsage(root) {
  const problem = usageLinkProblem(root) ?? usageKindProblem(root) // #613
  if (problem) return { usage: null, problem }
  const file = path.join(root, USAGE_PATH)
  let text
  try { text = readProjectText(file) } catch (e) {
    if (e?.code === 'ENOENT') return { usage: null }
    return { usage: null, problem: `${USAGE_PATH} could not be read (${e?.code ?? e?.message ?? e})` }
  }
  let data
  try { data = parseJsonText(text, USAGE_PATH) } catch (e) { return { usage: null, problem: `${USAGE_PATH} is not valid JSON (${e?.message ?? e})` } }
  const r = usageFromJSON(data)
  return r.problem ? { usage: null, problem: `${USAGE_PATH} is not read: ${r.problem}` } : { usage: r.usage }
}
