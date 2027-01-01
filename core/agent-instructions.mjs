/**
 * agent-instructions — the "Option C" cooperation nudge from the MCP-vs-daemon
 * discussion (issue #61): `dna start` writes a short,
 * generic instruction block into the CONSUMER project's own CLAUDE.md/AGENTS.md so a
 * coding agent working there calls `dna_inventory`/`dna_similar` before creating a
 * component and `dna_check` after editing one — on its own initiative, no human step.
 *
 * Not a watcher, not a daemon, not an MCP push mechanism — a one-time (per `dna start`
 * / `dna start --force`) static write, safely re-writable via delimiter markers. The
 * pre-commit hook (`dna hook install`) remains the real enforcement backstop; this is
 * cooperation, not guarantee, and says so in its own wording.
 *
 * Issue #329 — `dna start` no longer writes it unasked: `planAgentInstructions` (below)
 * hands it the change, which it asks about in a terminal, makes with `--yes`, and
 * otherwise only prints with `dna agent-block` as the command that applies it.
 *
 * Wording here must stay project-agnostic (checked by `npm run check:generic`) — no
 * consumer names or paths, only the tool names themselves (which ARE the generic
 * vocabulary: dna_inventory/dna_similar/dna_check/dna mcp).
 */
import { readProjectText, repoTop } from './safe-read.mjs'
import { projectWriteProblem } from './safe-write.mjs'
import fsMod from 'node:fs'
import pathMod from 'node:path'
import { writeFileAtomic } from './atomic-write.mjs'
import { insideRoot, walkLinks, MAX_LINK_HOPS } from './inside-root.mjs'
import { agentInvocation } from './invocation.mjs'

export const MARKER_START = '<!-- dna:agent-instructions:start -->'
export const MARKER_END = '<!-- dna:agent-instructions:end -->'

/**
 * #687 — the block's commands are written as they run in this project (`dna`, `npx --no
 * @calibrate-ds/dna`, `yarn dna`: core/invocation.mjs `agentInvocation`): a bare `dna …` fails
 * where dna is a devDependency (it is not on PATH) and under Yarn Plug'n'Play. `dna mcp` names the
 * MCP server (a client's config), and stays as it is.
 */
export function agentInstructionsBlock(dna = 'dna') {
  return [
    MARKER_START,
    '## Design system conformance (@calibrate-ds/dna)',
    '',
    'This project tracks a design-system identity with `@calibrate-ds/dna`. If you are a',
    'coding agent editing this codebase and `dna mcp` is configured as an MCP server in',
    'your client, use its tools on your own initiative — no user step required:',
    '',
    '1. **Before creating a new component**, call `dna_inventory` and `dna_similar` to',
    '   check whether something equivalent already exists rather than reinventing it.',
    '2. **Before writing a raw value pulled from a design/frame** (a hardcoded colour or',
    `   length like \`#2E7D32\` or \`16px\`), call \`dna_resolve\` (or \`${dna} resolve <value>\`) to`,
    '   author with the project\'s token instead of a literal.',
    '   When the value is not a token, prefer the nearest token it names. If the spec',
    `   value is deliberate, record it with \`${dna} allow <axis> <value> --why "<reason>"\``,
    '   (the command is in the answer) and say so in the commit. The allow covers only',
    '   the files that use the value now (or `--in <file>`); elsewhere it stays a',
    '   finding. Add `--everywhere` only when the design makes it a value of the whole',
    '   app. Never swap a semantic colour (error, success) for an unrelated one just to',
    '   pass the check.',
    `   Allow a whole colour family (\`${dna} allow family <name>\`) only when the design`,
    '   really uses that family; never to make one value pass: it allows every shade.',
    '3. **After editing a design-relevant file** (styles, tokens, component markup),',
    '   call `dna_check` to verify the change did not drift from the recorded identity.',
    '4. **When dna says the identity is out of date** (you changed token values, the',
    `   theme config or a token file), run \`${dna} start --force\` and commit`,
    '   `.dna/identity.yaml` with your change, so the new values are the tokens.',
    '   Before committing, read the "would make legal" list it prints: values the',
    '   check flagged as off-system that the refresh would accept. Fix each mistake in',
    `   the code (then refresh again), or record a deliberate one with \`${dna} allow\`.`,
    '5. These tools only work if `dna mcp` is configured as an MCP server in your',
    "   client — if it isn't available, this convention is a no-op; see this package's",
    '   `dna mcp` documentation to configure it.',
    '',
    'This is a cooperation convention, not an enforcement mechanism — if a pre-commit',
    `hook (\`${dna} hook install\`) is installed, that remains the real backstop regardless`,
    'of whether an agent follows these steps.',
    MARKER_END,
  ].join('\n')
}

/**
 * Compute the next content for a convention file given its current content (or null if
 * the file doesn't exist yet). Never destroys existing content: a fresh file gets just
 * the block; an existing file without the block gets it appended after a blank-line
 * separator; an existing file that already has the block (delimiters present) gets
 * ONLY the delimited region replaced in place, byte-identical elsewhere — this is what
 * makes `dna start --force` idempotent instead of duplicating the section.
 */
/**
 * The one place that decides whether `content` already has a well-formed delimited
 * block — START present, END present, END after START. Not just `.includes()` on each
 * marker independently: a file where END appears before START (corrupted by a bad
 * merge, a hand-edit, anything) has both markers present but no real delimited region,
 * and must be treated as "no block" the same way an absent marker is — anything else is
 * two callers disagreeing about what counts as a block (design-law test 4 in this
 * package's CLAUDE.md). `withAgentInstructions` and `runAgentBlock` (below) both call
 * this instead of each re-deriving the condition, so they cannot drift apart.
 */
export function hasAgentBlock(content) {
  if (content == null) return false
  const startIdx = content.indexOf(MARKER_START)
  const endIdx = content.indexOf(MARKER_END)
  return startIdx !== -1 && endIdx !== -1 && endIdx > startIdx
}

export function withAgentInstructions(existingContent, dna = 'dna') {
  const block = agentInstructionsBlock(dna)
  if (existingContent == null) return block + '\n'

  const startIdx = existingContent.indexOf(MARKER_START)
  const endIdx = existingContent.indexOf(MARKER_END)
  if (hasAgentBlock(existingContent)) {
    const before = existingContent.slice(0, startIdx)
    const after = existingContent.slice(endIdx + MARKER_END.length)
    return before + block + after
  }

  const sep = existingContent.endsWith('\n') ? '' : '\n'
  const blankSep = existingContent.endsWith('\n\n') ? '' : '\n'
  return existingContent + sep + blankSep + block + '\n'
}

/**
 * Issue #498 — where dna may write `file` (root-relative: `CLAUDE.md` or `AGENTS.md`):
 * `{ target }` (the real file to write) or `{ problem }` (a sentence saying why not).
 * A `CLAUDE.md -> AGENTS.md` link, the common convention, is allowed when the link resolves to
 * a regular file INSIDE the project: the block is written into that real file and the link is
 * left as it is. Refused: a link whose target is outside the project, a dangling link, a link
 * to something that is not a regular file, and a path below a directory link that leads
 * outside — the write would land on a file the project does not own. A file that does not
 * exist yet is made in the project root, unless the root itself is reached through a link
 * that cannot be resolved.
 */
export function agentFileTarget(root, file, fs = fsMod, path = pathMod, what = 'the dna block') { // #683: `what` — how the refusals name what goes in (`.mcp.json`'s entry)
  const abs = path.join(root, file)
  let realRoot
  try { realRoot = fs.realpathSync(root) } catch { realRoot = path.resolve(root) }
  let exists = true
  let linked = false
  try { linked = fs.lstatSync(abs).isSymbolicLink() } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') exists = false
    else return { problem: `${file} could not be inspected (${e.code ?? e.message}), so dna did not write it` }
  }
  // #523 — links are counted by dna (`walkLinks`, at most 32), not left to the system: a chain of
  // 33 to 40 links is followed on Linux and refused on macOS, and a loop is named, not an ELOOP
  const walked = walkLinks(exists ? abs : path.dirname(abs), fs)
  if (walked.loop) return { problem: `${file} is a chain of more than ${MAX_LINK_HOPS} links, or a loop (dna stopped at ${walked.at}); dna writes no file through it — replace ${file} with a regular file` }
  if (walked.dangling) return { problem: `${file} is a link to a file that cannot be resolved (${walked.at} leads to ${walked.path}, which does not exist); dna writes no file through a dangling link — replace it with a regular file, or add ${what} to its target by hand` }
  let real
  try { real = fs.realpathSync(exists ? abs : path.dirname(abs)) } catch (e) {
    return { problem: `${file} is a link to a file that cannot be resolved (${e.code ?? e.message}); dna writes no file through a dangling link — replace it with a regular file, or add ${what} to its target by hand` }
  }
  if (!insideRoot(realRoot, real)) {
    return { problem: `${file} ${linked ? 'is a link' : 'is reached through a link'} to ${real}, outside the project; dna writes no file through a link that leaves the project — replace ${file} with a regular file, or add ${what} to ${real} by hand` }
  }
  // #685 — inside the project too: never through a link (CLAUDE.md -> .git/hooks/pre-commit, or ->
  // a source file), never into .git — the one rule of every project write (core/safe-write.mjs)
  const refused = projectWriteProblem(repoTop(root), pathMod.resolve(abs))
  // #685 (Lead decision) — the one link allowed: CLAUDE.md -> AGENTS.md (or the reverse), the common convention
  const peer = refused ? peerAgentFile(root, file) : null
  if (peer) return { target: peer }
  if (refused) return { problem: `${file} ${refused.replace(/; not written$/, '')} — replace ${file} with a regular file, or add ${what} to its target by hand` }
  if (!exists) return { target: abs }
  let st
  try { st = fs.statSync(real) } catch (e) { return { problem: `${file} could not be inspected (${e.code ?? e.message}), so dna did not write it` } }
  if (!st.isFile()) return { problem: `${file} is a link to something that is not a regular file (${real}); dna did not write it` }
  return { target: real }
}

const ROOT_AGENT_FILES = ['CLAUDE.md', 'AGENTS.md']
/** #685 (Lead decision) — the other root agent file (absolute) when `file` is a root agent file that is
 *  ONE link straight to it: the link's own text names the other root agent file, which is a regular
 *  file (not a link) at the project root, outside .git, with no link on the way to it. Else null:
 *  every other link stays refused (a chain, a link out of the project, a link into .git). */
function peerAgentFile(root, file) {
  if (!ROOT_AGENT_FILES.includes(file)) return null
  const other = ROOT_AGENT_FILES.find((f) => f !== file)
  const abs = pathMod.resolve(root, file)
  const peer = pathMod.resolve(root, other)
  try {
    if (!fsMod.lstatSync(abs).isSymbolicLink()) return null
    if (pathMod.resolve(pathMod.dirname(abs), fsMod.readlinkSync(abs)) !== peer) return null
    const st = fsMod.lstatSync(peer)
    if (!st.isFile() || st.isSymbolicLink()) return null
  } catch { return null }
  return projectWriteProblem(repoTop(root), peer) === null ? peer : null
}

/** Issue #498 — `agentFileTarget`'s problem sentence, or `null` when `file` may be written. */
export const agentFileProblem = (root, file, fs = fsMod, path = pathMod) => agentFileTarget(root, file, fs, path).problem ?? null

/**
 * Write the instruction block into the consumer project's convention file: append to
 * whichever of CLAUDE.md/AGENTS.md the project already has (CLAUDE.md preferred if
 * both exist, since it's the more broadly recognized name today); if neither exists,
 * create CLAUDE.md. Returns the path (relative to ROOT) that was written.
 */
export function writeAgentInstructions(ROOT, fs, path) {
  const plan = planAgentInstructions(ROOT, fs, path)
  const t = agentFileTarget(ROOT, plan.file, fs, path) // #498
  if (t.problem) throw new Error(t.problem)
  writeFileAtomic(t.target, plan.after, { root: ROOT }) // #498: a temporary file beside it, then a rename (into the real file when CLAUDE.md is an inside link); #653: contained
  return plan.file
}

/**
 * Issue #329 — what `writeAgentInstructions` would write, without writing it: the same
 * target choice and the same content, as `{ file, abs, before, after, hadBlock }`
 * (`before` is `null` when the file does not exist). `dna start` turns this into a
 * proposal the human accepts or declines (core/consent.mjs).
 */
export function planAgentInstructions(ROOT, fs = fsMod, path = pathMod, { pkgDir, opts } = {}) { // #687: `pkgDir`, `opts` for tests (agentInvocation)
  const claudePath = path.join(ROOT, 'CLAUDE.md')
  const agentsPath = path.join(ROOT, 'AGENTS.md')
  const target = fs.existsSync(claudePath) ? claudePath : fs.existsSync(agentsPath) ? agentsPath : claudePath
  // #523 — a CLAUDE.md that is a link to a directory (or anything not readable as a file) crashed
  // here with a raw EISDIR. The plan is still made, as for a missing file; `guard` names why it is
  // not written (agentFileTarget: "a link to something that is not a regular file")
  let before = null
  let unreadable = null
  try { before = fs.existsSync(target) ? readProjectText(target) : null } catch (e) { unreadable = `${path.relative(ROOT, target)} could not be read (${e.code ?? e.message}), so dna did not write it` }
  const file = path.relative(ROOT, target)
  // #498 — `guard` (why this file must not be written, or null) and `write` are what the consent
  // step (core/consent.mjs) uses for this proposal: no write through a link, and an atomic one
  return { file, abs: target, before, after: withAgentInstructions(before, agentInvocation(ROOT, pkgDir, opts)), hadBlock: hasAgentBlock(before), guard: () => agentFileProblem(ROOT, file, fs, path) ?? unreadable, write: (abs, text) => writeFileAtomic(agentFileTarget(ROOT, file, fs, path).target ?? abs, text, { root: ROOT }) }
}

/**
 * `dna agent-block` (issue #160) — a cheap, standalone way to restore the block from
 * `writeAgentInstructions` above without re-running `dna start` (no identity
 * re-extraction, no other writes). Reuses `withAgentInstructions` unchanged — same
 * target-file choice (CLAUDE.md preferred, AGENTS.md if that's the only one present,
 * else create CLAUDE.md), same insert-vs-replace-delimited-region behaviour.
 *
 * The one thing `writeAgentInstructions` doesn't do that this command needs: writing
 * NOTHING when the computed content is byte-identical to what's already on disk, and
 * reporting which of the three cases actually happened (`inserted` for a fresh file or
 * a file that gained the block for the first time, `replaced` for an existing delimited
 * region that changed, `up-to-date` for no write) — see CLAUDE.md's "destructive write"
 * section: this only ever touches the one convention file, and only writes when the
 * bytes actually change.
 *
 * Works with or without an identity present — the block's own wording never depends on
 * one (see agentInstructionsBlock above), and this command does no identity lookup at
 * all, so there's nothing to refuse over.
 */
export function runAgentBlock({ root = process.cwd(), pkgDir, opts } = {}) { // #687: `pkgDir`, `opts` for tests (agentInvocation)
  const claudePath = pathMod.join(root, 'CLAUDE.md')
  const agentsPath = pathMod.join(root, 'AGENTS.md')
  const target = fsMod.existsSync(claudePath) ? claudePath : fsMod.existsSync(agentsPath) ? agentsPath : claudePath
  const rel = pathMod.relative(root, target)

  let existing = null
  try {
    existing = fsMod.existsSync(target) ? readProjectText(target) : null
  } catch (e) {
    return { code: 1, status: 'error', message: `✗ could not read ${rel}: ${e.message}` }
  }

  const hadBlock = hasAgentBlock(existing)
  const next = withAgentInstructions(existing, agentInvocation(root, pkgDir, opts))

  if (existing !== null && next === existing) {
    return { code: 0, status: 'up-to-date', file: rel, message: `✓ ${rel} already up to date — dna agent-block region unchanged` }
  }

  // #498 — a symbolic link is not written through, and the write is a temporary file plus a rename
  const where = agentFileTarget(root, rel)
  if (where.problem) return { code: 1, status: 'error', message: `✗ ${where.problem} — nothing was written` }
  try {
    writeFileAtomic(where.target, next, { root })
  } catch (e) {
    return { code: 1, status: 'error', message: `✗ could not write ${rel}: ${e.message}` }
  }

  const status = hadBlock ? 'replaced' : 'inserted'
  const verb = hadBlock ? 'replaced the delimited region in' : existing === null ? 'created' : 'inserted the block into'
  return { code: 0, status, file: rel, message: `✓ ${verb} ${rel}` }
}
