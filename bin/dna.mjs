#!/usr/bin/env node
/**
 * dna — design-system conformance CLI.
 *
 *   dna check            diff-default gate: lint + cn (+ render/manifest when those
 *                        packages are installed and configured — lazily loaded,
 *                        degrades cleanly when absent)
 *   dna check --audit    whole repo
 *   dna check --only=lint,cn,render,manifest
 *   dna check --all-findings  print every lint finding (default: the first 1,000 errors
 *                        and 1,000 warnings, then a line saying how many more there are)
 *   dna check --fix      (#369) preview a rewrite of every finding with exactly one exact token
 *                        answer (unified diff, nothing written, exit 1 when anything would
 *                        change); asked in a terminal; `--fix --yes` writes (core/fix.mjs)
 *   dna check --config=<path>  read this ds-lint config instead of ds-lint.config.json —
 *                        an explicit path that doesn't exist fails loudly (exit 1, names
 *                        the path) rather than silently falling back to built-in defaults
 *   dna gen-manifest     regenerate structural manifests (figma module)
 *   dna figma diff       advisory, hermetic STRUCTURAL change detector: diff a fresh
 *                        --fresh=<dir> dump against the committed baseline dump and
 *                        report sections added/removed/reordered per screen (figma module)
 *   dna hook install [--config=path]  git pre-commit hook running `dna check` — the
 *                        given config path is threaded into the hook body's own
 *                        `--config` flag (#215), so the hook honors a non-default
 *                        ds-lint config on every commit too. Installs where git runs
 *                        hooks (#348): with `core.hooksPath` set it prints the one line
 *                        to add, and appends it as a marked block only with --force.
 *                        In a monorepo package (#418) it writes the package's own marked
 *                        block into the top's pre-commit file, with --force or a yes at
 *                        the prompt in a terminal; otherwise it prints the block. The top's
 *                        own check is the `(.)` block beside them
 *   dna init             set dna up in a project (#683): dna start (when there is no identity), the
 *                        pre-commit hook, the agent block and a .mcp.json "dna" entry; --dry-run, --json
 *   dna ledger copy      (#723) copy the decisions a config's old ledgerDir/decisionsFile ledger holds
 *                        into .dna/decisions.jsonl (a copy, never a move; core/old-ledger.mjs)
 *   dna agent-block      insert/refresh the dna agent-instruction block in this
 *                        project's CLAUDE.md/AGENTS.md (delimited region only — see
 *                        core/agent-instructions.mjs). Restores what `dna start` writes,
 *                        without re-extracting an identity.
 *   dna start            extract an identity from this codebase → .dna/identity.yaml; a
 *                        change to a file outside .dna/ (CLAUDE.md/AGENTS.md, .gitignore,
 *                        ds-lint.config.json) is asked about in a terminal and only
 *                        printed otherwise (#329, ADR-0002)
 *   dna start --yes / -y accept every such change without asking
 *   dna start --all      print every row of the lists the output otherwise caps at 8 (redefined
 *                        custom properties, the --force diff, tokenScopes' outside-scope list)
 *   dna resolve <value>  reverse-lookup: given a raw colour/length value, print the
 *                        identity token(s) for it (across all axes it matches), or an
 *                        honest "not a token" — then what it is near (#367: the palette
 *                        tokens within ΔE2000 nearMatch.colorDeltaE, the spacing/type steps
 *                        within nearMatch.lengthPx; core/near-match.mjs). The proactive
 *                        counterpart to `dna check` — author in the token vocabulary first
 *                        pass. Detector only.
 *   dna mcp [--cwd=dir]  standalone MCP server exposing check/inventory findings as
 *                        structured data to an MCP client (an AI IDE/chat). Detector
 *                        only — never writes source; see packages/dna/mcp/.
 *   dna <cmd> --cwd=dir  any project command (all of the above but mcp, plus shapes) run
 *                        exactly as if started in dir (#374): dna moves into dir first
 *   dna doctor [--json]  one-screen integration status: identity, identity tracked in
 *                        git, agent-instruction block, pre-commit hook, MCP config, CI
 *                        step, which `dna` runs. Read-only, advisory, exit 0 always.
 *
 * Isolation: runs in a bare directory with no config, no git, no network, no
 * credentials. Owns `.dna/` (unless the config redirects it). Outside it, only on the
 * human's say-so: `dna start` and `dna allow family` (a yes at the prompt, or `--yes`), `dna agent-block`,
 * `dna hook install`, `dna gen-manifest`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { guardOutputStreams } from '../core/output.mjs'
// #704 — every line dna writes, to stdout or stderr, is escaped at the stream: a repository's file
// name or value carrying ESC, BEL, CR or a bidi mark can no longer move the cursor, erase a line,
// set the terminal title or reorder the text (core/output.mjs). First, before anything prints.
guardOutputStreams()
const HELP = `dna — design-system conformance
  --config=path is a global flag, honored by every command below that reads the
  ds-lint config: check, doctor, hook install, start, init, inventory, similar,
  resolve, allow, ledger copy. An explicit path that doesn't exist fails loudly (exit 1, names the path)
  rather than silently falling back to built-in defaults. gen-manifest, figma diff,
  agent-block, mcp, and shapes do not read the ds-lint config and ignore it.
  --cwd=dir (or --cwd dir) runs a project command exactly as if it were started in
  dir: check, doctor, start, init, inventory, similar, resolve, allow, hook install,
  ledger copy, agent-block, gen-manifest, figma diff, shapes. A relative --config or --fresh
  path is read from dir, and so is everything else dna would read from the current
  directory. A dir that does not exist or is a file fails (exit 1, names it) and
  nothing runs. dna mcp has its own --cwd (below).
  dna check [--audit] [--base=ref] [--only=lint,cn,render,manifest,similar] [--all-findings] [--fix [--yes]] [--json] [--allow-empty] [--record] [--engine=old|learned] [--no-exec-config]
  dna check --allow-empty exit 0, not 2, when the run checked nothing. dna check exits 0 when it checked and
                          found no error (or a diff found nothing to check in what changed; changed files
                          it could not read are named with a ⚠), 1 for an error finding or a failure (a
                          config it cannot read, a bad flag, ...), and 2 when dna was expected to read
                          something and could not: no step checked anything, and lint examined 0 files or
                          0 declarations (--audit), or every step --only names checked nothing. 1
                          outranks 2, and 2 outranks 0. No identity yet is exit 0, with the seed message.
                          A pre-commit hook run (DNA_HOOK=1) always behaves as if --allow-empty were given.
                          figma diff, shapes, similar and inventory exit 2 the same way when they check
                          nothing (no manifest config or fresh dump; no dump; no TypeScript or no
                          inventory.dirs), and take --allow-empty too
  dna check --record      append this run's new trust-decisions to decisions.jsonl and advance state.json.
                          Without it a check writes no tracked file (#665), and says how many it did not record
  dna check --json        write the result as one JSON document to stdout ("schema": 1; every step's status,
                          the counts, every finding with its file, line, rule, severity, kind, value and
                          message, the skipped files and "exitCode"; README, "dna check --json"). The human
                          lines go to stderr. The exit code is the one dna check exits with. At most 1,000
                          lint findings of each severity unless --all-findings. Not with --fix
  dna check --fix         rewrite the findings with exactly one exact token answer: an arbitrary colour
                          class one palette token holds (bg-[#2f79da] -> bg-border-info, when your
                          Tailwind makes that class), and, with prefer-token on, a CSS colour value one
                          custom property holds (color: #2f79da -> color: var(--border-info)). Prints a
                          unified diff and writes nothing (exit 1 when anything would change); in a
                          terminal it then asks (default no). Every other such finding is listed once,
                          with why it was not rewritten (several holders, near only, a style object,
                          ignored, a compared or interpolated string, ...). The same findings the run
                          reports: changed lines (vs --base), or the whole repo with --audit. Needs the
                          lint step: --only without lint and --fix is refused
  dna check --fix --yes   (also -y) write the changes without asking: one atomic write per file, every
                          other byte kept; a file that changed since it was read is not written (named).
                          The fixed files are then checked again and what remains is listed
  dna gen-manifest [screen]
  dna figma diff --fresh=<dir> [screen] [--allow-empty]
  dna hook install [--force] [--strict] [--config=path]
                          --force replaces a pre-commit hook dna did not write, after copying it to
                          pre-commit.dna-backup-<timestamp> beside it (the path is printed).
                          --strict: the hook blocks a commit when dna is not installed; without it the
                          commit goes through with 'dna: not installed (run npm install) — commit not
                          checked'. The hook runs dna with DNA_HOOK=1: dna check then appends nothing to
                          decisions.jsonl or state.json (no dna check does: dna check --audit --record records them) and warns,
                          never blocking, when package.json pins another @calibrate-ds/dna version
                          in a package of a monorepo: adds the package's own marked block to the
                          pre-commit file git runs at the top (asked in a terminal, default no;
                          --force writes it; otherwise the block is printed and nothing is written);
                          the top's own check is then the "(.)" block (dna's whole-file hook there
                          becomes it in the same write). A hooks file other repositories also run
                          gets no line: dna names git config --local core.hooksPath .githooks
  dna init [--yes] [--dry-run] [--json] [--strict] [--no-exec-config]
                          set dna up in this project, each step through its own command: the identity
                          (dna start, with its questions — --yes / -y makes its changes; an identity
                          that exists is kept, and named when it is out of date), the pre-commit hook
                          (dna hook install; a hook dna did not write is never replaced: under
                          core.hooksPath dna's marked block is appended, asked or --yes, otherwise the
                          line to add is printed; --strict passes through), the agent block (dna
                          agent-block) and a "dna" entry in the project's .mcp.json (only when no
                          server there runs dna mcp; a file that does not parse is not rewritten, the
                          snippet is printed). Then one line per step: done, already set, or needs
                          you: <command>, and the files to commit. A step is done only when it works
                          on the next commit: the hook finds a dna to run (else the install command),
                          a file is in scope, dna mcp can start. A second run changes nothing.
                          --dry-run prints the plan and writes nothing; --json prints the summary as
                          one JSON document on stdout (the other lines go to stderr). Not in a git
                          repository, the hook step is "needs you: git init". Exit 0 unless a step
                          was refused or failed (1)
  dna agent-block
  dna ledger copy [--dry-run]
                          (#723) copy the decisions of the ledger a ds-lint config's old "ledgerDir" or
                          "decisionsFile" names (dna no longer reads a ledger there) into .dna/decisions.jsonl
                          (or the --ledger-dir one). A copy, never a move: the old file is left as it is.
                          Only a regular file inside the repository, reached through no link and not in
                          .git, is read; each line is read as every ledger line is (one JSON object with a
                          "type"), and one that is not is named and not copied. A decision already there
                          is not copied again. --dry-run says how many would be copied and writes nothing
  dna start [--force] [--all] [--yes] [--engine=old|learned] [--no-exec-config]
  dna start --all         print every row of each list this run would cut short ("… and N more")
  dna start --yes         (also -y) make every change outside .dna/ this run proposes — the starter
                          or inventory.dirs config change, the agent block in CLAUDE.md/AGENTS.md,
                          the .gitignore lines — without asking. Without it: asked once per file
                          (default no) when stdin and stdout are a terminal, otherwise only printed
                          with the command that applies each; the identity in .dna/ is always written
  dna resolve <value> [--engine=old|learned] [--no-exec-config]
  dna allow <type|spacing|font> <value> [--as <name>] --why "<reason>" [--in <path>]… [--everywhere]
  dna allow <radius|color> <value> --as <name> --why "<reason>" [--in <path>]… [--everywhere]   (--as is required here: these axes are keyed by name)
                          the value is legal only in the files recorded as the entry's \`in\`; elsewhere
                          it stays a finding that names where it is allowed. With no flag: the staged
                          files that use it; else the changed or untracked ones; else every file that
                          uses it (named on a line of its own). A use on a ds-lint-ignore line does not
                          count. --in <file or folder> (repeatable, inside the project) names the files
                          instead; --everywhere makes it legal in every file
  dna allow family <name> --why "<reason>" [--yes]
                          keep a Tailwind colour family (white, black, slate, blue, …): adds it to the
                          ds-lint config's rules["color-family-allowlist"].allowedFamilies (asked in a
                          terminal, default no; --yes / -y accepts; otherwise nothing is written and the
                          change is printed with its command), then writes .dna/identity.yaml's
                          families.allowed line with the reason (its REVIEW note goes), the decision
                          ledger line and, when provenanceSeed is configured, the seed line
  dna mcp [--cwd=dir] [--engine=old|learned] [--no-exec-config]
  dna doctor [--json] [--engine=old|learned] [--no-exec-config]
  dna inventory [--json] [--allow-empty]
  dna similar [--audit] [--base=ref] [--allow-empty]
  dna shapes [--json] [--allow-empty]
  dna help [command]      (also: dna --help, dna -h)
  dna --version           (also: dna -v) print the installed version
  --no-exec-config (check, start, doctor, resolve, mcp, inventory, similar, allow): dna can run five
  kinds of your project's code: the Tailwind config (tailwind.config.*), read for its theme; the
  files Tailwind 4 loads for an @config or @plugin in your stylesheet, when dna asks Tailwind which
  classes exist; your cn() helper ("cn": { "module": ... }); for check:rendered, your dev server
  (node_modules/.bin/vite) and the browser its chromePath names; and the project's typescript package, to parse JS/TS. The first time a process runs the Tailwind config, an @config/@plugin file or the cn() helper it prints "dna: loading <file> (this runs the file's code)" on stderr. With this
  flag nothing imports or runs any of them: the theme is named "not loaded (exec disabled)" (the
  theme config is not read at all), the rules that need Tailwind's answer (unknown-utility,
  contradicting-utilities, check --fix), check:cn and check:rendered are named as not run, JS/TS is
  read with the typescript of dna's own install (the project's is named, not imported), and every other token source (stylesheets, design token files) is read as before.
  A dna installed inside the project is under that project's control: for a repository you do not
  trust, run a global dna, or npx started outside the repository with --cwd: npx started inside it reads the
  repository's .npmrc, which can run its code (dna doctor warns about a dna installed in the project). The MCP
  tools take the same choice per call as execConfig: false; dna mcp --no-exec-config is a ceiling
  for the server: a call's execConfig: true then runs nothing, and its result says so.
  --engine=old|learned (check, start, doctor, resolve, mcp): which engine judges values. It overrides
  "engine" in the ds-lint config (default "learned" since 0.2.43; "old" keeps the rules dna ran by
  default before, unchanged); the MCP tools take it per call as engine. "learned" judges each value
  against the project's learned system: declared and convention values are legal, a near miss is
  off-system-near-miss, any other value unusual-value (warn), a convention that bypasses a declared
  token raw-value (off by default; rules."raw-value": "warn" opts in); ghost-tokens moves to doctor. A near miss blocks only as an arbitrary class or a stylesheet font-size (config
  rules."off-system-near-miss".block: confident, all, none), in a diff or the hook a value already
  in the file at the base warns, and a value .dna/usage.json records at least 7 times in 3 files warns. Anything else is named and the command exits 1.
  --ledger-dir=dir (check, similar, allow, start, doctor, mcp, ledger; or the environment variable
  DNA_LEDGER_DIR=dir, which the flag outranks): write the ledger (log.jsonl, decisions.jsonl,
  state.json) in dir, an absolute path, instead of where the ds-lint config puts it. This is the
  only way to keep the ledger outside the project: a repository file cannot send dna's writes
  outside the repository, and "ledger": { "allowOutside": true } in a ds-lint config is ignored
  (named on stderr). Neither dir nor a ledger file in it may be a link, or anything but a
  directory and regular files; it is named and the command exits 1, nothing written.
  Every command also takes --help / -h: prints that command's usage line(s) from this
  text and exits 0 before anything runs (no files written, no processes spawned).
  --version after a command does the same with the version (\`dna start --version\`
  prints it and runs nothing); -v means the version only as the first argument.
  A flag that takes no value (--audit, --all-findings, --fix, --all, --force, --json, --yes, --dry-run, --allow-empty, --no-exec-config, --everywhere) may also be
  written --flag=1 / --flag=true (on) or --flag=0 / --flag=false (off).
  A flag that takes a value (--base, --only, --config, --engine, --fresh, --cwd, --ledger-dir, --as, --why, --in) is written
  --flag=value or --flag value; with no value (last, empty, or followed by another --flag) it is
  named and the command exits 1. A value that itself starts with -- needs the = form (only
  --as / --why take it after a space, unless it is one of the command's own flags).`

// --- help + unknown-flag handling (#233) -------------------------------------------
// Runs BEFORE the core modules are even imported, so `--help` can never reach a command
// that writes (`start`, `hook install`, `allow`, ...). One source of truth: HELP above.
// Per-command usage is the HELP lines whose first word after `dna` is that command, so
// it cannot drift from the global text. For commands that read the ds-lint config, the
// global `--config` paragraph (also taken from HELP) is appended.
const COMMANDS = ['check', 'gen-manifest', 'figma', 'hook', 'agent-block', 'init', 'ledger', 'start', 'resolve', 'allow', 'mcp', 'doctor', 'inventory', 'similar', 'shapes']
const READS_CONFIG = ['check', 'doctor', 'hook', 'init', 'ledger', 'start', 'inventory', 'similar', 'resolve', 'allow']
// Issue #374 — the commands that work on a project take `--cwd=<dir>`: run as if started in
// <dir>. `mcp` has its own `--cwd` (the server's default project root), unchanged.
const TAKES_CWD = ['check', 'doctor', 'start', 'init', 'ledger', 'inventory', 'similar', 'resolve', 'allow', 'hook', 'agent-block', 'gen-manifest', 'figma', 'shapes']
function usageFor(command) {
  // validate BEFORE touching the text: the topic is user input, never a pattern
  if (!COMMANDS.includes(command) && command !== 'help') return null
  const all = HELP.split('\n')
  const isUsage = (l) => l.startsWith(`  dna ${command} `) || l === `  dna ${command}`
  // a usage line may continue on lines indented deeper than `  dna` (#329: `dna start --yes`)
  const lines = []
  let inUsage = false
  for (const l of all) {
    const continuation = /^ {4,}\S/.test(l)
    if (!continuation) inUsage = isUsage(l)
    if (inUsage) lines.push(l)
  }
  if (!lines.length) return null
  // the global paragraphs before the first usage line: `--config` (commands that read the
  // ds-lint config), then `--cwd` (#374, the project commands)
  const preamble = all.slice(1, all.findIndex((l) => l.startsWith('  dna ')))
  const cwdAt = preamble.findIndex((l) => l.startsWith('  --cwd='))
  if (READS_CONFIG.includes(command)) lines.push('', ...preamble.slice(0, cwdAt))
  if (TAKES_CWD.includes(command)) lines.push('', ...preamble.slice(cwdAt))
  return lines.join('\n')
}
// Flags each command understands (`--config` is the documented global flag, accepted
// everywhere). Only `--`-prefixed tokens are treated as flags: a single-dash token is a
// positional value (`dna resolve -4px`, a negative length), never a flag — the one
// exception is `-h`, which means help.
// (`-v`, the version, is the other — and only as the FIRST argument; see below.)
const KNOWN_FLAGS = {
  check: ['record', 'audit', 'base', 'only', 'all-findings', 'fix', 'yes', 'json', 'allow-empty', 'no-exec-config', 'engine'], 'gen-manifest': [], figma: ['fresh', 'allow-empty'], hook: ['force', 'strict'],
  'agent-block': [], ledger: ['dry-run'], init: ['yes', 'dry-run', 'json', 'strict', 'no-exec-config'], start: ['force', 'all', 'yes', 'no-exec-config', 'engine'], resolve: ['no-exec-config', 'engine'], allow: ['as', 'why', 'yes', 'no-exec-config', 'in', 'everywhere'], mcp: ['cwd', 'no-exec-config', 'engine'],
  doctor: ['json', 'no-exec-config', 'engine'], inventory: ['json', 'allow-empty', 'no-exec-config'], similar: ['audit', 'base', 'allow-empty', 'no-exec-config'], shapes: ['json', 'allow-empty'],
}
for (const c of TAKES_CWD) KNOWN_FLAGS[c].push('cwd')
// Issue #653 — `--ledger-dir=<absolute dir>`: the user's own place for the ledger (the commands that write or read it)
const TAKES_LEDGER_DIR = ['check', 'similar', 'allow', 'start', 'doctor', 'mcp', 'ledger']
for (const c of TAKES_LEDGER_DIR) KNOWN_FLAGS[c].push('ledger-dir')
// Issue #352 — flags that take a value, per command (`--config` takes one everywhere). Each
// is written `--flag=value` or `--flag value`; the space form used to be dropped without a
// word (`dna check --base HEAD~1` diffed against HEAD and exited 0).
// `--as` / `--why` take free text, so a reason that itself starts with `--` (`--why --legacy
// path`) stays a value, as it always was (#233): only another flag of the same command ends
// them. Every other value flag (a ref, a path, a step list) is never a `--` token — git would
// read a `--` ref as an option.
const FREE_TEXT_FLAGS = new Set(['as', 'why'])
const VALUE_FLAGS = { check: ['base', 'only', 'engine'], similar: ['base'], figma: ['fresh'], mcp: ['cwd', 'engine'], allow: ['as', 'why', 'in'], start: ['engine'], resolve: ['engine'], doctor: ['engine'] }
for (const c of TAKES_CWD) (VALUE_FLAGS[c] ??= []).push('cwd')
for (const c of TAKES_LEDGER_DIR) (VALUE_FLAGS[c] ??= []).push('ledger-dir')
// The one shared reader of a command's arguments, so every command takes a flag's value
// and its positionals from the same place. Only `--` tokens are flags: a single-dash token
// is a positional (`dna resolve -4px`) and a value (`--why "-x"`). A flag's value is never
// a positional, so `dna resolve --config cfg.json 8px` resolves `8px`. Returns
// `{ positional, values, missing, valueAt }` (`valueAt`: the indexes of the tokens taken as a
// flag's value): `missing` names every value flag that had no usable
// value — last, empty (`--base=`), or followed by another `--flag` — with what happened.
// An EMPTY `--config` (`--config=`, `--config ''`) is the one empty value that is passed on:
// it is a named failure of its own (`config file not found: (empty path)`, doctor's `rules`
// line, #261), documented and tested. A repeated flag keeps its first value, except `allow`, which has always kept the last.
const ALL_IN = Symbol('allIn')
function parseArgs(command, toks) {
  const valueFlags = new Set([...(VALUE_FLAGS[command] ?? []), 'config'])
  const knownHere = new Set([...(KNOWN_FLAGS[command] ?? []), 'config'])
  const positional = [], values = {}, missing = [], valueAt = new Set()
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]
    if (!t.startsWith('--')) { positional.push(t); continue }
    const eq = t.indexOf('=')
    const name = t.slice(2, eq < 0 ? undefined : eq)
    if (!valueFlags.has(name)) continue
    let value, why
    if (eq >= 0) { value = t.slice(eq + 1); if (value === '' && name !== 'config') why = `${t} has an empty value` }
    else if (i + 1 >= toks.length) why = `${t} is the last argument`
    else if (toks[i + 1].startsWith('--') && !(FREE_TEXT_FLAGS.has(name) && !knownHere.has(toks[i + 1].slice(2).split('=')[0]))) why = `${t} is followed by ${toks[i + 1].split('=')[0]}, not a value`
    else { value = toks[++i]; valueAt.add(i) }
    if (why === undefined && value === '' && name !== 'config') why = `${t} is followed by an empty argument`
    if (why !== undefined) { missing.push({ name, why }); continue }
    if (!(name in values) || command === 'allow') values[name] = value
    if (command === 'allow' && name === 'in') (values[ALL_IN] ??= []).push(value) // #692: --in repeats
  }
  return { positional, values, missing, valueAt }
}
// Issue #257 — every exit of this CLI goes through here. `process.exit()` does not wait
// for stdout/stderr: when either is a pipe or socket whose reader has not caught up (a
// parent process capturing the output, a CI log collector), whatever is still queued is
// DROPPED and the reader sees the output cut off mid-list with the right exit code — the
// product silently losing findings. So: queue an empty write behind everything already
// written to each stream, and exit only once both have been handed to the OS. A stream
// that is already closed or broken (`dna check | head`) calls back with an error straight
// away, which is not a reason to stay alive. `process.exit` is still what ends the
// process, so nothing left running (a timer, a child of the render check) can keep it open.
async function exitFlushed(code) {
  const flushed = (stream) => new Promise((resolve) => {
    if (stream.destroyed || stream.writableEnded) return resolve()
    stream.once('error', resolve)
    try { stream.write('', () => resolve()) } catch { resolve() }
  })
  await Promise.all([flushed(process.stdout), flushed(process.stderr)])
  process.exit(code)
}
// Issue #263 — flags that take no value. `--all-findings=1` used to be recognised by the
// unknown-flag scan (the name is known) and then not read by the command (which looked for
// the bare token), so the flag was dropped without a word — `dna start --force=true` did
// not force. A boolean flag now reads `=1`/`=true` as on and `=0`/`=false` as off; any
// other value is named on stderr and the flag is ignored, never silently.
const BOOLEAN_FLAGS = new Set(['record', 'audit', 'all-findings', 'all', 'force', 'json', 'yes', 'fix', 'allow-empty', 'no-exec-config', 'dry-run', 'everywhere'])
const BOOLEAN_ON = new Set(['1', 'true']), BOOLEAN_OFF = new Set(['0', 'false'])
// Issue #374 — why `--cwd <dir>` cannot be the directory a command runs in, or null when it can.
// A missing path and a file are each named, with the path as given and as resolved (a directory
// that cannot be entered is named where dna moves into it).
// The `--cwd` value as given, and as resolved when that differs — how every `--cwd` error names it.
function cwdWhere(dir) {
  const abs = path.resolve(dir)
  return abs === dir ? JSON.stringify(dir) : `${JSON.stringify(dir)} (${abs})`
}
function cwdProblem(dir) {
  const abs = path.resolve(dir)
  const where = cwdWhere(dir)
  let st
  try { st = fs.statSync(abs) } catch (e) {
    if (e.code === 'ENOENT') return `${where}: no such directory`
    if (e.code === 'ENOTDIR') return `${where}: no such directory (a part of the path is a file)`
    return `${where} cannot be read (${e.code ?? e.message})`
  }
  if (!st.isDirectory()) return `${where} is a file, not a directory`
  return null
}
const argv0 = process.argv.slice(2)
const isHelp = (a) => a === '--help' || a === '-h'
// Issue #263 — `dna --version` / `dna -v`: the package version, exit 0, before the core
// modules are imported (zero writes, like `--help`). After a command, `--version` wins the
// same way `--help` does and for the same reason — the alternative is running a command
// (`dna start --version`) the user did not mean to run. `-v` is the version only as the
// first argument: after a command a single-dash token stays a positional value, as it
// always was (`dna resolve -4px`). When both are given after a command, help wins.
const printVersion = async () => {
  console.log(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
  await exitFlushed(0)
}
if (argv0[0] === '--version' || argv0[0] === '-v' || (argv0[0] === 'help' && argv0.slice(1).includes('--version'))) await printVersion()
// `--help`/`-h` anywhere in the arguments wins, including where a positional value or a
// flag's value would go (`dna allow color --help`, `dna allow ... --why --help`):
// asking for help is never a legitimate value, and the alternative is running a
// command the user did not mean to run. There is no `--` escape for it.
if (argv0.length === 0 || isHelp(argv0[0]) || argv0[0] === 'help') {
  const topic = argv0[0] === 'help' ? argv0[1] : undefined
  const u = topic && !isHelp(topic) ? usageFor(topic) : null
  if (topic && !isHelp(topic) && !u) { console.error(`dna help: unknown command "${topic}"`); console.log(HELP); await exitFlushed(1) }
  console.log(u ?? HELP)
  await exitFlushed(0)
}
if (COMMANDS.includes(argv0[0]) && argv0.slice(1).some(isHelp)) {
  console.log(usageFor(argv0[0]))
  await exitFlushed(0)
}
if (COMMANDS.includes(argv0[0]) && argv0.slice(1).includes('--version')) await printVersion()
if (COMMANDS.includes(argv0[0])) {
  const known = new Set([...KNOWN_FLAGS[argv0[0]], 'config'])
  const toks = argv0.slice(1)
  const parsed = parseArgs(argv0[0], toks)
  const { missing, valueAt } = parsed
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]
    if (valueAt.has(i)) continue // a flag's value, even one that starts with `--` (`allow --why --legacy`)
    if (!t.startsWith('--') || t === '--') continue
    const name = t.slice(2).split('=')[0]
    if (!known.has(name)) console.error(`dna ${argv0[0]}: unknown flag ${t.split('=')[0]} — ignored (see \`dna ${argv0[0]} --help\`)`)
    else if (BOOLEAN_FLAGS.has(name) && t.includes('=')) {
      const v = t.slice(t.indexOf('=') + 1)
      if (!BOOLEAN_ON.has(v) && !BOOLEAN_OFF.has(v)) console.error(`dna ${argv0[0]}: flag --${name} takes no value — "${t}" ignored (write --${name}, or --${name}=1 / --${name}=true; see \`dna ${argv0[0]} --help\`)`)
    }
  }
  // Issue #352 — a value flag with no value is named and fails the run: a diff base or config
  // path the user meant to give must never quietly become the default (a CI job that diffs
  // against HEAD instead of its base passes for the wrong reason).
  for (const m of missing) console.error(`dna ${argv0[0]}: --${m.name} needs a value — ${m.why}. Write --${m.name}=<value> or --${m.name} <value> (a value that starts with -- needs the = form; see \`dna ${argv0[0]} --help\`)`)
  if (missing.length) await exitFlushed(1)
  // Issue #374 — `--cwd=<dir>`: the process moves into <dir> before any core module is loaded,
  // so the run is the run `cd <dir> && dna …` makes, byte for byte. Every command takes its
  // root from ROOT below, and what is not dna's own code follows too: a theme config that
  // reads a file by a relative path (it runs in this process, or in a worker sharing its
  // directory), a relative CHROME_PATH / PUPPETEER_EXECUTABLE_PATH, a relative PATH entry
  // doctor walks. A `--cwd` that names no directory is one named failure before anything
  // runs (nothing read, nothing written) — never a run in the shell's directory instead.
  if (TAKES_CWD.includes(argv0[0]) && parsed.values.cwd !== undefined) {
    const problem = cwdProblem(parsed.values.cwd)
    if (problem) { console.error(`dna ${argv0[0]}: --cwd ${problem} — nothing was run. Give --cwd the project's directory (--cwd=<dir>)`); await exitFlushed(1) }
    // #448 — a directory that cannot be entered (EACCES) is named like the errors above: the
    // path as given and as resolved, and the same hint.
    try { process.chdir(parsed.values.cwd) } catch (e) { console.error(`dna ${argv0[0]}: --cwd ${cwdWhere(parsed.values.cwd)} cannot be entered (${e.code ?? e.message}) — nothing was run. Give --cwd the project's directory (--cwd=<dir>)`); await exitFlushed(1) }
  }
  // A step name that is not a step selected nothing: `--only=lnt` ran no step, printed nothing
  // and exited 0 (a CI typo that always passed). Named, with the valid steps; nothing runs.
  if (argv0[0] === 'check' && parsed.values.only !== undefined) {
    const { onlyProblem, CLI_STEPS, CHECK_STEPS } = await import('../core/check-steps.mjs')
    // #662 — `similar` is a step of the human `dna check` (the hook's), not of the --json document
    const problem = onlyProblem(parsed.values.only.split(','), '--only', toks.reduce((v, a) => (a === '--json' || a === '--json=1' || a === '--json=true' ? true : a === '--json=0' || a === '--json=false' ? false : v), false) ? CHECK_STEPS : CLI_STEPS)
    if (problem) { console.error(`dna check: ${problem}`); await exitFlushed(1) }
  }
  // Issue #369 — `--fix` rewrites what the LINT step finds. With `--only` naming no lint step
  // there is nothing it could rewrite: refused, named, before anything runs (a guess either way
  // — running lint anyway, or a fix that silently does nothing — would not be what was asked).
  if (argv0[0] === 'check' && parsed.values.only !== undefined && !parsed.values.only.split(',').includes('lint')) {
    const on = (f) => toks.reduce((v, a) => (a === `--${f}` || a === `--${f}=1` || a === `--${f}=true` ? true : a === `--${f}=0` || a === `--${f}=false` ? false : v), false)
    if (on('fix')) { console.error(`dna check: --fix rewrites what the lint step finds, and --only=${parsed.values.only} runs no lint step — nothing was run. Add lint to --only, or leave out --fix`); await exitFlushed(1) }
  }
}

const { withParseCache } = await import('../core/parse-cache.mjs')
const { withTypescriptNoteOnce } = await import('../core/ts-capability.mjs')
const { runLint, runCheckCn, runInventory, runSimilar, runStart, runInit, runAllow, runResolve, formatResolve, runAgentBlock, runLedgerCopy, runHookInstall, hookVersionNotice, runDoctor, formatDoctor, isInteractive, ttyAsker, runFixes, FINDINGS_DISPLAY_CAP } = await import('../core/index.mjs')

const [cmd, ...rest] = process.argv.slice(2)
// A boolean flag is on when written bare or as `=1`/`=true` (see BOOLEAN_FLAGS above; the
// LAST spelling given wins, so `--force --force=0` is off).
const flags = { has: (f) => rest.reduce((on, a) => (a === f || (a.startsWith(f + '=') && BOOLEAN_ON.has(a.slice(f.length + 1))) ? true : a.startsWith(f + '=') && BOOLEAN_OFF.has(a.slice(f.length + 1)) ? false : on), false) }
// Issue #352 — flag values and positionals come from the one parser above (`--flag=value`
// and `--flag value` alike); a missing value already ended the run in the scan.
const parsed = parseArgs(cmd, rest)
const arg = (name) => parsed.values[name]
const positionals = parsed.positional
const AUDIT = flags.has('--audit')
const BASE = arg('base') || 'HEAD'
const ONLY = arg('only') ? new Set(arg('only').split(',')) : null
// undefined (not passed) is meaningful, distinct from any string — it means "use the
// default ds-lint.config.json, and it's fine if it's not there". Passing `arg('config')`
// straight through (rather than defaulting it here) preserves that distinction all the
// way to `loadConfig` (#214) — see core/lint.mjs's `loadConfig` doc comment.
const CONFIG_PATH = arg('config')
// The project root: the directory dna runs in — the one it was started in, or the one
// `--cwd` moved it to above (#374). Every command takes `root` from here.
const ROOT = process.cwd()
// #675 — dna from the project's node_modules is not on PATH: a printed command is written `npx dna …` (core/invocation.mjs)
const { installRunnableConsole, runnableDeep } = await import('../core/invocation.mjs')
installRunnableConsole(ROOT)
const want = (step) => !ONLY || ONLY.has(step)
// Issue #369 — `--fix` previews; `--fix --yes` (or `-y`) writes; at a terminal `--fix` asks.
const FIX = cmd === 'check' && flags.has('--fix')
const FIX_YES = FIX && (flags.has('--yes') || rest.includes('-y'))
if (cmd === 'check' && !FIX && (flags.has('--yes') || rest.includes('-y'))) console.error('dna check: --yes is read only with --fix (it writes the changes --fix previews) — ignored')
// Issue #500 — `--allow-empty`: a run that checked nothing exits 0 instead of 2 (core/exit-contract.mjs)
const { isHookEnv, checkRunExit, checkEmptyLine, commandEmptyLine, emptyExit, ALLOW_EMPTY_FLAG } = await import('../core/exit-contract.mjs')
const ALLOW_EMPTY = flags.has(ALLOW_EMPTY_FLAG)
// Issue #502 — `--no-exec-config`: nothing imports or runs the project's Tailwind config (core/exec-config.mjs)
if (flags.has('--no-exec-config')) (await import('../core/exec-config.mjs')).setExecConfig(false)
// Issue #653 — `--ledger-dir=<absolute dir>`: the ledger outside the project, only on the user's say-so
// (a repository file cannot send dna's writes there); it outranks DNA_LEDGER_DIR (core/safe-write.mjs)
if (arg('ledger-dir') !== undefined) (await import('../core/safe-write.mjs')).setUserLedgerDir(arg('ledger-dir'))
// Issue #544 — `--engine=old|learned`: which engine judges values, over the config's `engine` (core/engine.mjs; default learned since #694)
if (arg('engine') !== undefined) {
  const { engineProblem, setEngine } = await import('../core/engine.mjs')
  const problem = engineProblem(arg('engine'))
  if (problem) { console.error(`dna ${cmd}: --${problem} — nothing was run`); await exitFlushed(1) }
  setEngine(arg('engine'))
}

// a step backed by an optional package: load it if installed, skip quietly if not.
async function optional(pkg) {
  try { return await import(pkg) } catch { return null }
}

// steps return either a bare exit code or { code, status } — status 'no-identity' means
// NOTHING was verified, which must never fold into a green result.
const codeOf = (r) => (typeof r === 'number' ? r : r.code)
const statusOf = (r) => (typeof r === 'number' ? null : r.status)

// Issue #494 — `dna check --json`: the document `buildCheckDocument` builds (core/check-document.mjs),
// the same function the MCP `dna_check` tool calls, on stdout and nothing else there; the steps'
// human lines (and anything project code prints) go to stderr while it runs. The exit code is
// the document's `exitCode`, the code the human `dna check` exits with for the same inputs.
async function checkJson() {
  if (FIX) { console.error('dna check: --json reports what dna check finds, and --fix changes files — nothing was run. Leave out one of them (the --fix rewrites are in each finding\'s "fix" field)'); return 1 }
  const { buildCheckDocument, writeJsonDocument } = await import('../core/check-document.mjs')
  const { reserveStdout } = await import('../core/output.mjs')
  const out = reserveStdout()
  try {
    const doc = await buildCheckDocument({ root: ROOT, audit: AUDIT, base: BASE, configPath: CONFIG_PATH, only: ONLY ? [...ONLY] : undefined, onlyLabel: '--only', allFindings: flags.has('--all-findings'), allowEmpty: ALLOW_EMPTY || isHookEnv(), staged: isHookEnv() && !arg('base'), record: flags.has('--record') && !isHookEnv(), writeState: !isHookEnv() })
    writeJsonDocument(runnableDeep(doc, ROOT), (text) => out.protocol.write(text))
    return doc.exitCode
  } finally { out.restore() }
}

async function check() {
  if (flags.has('--json')) return checkJson()
  // #499 — `DNA_HOOK=1` is what the pre-commit hook `dna hook install` writes sets on its check
  const isHookRun = isHookEnv()
  if (isHookRun) { const w = hookVersionNotice(ROOT); if (w) console.error(w) }
  // #500 — the exit contract (core/exit-contract.mjs): the run's code is `checkRunExit` over
  // every step's result (1 > 2 > 0, never `Math.max`; 2 only when no step checked anything). A
  // hook run is an `--allow-empty` run: a commit is never blocked because there was nothing to check.
  const allowEmpty = ALLOW_EMPTY || isHookRun
  const stepRuns = [], failures = []
  let noIdentity = false
  const requested = (step) => ONLY?.has(step) === true
  const settle = (id, r) => { stepRuns.push({ id, result: r, requested: requested(id) }) }
  const outcome = () => checkRunExit(stepRuns, { failures, allowEmpty })
  const exitNow = () => outcome().code
  const run = async (id, fn) => { const r = await fn(); settle(id, r); if (statusOf(r) === 'no-identity') noIdentity = true; return r }
  let configNotFound = false, unreviewed = null, offGridTop = null, unreadClass = null, unreadStyling = null
  if (want('lint')) {
    const lintOpts = {
      root: ROOT, audit: AUDIT, base: BASE, configPath: CONFIG_PATH,
      // #257 — lint prints at most 1,000 findings per severity unless asked for all of
      // them; when it caps and stdout is piped, the "N more" line also goes to stderr.
      allFindings: flags.has('--all-findings'), capNoticeToStderr: !process.stdout.isTTY,
      // #499 — a run made by the pre-commit hook (DNA_HOOK=1) writes no decision ledger and no state
      stateOnly: !isHookRun && !flags.has('--record'),
      ledger: flags.has('--record') && !isHookRun, // #665: a check writes no tracked file; --record is the explicit way
      // #557 — a hook run judges the staged blobs against HEAD, not the working tree (ADR-0006 §4).
      // Review: not with `--fix`, which rewrites the working tree — its plan is made from the files it writes
      staged: isHookRun && !arg('base') && !FIX,
    }
    const r = await run('lint', () => runLint(FIX ? { ...lintOpts, fixes: true } : lintOpts))
    // #369 — `--fix`: settled right after the lint step, so the steps after it check what it
    // wrote. Nothing to change → nothing printed but the not-fixed list (when there is one).
    if (FIX && r.fixPlan) {
      const tty = !FIX_YES && isInteractive() ? ttyAsker() : null
      try {
        const again = ['dna', 'check', ...rest.filter((a) => a !== '-y' && !/^--yes(=|$)/.test(a)), '--yes'].map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ')
        const f = await runFixes({ root: ROOT, plan: r.fixPlan, yes: FIX_YES, ask: tty?.ask ?? null, again, cap: flags.has('--all-findings') ? Infinity : FINDINGS_DISPLAY_CAP, lintOpts, lint: runLint })
        // lint is the first step: its part of the exit code is now the re-check's, and a
        // change that would be made and was not (a preview, a no, a refused file) is exit 1
        if (f.recheck) settle('lint', f.recheck)
        if (f.unwritten) failures.push(1)
      } finally { tty?.close() }
    }
    // #225 — an explicit `--config` path that doesn't exist is a loud, named failure
    // `runLint` already prints once (`ConfigNotFoundError`, core/lint.mjs). Every
    // remaining step reads the SAME config path and would hit the SAME error, printing
    // the identical line again (cn's own `runCheckCn` catches it independently) — stop
    // here instead, so the message prints exactly once and the run doesn't keep going
    // against a config it already knows it cannot read.
    if (r.status === 'error' && typeof r.error === 'string' && r.error.startsWith('config file not found: ')) configNotFound = true
    if (r.configFailed) configNotFound = true // #356 — an invalid config, printed once by `runLint`
    unreviewed = r.unreviewedValues ?? null
    offGridTop = r.offGridTopValues ?? null
    unreadClass = r.unreadClassExpressions ?? null
    unreadStyling = r.unreadStyling ?? null
  }
  if (configNotFound) return exitNow()
  if (want('cn') && !noIdentity) await run('cn', () => runCheckCn({ root: ROOT, configPath: CONFIG_PATH }))
  // #662 — `similar` runs only when --only names it or a hook run asks for it (DNA_HOOK_SIMILAR=1):
  // a hook run reads the staged change, as lint does. A rebuild is a warning (the step passes);
  // `similar.block: true` makes it an error (the step fails, exit 1). A diff with nothing similar
  // reads is no gap (its own line says so).
  // the hook asks for it with DNA_HOOK_SIMILAR=1 (core/hook.mjs SIMILAR_ENV): a dna without the step
  // ignores the variable, so a newer dna's hook never fails a commit run by an older dna
  const hookSimilar = isHookRun && process.env.DNA_HOOK_SIMILAR === '1' && want('lint')
  if ((requested('similar') || hookSimilar) && !noIdentity) {
    await run('similar', async () => {
      const r = await runSimilar({ root: ROOT, audit: AUDIT, base: BASE, configPath: CONFIG_PATH, staged: isHookRun && !arg('base') })
      if (r?.status === 'findings') return { ...r, status: r.code ? 'fail' : 'pass' }
      if (r?.status === 'no-op' && !AUDIT && r.reason === 'no-subtrees') return { ...r, reason: 'no-changes' }
      return r
    })
  }
  if (want('render') && !noIdentity) {
    const render = await optional('../render/rendered.mjs')
    if (render) await run('render', () => render.runRendered({ root: ROOT, audit: AUDIT, base: BASE, requested: requested('render') }))
    else if (requested('render')) { console.error('✗ render module unavailable'); failures.push(1) }
  }
  if (want('manifest') && !noIdentity) {
    const figma = await optional('../figma/index.mjs')
    if (figma) await run('manifest', () => figma.runCheckManifest({ root: ROOT }))
    else if (requested('manifest')) { console.error('✗ figma module unavailable'); failures.push(1) }
  }
  // #282 — the unreviewed-values backlog: one closing line, after every step, whenever the
  // lint step found one (core/backlog.mjs). It is a pointer, not a finding: the exit code
  // and each step's own verdict above are untouched, and a project with none prints nothing.
  // #298 — and, when a few values cause most of the off-grid-spacing findings, which ones
  // (`offGridTopValues`, core/lint.mjs): one line, under the same terms, absent otherwise.
  if (offGridTop) console.log(`  ℹ ${offGridTop.summary}`)
  if (unreviewed) console.log(`  ℹ ${unreviewed.summary} — run \`dna doctor\` to see them`)
  // #473 — the class expressions dna saw and could not read: one line, under the same terms,
  // absent when every one was read (core/class-names.mjs `unreadClassSummary`)
  if (unreadClass) console.log(`  ℹ ${unreadClass.summary} — see \`dna doctor\``)
  // #587 — the CSS-in-JS styling dna found and does not read yet, counted per kind (core/dialects.mjs
  // `unreadSummary`): reported, not judged; absent when there is none
  if (unreadStyling) console.log(`  ℹ ${unreadStyling.summary} — reported, not judged; see \`dna doctor\``)
  // #500 — a step that checked nothing says so last, with the exit code it gives the run
  const ended = outcome()
  const closing = checkEmptyLine(ended, allowEmpty, ALLOW_EMPTY ? 'flag' : 'hook')
  if (closing) console.log(`  ${closing}`)
  return ended.code
}

async function genManifest() {
  const figma = await optional('../figma/index.mjs')
  if (!figma) { console.error('✗ gen-manifest needs the figma module'); return 1 }
  return figma.runGenManifest({ root: ROOT, screen: positionals[0] })
}

// `dna figma diff` — advisory, hermetic structural change detector (#146). Subcommand
// style mirrors `hook install`: `figma` is the group, `diff` the action. Baseline = the
// committed `<cacheDir>/<screen>.figma.json`; fresh = `--fresh=<dir>/<screen>.figma.json`.
async function figma() {
  const sub = positionals[0]
  if (sub !== 'diff') { console.error('usage: dna figma diff --fresh=<dir> [screen]'); return 1 }
  const mod = await optional('../figma/index.mjs')
  if (!mod) { console.error('✗ figma diff needs the figma module'); return 1 }
  const screen = positionals[1]
  // #500 — a diff that compared nothing exits 2 (0 with --allow-empty); runFigmaDiff says which
  const r = mod.runFigmaDiff({ root: ROOT, freshDir: arg('fresh'), screen, allowEmpty: ALLOW_EMPTY })
  if (r.status === 'no-op') console.error(`  ${commandEmptyLine('dna figma diff', ALLOW_EMPTY)}`)
  return codeOf(r)
}

// #500 — `dna similar` / `dna inventory` run on their own were asked for by name: with no
// TypeScript, or no inventory.dirs, they check nothing — exit 2 (0 with --allow-empty), the line
// saying so after the step's own "nothing to check" line. Every other outcome keeps its code.
const EXPLICIT_EMPTY_REASONS = new Set(['typescript-unavailable', 'no-inventory-dirs'])
function explicitExit(command, r) {
  if (r?.code || r?.status !== 'no-op' || !EXPLICIT_EMPTY_REASONS.has(r.reason)) return codeOf(r)
  ;(flags.has('--json') ? console.error : console.log)(`  ${commandEmptyLine(command, ALLOW_EMPTY)}`)
  return emptyExit(ALLOW_EMPTY)
}

// `dna hook install` lives in core/hook.mjs (`runHookInstall`, #348): the hooks directory is
// asked of git (`core.hooksPath`, a linked worktree), and doctor and `dna start` read the
// same answer.

// `dna mcp` is handled separately from the switch below: the MCP server holds the
// process open on its stdio transport (it only returns once the client disconnects),
// so it must never reach the unconditional `exitFlushed(exit)` the other commands
// share — that would kill the server the instant it finished connecting.
if (cmd === 'mcp') {
  const { runMCPServer } = await import('../mcp/index.mjs')
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  // #543 (r) — a --cwd that names no directory is named and exits 1, never a server whose every call answers no-identity
  const mcpCwd = arg('cwd')
  if (mcpCwd !== undefined) {
    const problem = cwdProblem(mcpCwd)
    if (problem) { console.error(`dna mcp: --cwd ${problem} — the server was not started. Give --cwd the project's directory (--cwd=<dir>)`); await exitFlushed(1) }
  }
  await runMCPServer({ cwd: mcpCwd, version: pkg.version })
} else {
  let exit = 0
  switch (cmd) {
    case 'check': exit = await withParseCache(() => withTypescriptNoteOnce(check)); break // #521: every step of the run shares one parse cache
    case 'gen-manifest': exit = await genManifest(); break
    case 'figma': exit = await figma(); break
    case 'inventory': exit = explicitExit('dna inventory', await runInventory({ root: ROOT, json: flags.has('--json'), configPath: CONFIG_PATH })); break
    case 'similar': exit = explicitExit('dna similar', await runSimilar({ root: ROOT, audit: AUDIT, base: BASE, configPath: CONFIG_PATH })); break
    case 'shapes': {
      const figma = await optional('../figma/index.mjs')
      exit = figma ? figma.runShapes({ root: ROOT, json: flags.has('--json'), allowEmpty: ALLOW_EMPTY }) : (console.error('✗ shapes needs the figma module'), 1)
      break
    }
    case 'hook': {
      if (positionals[0] !== 'install') { console.error('usage: dna hook install [--force] [--strict] [--config=path]'); exit = 1; break }
      // #418 / ADR-0002 — run in a monorepo package, the block for the top's hook is asked about
      // only when stdin and stdout are a terminal; otherwise it is printed, nothing written
      const force = flags.has('--force')
      const tty = !force && isInteractive() ? ttyAsker() : null
      try {
        exit = await runHookInstall({ root: ROOT, force, strict: flags.has('--strict'), configPath: CONFIG_PATH, ask: tty?.ask ?? null })
      } finally { tty?.close() }
      break
    }
    case 'agent-block': {
      const r = runAgentBlock({ root: ROOT })
      console.log(r.message)
      exit = codeOf(r)
      break
    }
    case 'ledger': {
      // #723 — copy a ledger the config's old ledger location names into the one dna reads (core/old-ledger.mjs)
      if (positionals[0] !== 'copy') { console.error('usage: dna ledger copy [--dry-run]'); exit = 1; break }
      const r = runLedgerCopy({ root: ROOT, configPath: CONFIG_PATH, dryRun: flags.has('--dry-run') })
      ;(r.code ? console.error : console.log)(r.message)
      exit = r.code
      break
    }
    case 'init': {
      // #683 — one command that sets dna up: start (asked as `dna start` asks), hook, agent block, .mcp.json.
      // --json: the summary is the one document on stdout, every other line on stderr, and nothing is asked
      const yes = flags.has('--yes') || rest.includes('-y')
      const json = flags.has('--json')
      const tty = !yes && !json && isInteractive() ? ttyAsker() : null
      const out = console.log
      if (json) console.log = console.error
      let r
      try {
        r = await runInit({ root: ROOT, configPath: CONFIG_PATH, yes, ask: tty?.ask ?? null, dryRun: flags.has('--dry-run'), strict: flags.has('--strict') })
      } finally { tty?.close(); console.log = out }
      if (json) process.stdout.write(`${JSON.stringify(runnableDeep({ schema: 1, dryRun: r.dryRun, steps: r.steps, commit: r.commit, exitCode: r.code }, ROOT), null, 2)}\n`)
      exit = r.code
      break
    }
    case 'start': {
      // Issue #329 / ADR-0002 — `--yes`/`-y` accepts every change outside .dna/; without it
      // the human is asked only when BOTH stdin and stdout are a terminal (a prompt nobody
      // can see or answer is never shown, and never waited on); otherwise nothing outside
      // .dna/ is written and each change is printed with the command that applies it.
      const yes = flags.has('--yes') || rest.includes('-y')
      const tty = !yes && isInteractive() ? ttyAsker() : null
      try {
        exit = codeOf(await runStart({ root: ROOT, force: flags.has('--force'), all: flags.has('--all'), configPath: CONFIG_PATH, yes, ask: tty?.ask ?? null }))
      } finally { tty?.close() }
      break
    }
    case 'doctor': {
      const result = await runDoctor({ root: ROOT, configPath: CONFIG_PATH })
      console.log(flags.has('--json') ? JSON.stringify(runnableDeep(result, ROOT), null, 2) : formatDoctor(result))
      exit = 0 // advisory — always exit 0, see core/doctor.mjs
      break
    }
    case 'resolve': {
      // A lookup, not a gate: a well-formed value that simply isn't a token is a valid
      // (exit 0) answer, printed WITHOUT a success framing for a non-match — only genuinely
      // malformed input is a usage error (exit 1). no-identity is the honest exit-0 state.
      const value = positionals[0]
      const result = await runResolve({ root: ROOT, value, configPath: CONFIG_PATH })
      console.log(formatResolve(result))
      exit = result.status === 'invalid' || result.status === 'error' ? 1 : 0
      break
    }
    case 'allow': {
      // `--as` / `--why` take free text ("section rhythm, intentional outlier from the 4px
      // grid"): `--why "..."` or `--why="..."`, read by the shared parser (#352).
      // Issue #360 / ADR-0002 — `dna allow family` changes the ds-lint config, a file outside
      // .dna/: asked when stdin and stdout are a terminal, `--yes`/`-y` accepts, otherwise
      // nothing is written and the change is printed. No other axis writes outside .dna/.
      const family = positionals[0] === 'family'
      const yes = flags.has('--yes') || positionals.slice(2).includes('-y')
      if (yes && !family) console.error('dna allow: --yes is read only by `dna allow family` (the one axis that changes a file outside .dna/) — ignored')
      const tty = family && !yes && isInteractive() ? ttyAsker() : null
      try {
        const r = await runAllow({ root: ROOT, axis: positionals[0], valueArg: positionals[1], as: arg('as'), why: arg('why'), configPath: CONFIG_PATH, yes: family && yes, ask: tty?.ask ?? null, inPaths: parsed.values[ALL_IN] ?? [], everywhere: flags.has('--everywhere') }) // #692
        console.log(r.message)
        exit = codeOf(r)
      } finally { tty?.close() }
      break
    }
    default: console.log(HELP); exit = cmd ? 1 : 0
  }
  await exitFlushed(exit)
}
