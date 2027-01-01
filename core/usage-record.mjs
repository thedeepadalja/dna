/**
 * Issue #723 (3) — `dna check --audit --record` writes `.dna/usage.json` (the learned engine's usage
 * counts, which the README says to commit) from the files on disk: an untracked scratch file's values
 * went into it, so a convention could be learned from code that never landed.
 *
 * The behaviour chosen: on a tree where a file whose values the counts hold is untracked, or differs
 * from HEAD (staged or not), the counts are NOT written, and those files are named (with the
 * command that clears it). Why refusing, not "count only tracked files":
 *   - "only tracked files" still counts a tracked file's uncommitted edits (its working-tree text is
 *     what dna read), so the counts would still hold code that never landed;
 *   - reading each file at HEAD instead would make the written counts describe another tree than the
 *     one this run judged — the run's verdicts and the file it writes would disagree (#247's law:
 *     two readers of one source never disagree);
 *   - refusing keeps one tree: what is written is what this run counted, and it is exactly the
 *     committed code. The check itself still runs and reports as always; only the write is held.
 * A file with no style value in the counts (a README, a test skipped as usage) never holds the write.
 *
 * Not a git repository: there is no "committed" to compare with. The counts are written as before,
 * and a line says they are of every file on disk (never a silent green). Git not answering is named
 * and nothing is written.
 */
import { gitTry } from './git.mjs'
import { repoPlace } from './hook.mjs'
import { escapeName } from './safe-read.mjs'
import { USAGE_PATH } from './dna-state.mjs'

const SHOWN = 8

/** The project-relative files the usage counts hold a value from. */
export function usageFiles(usage) {
  const files = new Set()
  for (const e of usage?.entries?.values?.() ?? []) for (const f of e.files ?? []) files.add(f)
  return [...files].sort()
}

/**
 * → `{ ok: true }` (write), `{ ok: true, note }` (write, and say this), or `{ ok: false, problem,
 * uncommitted? }` (do not write; `problem` the sentence, `uncommitted` the files).
 */
export function usageRecordCheck(ROOT, usage) {
  const place = repoPlace(ROOT)
  if (place.status !== 'top' && place.status !== 'subdir') {
    if (place.status === 'git-error' && !place.missing) return { ok: false, problem: `git could not say whether this is a repository (${place.message ?? place.reason ?? 'no answer'}), so dna cannot tell committed code from uncommitted files — ${USAGE_PATH} not written` }
    return { ok: true, note: `not a git repository: the usage counts in ${USAGE_PATH} are of every file on disk (dna cannot tell committed code from scratch files here)` }
  }
  const files = usageFiles(usage)
  if (!files.length) return { ok: true }
  const tracked = gitTry(['ls-files', '-z', '--'], ROOT)
  if (!tracked.ok) return { ok: false, problem: `${tracked.message} — dna cannot tell which counted files are committed, so ${USAGE_PATH} is not written` }
  const trackedSet = new Set(tracked.out.split('\0').filter(Boolean))
  let changed = new Set()
  const diff = gitTry(['diff', '--name-only', '-z', '--no-renames', '--relative', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', 'HEAD', '--'], ROOT)
  if (!diff.ok) {
    // no commit yet: every counted file is uncommitted
    const head = gitTry(['rev-parse', '--verify', '--quiet', 'HEAD'], ROOT)
    if (head.ok) return { ok: false, problem: `${diff.message} — dna cannot tell which counted files are committed, so ${USAGE_PATH} is not written` }
    changed = new Set(files)
  } else changed = new Set(diff.out.split('\0').filter(Boolean))
  const uncommitted = files.filter((f) => !trackedSet.has(f) || changed.has(f))
  if (!uncommitted.length) return { ok: true }
  const shown = uncommitted.slice(0, SHOWN).map((f) => `${escapeName(f)}${trackedSet.has(f) ? '' : ' (untracked)'}`).join(', ')
  return {
    ok: false,
    uncommitted,
    problem: `${uncommitted.length} file${uncommitted.length === 1 ? ' whose values the counts hold is' : 's whose values the counts hold are'} not committed: ${shown}${uncommitted.length > SHOWN ? `, … and ${uncommitted.length - SHOWN} more (\`dna check --json\` lists them all in usageNotRecorded.uncommitted)` : ''} — \`--record\` writes ${USAGE_PATH} only from committed code, so it was not written; commit them, or set them aside (git stash -u), then run \`dna check --audit --record\` again`,
  }
}
