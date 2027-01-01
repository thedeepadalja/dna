import { readProjectText } from './safe-read.mjs'
import { resolveLedgerPath, statePathFor } from './lint.mjs'
import { writeFileSafe } from './safe-write.mjs' // #653
/**
 * gitignore writer — `dna start` proposes (#329: asked in a terminal, made with `--yes`,
 * otherwise printed — see core/consent.mjs) that the consumer project's `.gitignore` covers the
 * two `.dna/*` files that are genuinely local-only derived state: `log.jsonl` (per-run
 * violation noise) and `state.json` (a severity cache, see core/lint.mjs). It does NOT
 * ignore the whole `.dna/` directory — `identity.yaml` (the shared system record) and
 * `decisions.jsonl` (the append-only trust-decision ledger) are meant to be committed so
 * a new teammate can see them; see README.md's "What to commit" section for the full
 * reasoning.
 *
 * Unlike agent-instructions.mjs's CLAUDE.md/AGENTS.md writer, this does NOT use the
 * delimiter-block pattern. A `.gitignore` line is trivially idempotent to check for on
 * its own — `.dna/log.jsonl` either already appears in the file or it doesn't — so a
 * whole marker-scoped region would be machinery this doesn't need. Each of the two
 * lines is added independently (a project that already hand-ignores one but not the
 * other still gets exactly the missing one appended, not a redundant duplicate block).
 *
 * Never destroys existing content: a fresh file gets a small header comment plus the
 * two lines; an existing file keeps everything it had, gets only the missing line(s)
 * appended after a blank-line separator. Re-running (e.g. `dna start --force`) is a
 * no-op once both lines are present — this is what keeps repeated `dna start` calls
 * from accumulating duplicate `.gitignore` lines.
 */
export const GITIGNORE_ENTRIES = ['.dna/log.jsonl', '.dna/state.json']

/**
 * Issue #354 — the two local-only ledger files as THIS project's config places them:
 * `{ entries, outside }`. They come from the functions `dna check` writes them with
 * (`resolveLedgerPath`, `statePathFor`), so `ledgerDir`, `logFile` and `stateFile` are
 * honoured exactly as the writers honour them. A file inside the project is an `entries`
 * line (root-relative, `/`-separated, like the default `.dna/log.jsonl`); a file outside it
 * (a ledger configured by an absolute path elsewhere, or a `..` path, #314) cannot be a
 * line of this project's `.gitignore`: it is returned in `outside` by its real path, so
 * the caller names it instead of proposing it. With no ledger settings the result is
 * `GITIGNORE_ENTRIES` itself.
 */
export function ledgerGitignoreEntries(ROOT, cfg, path) {
  const ledgerDir = (cfg ?? {}).ledgerDir || '.dna'
  const places = [
    resolveLedgerPath(ROOT, (cfg ?? {}).logFile || `${ledgerDir}/log.jsonl`),
    statePathFor(ROOT, { ...(cfg ?? {}), ledgerDir }),
  ]
  const entries = [], outside = []
  for (const abs of places) {
    const rel = path.relative(ROOT, abs)
    // outside: the project itself, `..` or `../x` (a name that merely STARTS with `..`, like
    // `..ledger`, is a directory inside), or another drive/root
    if (rel === '' || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) outside.push(abs)
    else entries.push(ignorePattern(rel.split(path.sep).join('/')))
  }
  return { entries, outside }
}

/**
 * Issue #354 (review) — `rel`, a root-relative `/`-separated path, as an ignore line that
 * matches that one file and nothing else. A pattern with no `/` in it matches at ANY depth
 * (`state.json` would ignore `app/store/state.json`), so a root-level file gets a leading
 * `/`; a pattern with a `/` is already anchored to the ignore file's directory (`.dna/log.jsonl`
 * is unchanged). Characters git reads as pattern syntax are escaped: `\`, `*`, `?`, `[`, a
 * leading `#` (a comment) or `!` (a negation), and trailing spaces (which git drops unless
 * escaped). A name with none of them is returned as it was.
 */
export function ignorePattern(rel) {
  let p = rel.replace(/[\\*?[]/g, '\\$&')
  p = p.replace(/ +$/, (sp) => '\\ '.repeat(sp.length))
  if (!p.includes('/')) return '/' + p
  return p.replace(/^[#!]/, '\\$&')
}

/**
 * Compute the next content for `.gitignore` given its current content (or null if the
 * file doesn't exist yet). Checks each entry as an exact line match (ignoring leading/
 * trailing whitespace per line) so a project that already has the entry — written by
 * hand, in any order, anywhere in the file — is left untouched for that line.
 */
export function withGitignoreEntries(existingContent, entries = GITIGNORE_ENTRIES) {
  if (existingContent == null) {
    // (#354: for a project whose ledger is elsewhere the header names the files it ignores)
    const isDefault = entries.length === GITIGNORE_ENTRIES.length && entries.every((e, i) => e === GITIGNORE_ENTRIES[i])
    if (!entries.length) return null
    return (isDefault ? [
      '# @calibrate-ds/dna — local-only derived state (see .dna/README or the package',
      "# README's \"What to commit\" section: identity.yaml and decisions.jsonl ARE",
      '# meant to be committed; only these two are not)',
      ...entries,
      '',
    ] : [
      '# @calibrate-ds/dna — local-only derived state (see the package',
      "# README's \"What to commit\" section: identity.yaml and decisions.jsonl ARE",
      `# meant to be committed; only ${entries.join(' and ')} ${entries.length === 1 ? 'is' : 'are'} not)`,
      ...entries,
      '',
    ]).join('\n')
  }

  const existingLines = new Set(existingContent.split('\n').map((l) => l.trim()))
  const missing = entries.filter((e) => !existingLines.has(e))
  if (!missing.length) return existingContent

  const sep = existingContent.endsWith('\n') ? '' : '\n'
  const blankSep = existingContent.endsWith('\n\n') || existingContent === '' ? '' : '\n'
  return existingContent + sep + blankSep + missing.join('\n') + '\n'
}

/**
 * Write/append the two ledger entries into the consumer project's `.gitignore`. Returns
 * the path (relative to ROOT) that was written, or null if the file already covered
 * both entries and nothing changed (so callers can skip logging a no-op write).
 */
export function writeGitignoreEntries(ROOT, fs, path, cfg) {
  const gitignorePath = path.join(ROOT, '.gitignore')
  const existing = fs.existsSync(gitignorePath) ? readProjectText(gitignorePath) : null
  const next = withGitignoreEntries(existing, ledgerGitignoreEntries(ROOT, cfg, path).entries)
  if (next === existing) return null
  writeFileSafe(ROOT, gitignorePath, next) // #653: contained in the repository, never through a link at the final name
  return path.relative(ROOT, gitignorePath)
}

/**
 * Issue #329 — what `writeGitignoreEntries` would write, without writing it:
 * `{ file, abs, before, after }` (`before` is `null` when there is no `.gitignore`;
 * `after === before` when both entries are already there). `dna start` turns this into
 * a proposal the human accepts or declines (core/consent.mjs).
 */
export function planGitignoreEntries(ROOT, fs, path, cfg) {
  const gitignorePath = path.join(ROOT, '.gitignore')
  // #653 — a `.gitignore` dna may not read (a link leading out of the repository, a FIFO) is a
  // proposal it refuses by name (`guard`, core/consent.mjs), never a stack trace after the identity
  let before = null, unreadable = null
  try { before = fs.existsSync(gitignorePath) ? readProjectText(gitignorePath) : null } catch (e) {
    unreadable = `.gitignore ${e?.code === 'EDNAUNSAFE' ? `is ${e.why}` : `could not be read (${e?.code ?? e?.message})`}, so dna did not write it`
  }
  const { entries, outside } = ledgerGitignoreEntries(ROOT, cfg, path)
  return { file: path.relative(ROOT, gitignorePath), abs: gitignorePath, before, after: withGitignoreEntries(before, entries), entries, outside, ...(unreadable ? { guard: () => unreadable } : {}) }
}
