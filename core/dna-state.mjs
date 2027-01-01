/**
 * Issue #523 — the project's own state (`.dna/`, and `.dna/identity.yaml` in it) must live inside
 * the project, reached through at most 32 links (`core/inside-root.mjs`). A `.dna` that is a link
 * leading outside the project would have every ledger file written there, and the identity read
 * from there, when no config key moves them (#498 judges the keys a config supplies, not the
 * default). One answer for every reader and writer: a sentence, or `null`.
 */
import { linkProblem } from './inside-root.mjs'
import { fileKindProblem, kindFix, escapeName, repoTop } from './safe-read.mjs'
import { projectWriteProblem } from './safe-write.mjs'

import path from 'node:path'

export const LEDGER_LINK_FIX = 'replace that link with a regular file (a real `.dna` directory), then run the command again — dna writes its ledger through no link, and nothing into .git'
export const DNA_STATE_FIX = 'make .dna a real directory inside the project, then run the command again — dna reads and writes nothing through a link that leaves the project, and writes nothing through any link (#685)'
export const IDENTITY_LINK_FIX = 'replace .dna/identity.yaml with a regular file inside the project, then run the command again — dna reads and writes nothing through a link that leaves the project, and writes nothing through any link (#685)'

/** Why dna must not write one of the ledger files (`log.jsonl`, `decisions.jsonl`, `state.json`) where it
 *  would: a link in the path of the file it uses, whether the default under `.dna/` or a config key
 *  (`cfg.logFile` …, resolved against `ROOT` as `resolveLedgerPath` does). `null` when all are fine. */
export function ledgerLinkProblem(ROOT, cfg) {
  const dir = typeof cfg?.ledgerDir === 'string' && cfg.ledgerDir ? cfg.ledgerDir : '.dna'
  const files = [['log.jsonl', cfg?.logFile], ['decisions.jsonl', cfg?.decisionsFile], ['state.json', cfg?.stateFile]]
  for (const [name, given] of files) {
    const rel = typeof given === 'string' && given ? given : `${dir}/${name}`
    const problem = linkProblem(ROOT, path.resolve(ROOT, rel), rel)
    if (problem) return problem
    // #685 — a link that stays inside the project, or a place in .git, is refused too: every check
    // appends to the log, and a committed `.dna/log.jsonl -> ../.git/hooks/pre-commit` ran code
    const inside = projectWriteProblem(repoTop(ROOT), path.resolve(ROOT, rel))
    if (inside) return `${escapeName(rel)} ${inside.replace(/; not written$/, '')}`
  }
  return null
}

/** Why dna must not read or write the Figma dump of `screen` in the cache directory (default
 *  `.dna/figma`), or `null`. An ABSOLUTE `cacheDir` is honoured as given (#498's opt-out), and so is a
 *  relative one that leaves the project lexically (`../x`: written on purpose); a relative one inside
 *  the project is link-checked like the default. */
export function figmaDumpLinkProblem(ROOT, cfg, screen) {
  const dir = typeof cfg?.cacheDir === 'string' && cfg.cacheDir ? cfg.cacheDir : '.dna/figma'
  if (path.isAbsolute(dir)) return null
  const rel = path.join(dir, `${screen}.figma.json`)
  const lex = path.relative(path.resolve(ROOT), path.resolve(ROOT, rel))
  if (lex === '..' || lex.startsWith('..' + path.sep) || path.isAbsolute(lex)) return null
  return linkProblem(ROOT, rel, rel)
}

/** Why dna must not read or write `<root>/.dna` (or the identity file in it), or `null`. */
export function dnaStateProblem(root) {
  return dnaStateIssue(root)?.problem ?? null
}

/** Issue #543 (q) — `{ problem, fix }` for the first of `.dna` and `.dna/identity.yaml` that dna must
 *  not use, each with the fix that belongs to it; `null` when both are fine. */
export function dnaStateIssue(root) {
  const dir = linkProblem(root, '.dna', '.dna')
  if (dir) return { problem: dir, fix: DNA_STATE_FIX }
  const file = linkProblem(root, '.dna/identity.yaml', '.dna/identity.yaml')
  if (file) return { problem: file, fix: IDENTITY_LINK_FIX }
  // #685 — a link that stays inside the project, or a place in .git: dna writes .dna/ (the identity, the
  // ledger), and writes through no link — named here, before anything is read or written
  const top = repoTop(root)
  for (const [rel, fix] of [['.dna', DNA_STATE_FIX], ['.dna/identity.yaml', IDENTITY_LINK_FIX]]) {
    const inside = projectWriteProblem(top, path.resolve(root, rel))
    if (inside) return { problem: `${rel} ${inside.replace(/; not written$/, '')}`, fix }
  }
  // #613 — a FIFO, a device or an oversized file is never read (a FIFO hung the read)
  const kind = fileKindProblem(path.join(root, '.dna/identity.yaml'))
  return kind ? { problem: `.dna/identity.yaml is ${kind}`, fix: kindFix('.dna/identity.yaml') } : null
}

/** Issue #538 — the learned engine's usage counts (`core/usage.mjs`): `.dna/usage.json` passes the
 *  same checks as the identity — `.dna` itself, then the file — or this names why not (`null`: fine). */
export const USAGE_PATH = '.dna/usage.json'
export function usageLinkProblem(root) {
  return linkProblem(root, '.dna', '.dna') ?? linkProblem(root, USAGE_PATH, USAGE_PATH)
}
/** #613 — `.dna/usage.json` that is a FIFO, a device or over the cap: never read or written (a
 *  FIFO hung both), or `null`. */
export function usageKindProblem(root) {
  const kind = fileKindProblem(path.join(root, USAGE_PATH))
  return kind ? `${USAGE_PATH} is ${kind}` : null
}

/** #613 — the ledger files (`log.jsonl`, `decisions.jsonl`, `state.json`, wherever the config puts
 *  them, the user's --ledger-dir included) that are a FIFO, a device or a socket (a FIFO hung the read
 *  and the append), or a `state.json` over the cap: `{ problem, fix }`, or `null`. */
export function ledgerKindProblem(ROOT, cfg) {
  const dir = typeof cfg?.ledgerDir === 'string' && cfg.ledgerDir ? cfg.ledgerDir : '.dna'
  const files = [['log.jsonl', cfg?.logFile, Infinity], ['decisions.jsonl', cfg?.decisionsFile, Infinity], ['state.json', cfg?.stateFile, undefined]]
  for (const [name, given, max] of files) {
    const rel = typeof given === 'string' && given ? given : `${dir}/${name}`
    const kind = fileKindProblem(path.resolve(ROOT, rel), max)
    if (kind) return { problem: `${escapeName(rel)} is ${kind}`, fix: kindFix(escapeName(rel), max !== Infinity) } // #653: escaped
  }
  return null
}
