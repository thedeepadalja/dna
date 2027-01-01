/**
 * Issue #329 / ADR-0002 — `dna start` asks before it changes a file outside `.dna/`.
 *
 * `dna start` used to write `CLAUDE.md`/`AGENTS.md`, `.gitignore` and the user's
 * `ds-lint.config.json` (a starter one, or `inventory.dirs` added to an existing one)
 * on every run, and said so only afterwards. Those files belong to the human
 * (packages/dna/CLAUDE.md, "a destructive write"). Each such write is now a PROPOSAL —
 * the file, created or edited, its content before and after — and is settled one of
 * four ways:
 *
 *   - `up-to-date` — the file already has exactly that content: nothing is written (its
 *     mtime does not move), and the run says `already up to date`;
 *   - `written`    — `--yes` was given, or the human answered yes at the prompt;
 *   - `declined`   — the human answered anything else, or closed the input (EOF,
 *     Ctrl-C/Ctrl-D): the default is No, and nothing is written;
 *   - `proposed`   — no one to ask (not an interactive terminal: CI, an agent's shell,
 *     piped output): nothing is written, and the change is printed with the command
 *     that applies it. Never waits for input.
 *
 * Asking goes through an injected `ask(question) → Promise<string|null>` (`null` is
 * end of input), so the prompt logic is tested without a terminal; `ttyAsker` is the
 * real one, used by `bin/dna.mjs` only when stdin AND stdout are both a TTY. A library
 * caller that passes neither `yes` nor `ask` gets the non-interactive behaviour.
 *
 * Writes inside `.dna/` (the identity) never go through here.
 */
import { readProjectText } from './safe-read.mjs'
import fs from 'node:fs'
import { writeTarget, writeFileSafe } from './safe-write.mjs'

/** #653 — why `p.abs` must not be written (`writeTarget`'s sentence), or null. */
function writeRefusal(p) {
  try { writeTarget(p.root ?? null, p.abs, { userPath: !!p.userPath }); return null } catch (e) { if (e?.code === 'EDNAUNSAFEWRITE') return e.message; throw e }
}
import readline from 'node:readline'
import { unguarded, escapeOutput } from './output.mjs'

/** True for `y` / `yes` in any case; everything else (including an empty line) is No. */
export function isYes(answer) {
  return typeof answer === 'string' && /^\s*y(es)?\s*$/i.test(answer)
}

/** Interactive means both ends are a terminal: a prompt nobody can see, or answer, is never shown. */
export function isInteractive(stdin = process.stdin, stdout = process.stdout) {
  return !!(stdin && stdin.isTTY && stdout && stdout.isTTY)
}

/**
 * The real prompt: one readline interface over `input`/`output` for every question of a
 * run, opened at the first question (so nothing is read from the terminal before dna has
 * something to ask). Lines are queued, so an answer typed ahead is not lost — each
 * question takes the next line. End of input (Ctrl-D) and Ctrl-C both close it, which
 * answers this question and every later one with `null` (No): never a hang, never a write.
 */
export function ttyAsker({ input = process.stdin, output = unguarded(process.stdout) } = {}) { // #704: readline's own cursor sequences pass; the question is escaped below
  let rl = null, closed = false
  const lines = [], waiting = []
  const open = () => {
    rl = readline.createInterface({ input, output, terminal: !!output.isTTY })
    rl.on('line', (l) => (waiting.length ? waiting.shift()(l) : lines.push(l)))
    rl.on('close', () => { closed = true; for (const w of waiting.splice(0)) w(null) })
    rl.on('SIGINT', () => { output.write('\n'); rl.close() })
  }
  return {
    ask: (question) => new Promise((resolve) => {
      if (closed) return resolve(null)
      if (!rl) open()
      rl.setPrompt(escapeOutput(question)) // as readline's prompt, so line editing redraws it; #704: a file name in it escaped
      rl.prompt()
      if (lines.length) resolve(lines.shift())
      else waiting.push(resolve)
    }),
    close: () => { if (rl && !closed) rl.close(); closed = true },
  }
}

/**
 * The exact lines that change, as `- old` / `+ new`: the lines both versions share at the
 * start and at the end are left out. A line is compared WITH its line ending, so a last
 * line that gains a newline shows as changed — that is a change to the file.
 */
export function changedLines(before, after) {
  const split = (t) => (t ? t.split(/(?<=\n)/) : [])
  const a = split(before), b = split(after)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const shown = (l) => l.replace(/\r?\n$/, '')
  const mark = (sign) => (l) => (shown(l) ? `${sign} ${shown(l)}` : sign) // a blank line is the bare sign
  return [
    ...a.slice(head, a.length - tail).map(mark('-')),
    ...b.slice(head, b.length - tail).map(mark('+')),
  ]
}

/**
 * Write `p.after` only if the file is still what the preview was computed from: the
 * human may have edited it while the question was open. A file that changed (or
 * appeared, or went away) is not written — `declined` with `changed: true`, so the run
 * says so instead of overwriting what they just typed.
 */
function writeUnchanged(p) {
  // #498 — a proposal may name why its file must not be written (`guard`, a link) and how to write it (`write`, atomically).
  // #523: asked first — a file that cannot be read as a file (a link to a directory) is refused by name, not "changed on disk"
  // #653 — and a target whose real path leaves the repository (a link, an `.gitignore` that is a link to
  // an rc file): `p.root` the project root, `p.userPath` a path the user typed (--config)
  const refused = p.guard?.() ?? writeRefusal(p)
  if (refused) return { ...p, outcome: 'refused', refused } // not a no from the human: dna would not write it, and says so
  let now
  try { now = fs.existsSync(p.abs) ? readProjectText(p.abs) : null } catch { now = undefined }
  if (now !== p.before) return { ...p, outcome: 'declined', changed: true }
  ;(p.write ?? ((abs, text) => writeFileSafe(p.root ?? null, abs, text, { userPath: !!p.userPath })))(p.abs, p.after)
  return { ...p, outcome: 'written' }
}

/**
 * Settle every proposal (see the header) in order and return one result per proposal:
 * `{ ...proposal, outcome }`. A proposal is
 *   `{ file, abs, before, after, summary, question, apply }`
 * — `file` the path shown (relative to the project), `before` the current content or
 * `null` (the file does not exist), `after` the content to write, or `null` when dna
 * cannot write the change safely and only prints it (`snippet` — see `apply`).
 * `log` prints a line; `ask` is the prompt (absent = not interactive).
 */
export async function settleProposals(proposals, { yes = false, ask = null, log = console.log } = {}) {
  const results = []
  for (const p of proposals) {
    if (p.after != null && p.before === p.after) { results.push({ ...p, outcome: 'up-to-date' }); continue }
    if (p.after == null) { results.push({ ...p, outcome: 'snippet' }); continue }
    if (yes) { results.push(writeUnchanged(p)); continue }
    if (!ask) { results.push({ ...p, outcome: 'proposed' }); continue }
    log(`  ${p.file} (${p.before == null ? 'create' : 'edit'}) — ${p.summary}:`)
    for (const l of changedLines(p.before, p.after)) log(`      ${l}`)
    const answer = await ask(`  ${p.question} [y/N] `)
    if (isYes(answer)) results.push(writeUnchanged(p))
    else results.push({ ...p, outcome: 'declined', eof: answer == null })
  }
  return results
}

/**
 * The lines for the proposals nobody was asked about (not an interactive terminal), or
 * that dna could not write safely: each change in full, and the command that applies
 * it. Empty when there are none.
 */
export function proposedReport(results) {
  const lines = []
  const unasked = results.filter((r) => r.outcome === 'proposed')
  if (unasked.length) {
    lines.push(`  not changed — ${unasked.length} proposed change${unasked.length === 1 ? '' : 's'} outside .dna/ (not an interactive terminal, so dna did not ask; nothing outside .dna/ is changed without a yes):`)
    for (const r of unasked) {
      lines.push(`    ${r.file} (${r.before == null ? 'create' : 'edit'}) — ${r.summary}:`)
      for (const l of changedLines(r.before, r.after)) lines.push(`        ${l}`)
      lines.push(`      apply: ${r.apply}`)
    }
    lines.push('    (each `apply:` makes that one change. In a terminal `dna start` asks once per file. `dna start --force --yes` re-extracts the identity and makes every change `dna start` proposes, these included)')
  }
  for (const r of results.filter((x) => x.outcome === 'snippet')) {
    lines.push(`  not changed — ${r.file}: ${r.summary}; dna cannot add it without rewriting the file's own formatting. Add it by hand:`)
    for (const l of r.snippet) lines.push(`        ${l}`)
  }
  return lines
}
