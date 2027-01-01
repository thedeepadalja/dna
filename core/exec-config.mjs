/**
 * Issue #502 — dna runs the project's Tailwind config: it imports `tailwind.config.*` with a
 * native `import()` (core/source-tailwind-config.mjs `importConfig`), evaluates its theme functions in a worker
 * (core/theme-isolate.mjs), loads it in a child process for `dna mcp` (core/theme-config-process.mjs)
 * and asks the project's Tailwind, which loads it too (core/utility-classes.mjs). That is the
 * project's code running with the user's rights, so:
 *
 *   - the first time a process executes a config it says so, once per file, on STDERR
 *     (`dna: loading tailwind.config.ts (this runs the file's code)`) — stdout stays clean for
 *     `dna check --json` (#494) and the MCP protocol;
 *   - `--no-exec-config` (CLI: `check`, `start`, `doctor`, `resolve`, `mcp`; MCP tools:
 *     `execConfig: false`) turns execution off. Nothing then imports the config, in dna's thread,
 *     in the worker or in a child process: the gate is the entry (`loadTokenConfig`,
 *     `runUtilityChecks`, `askTailwindClasses`), which is the only way any of them is reached.
 *     The theme is named `not loaded (exec disabled)`; every other token source is read as before.
 *
 * Issue #611 — the same gate stops `check:rendered` from starting the project's dev server
 * (render/rendered.mjs; `node_modules/.bin/vite` runs the Vite config and the app), and the
 * TypeScript lookup from importing the project's `typescript`: only dna's own install's copy is
 * used (core/ts-capability.mjs `getTypescript`, keyed on this same async-context choice).
 *
 * The default is process-wide (`setExecConfig`, set once by the CLI from its flag, or by `dna
 * mcp --no-exec-config`); an MCP call may choose for the length of that call only
 * (`withExecConfig`, keyed on the async context, so overlapping calls each get their own).
 *
 * Issue #710 — the process-wide `--no-exec-config` is a CEILING, not a default: a call may lower
 * execution (`execConfig: false` on a server that runs configs), never raise it. The ceiling is
 * held here, in `execConfigEnabled`, the one gate every execution path asks: a call's `true`
 * under it reads as `false`, whatever tool (present or future) set it and however (through
 * `withExecConfig` or not). A call that asked for `true` under the ceiling is told so in one
 * line (`EXEC_CONFIG_CEILING_NOTICE`), added to every MCP tool's result in one place
 * (mcp/server.mjs `noteExecConfigCeiling`).
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import path from 'node:path'

const scope = new AsyncLocalStorage()
let processDefault = true

/** The process-wide default: `false` once `--no-exec-config` was given. */
export function setExecConfig(on) { processDefault = on !== false }

/** #710 — whether the process may execute project config at all: `false` under `--no-exec-config`
 *  (the CLI flag, or `dna mcp --no-exec-config`). No call can raise it. */
export function execConfigCeiling() { return processDefault }

/** Whether a project config may be executed here: the current call's choice, else the default,
 *  never above the process-wide ceiling (#710). */
export function execConfigEnabled() {
  if (!processDefault) return false
  const s = scope.getStore()
  return s === undefined ? true : s
}

/** Run `fn` with config execution on/off for everything in its async context. `undefined` (an MCP
 *  call that gave no `execConfig`) leaves the process default in force. `true` under
 *  `--no-exec-config` does not run anything: `execConfigEnabled` holds the ceiling (#710). */
export function withExecConfig(on, fn) {
  return on === undefined ? fn() : scope.run(on !== false, fn)
}

/** The detail of a theme config dna was told not to execute. */
export const EXEC_DISABLED_DETAIL = 'not loaded (exec disabled) — dna was run with --no-exec-config (or execConfig: false), so it did not run this file; its theme is not read. Run without it to read the theme'

/** #710 — the one line a tool result gets when its call asked for `execConfig: true` on a server
 *  started with `--no-exec-config`. */
export const EXEC_CONFIG_CEILING_NOTICE = "dna mcp: this call's execConfig: true was not honoured — the server was started with --no-exec-config, a ceiling no call can raise, so nothing from the project's config was run (the result above is with execution off). To run it, restart the server without --no-exec-config, only for a repository you trust"

const announced = new Set()
/** Say, once per process per file, that `file` (absolute) is about to be executed. Stderr, never
 *  stdout. `root` makes the name root-relative. → true when the line was written now. */
export function announceConfigExecution(file, root) {
  if (announced.has(file)) return false
  announced.add(file)
  const name = root ? path.relative(root, file) || path.basename(file) : file
  try { process.stderr.write(`dna: loading ${name} (this runs the file's code)\n`) } catch { /* nowhere to write: nothing else to do */ }
  return true
}

/** The MCP tools' `execConfig` input (check, doctor, start preview, resolve). */
export const EXEC_CONFIG_DESCRIPTION = "Set false to run nothing from the project's Tailwind config: dna then never imports `tailwind.config.*` (not in its own thread, a worker or a child process), names the theme as \"not loaded (exec disabled)\" (a `config-load-error` entry whose detail says so), and reports the rules that need Tailwind's answer (unknown-utility, contradicting-utilities) as not run, imports no cn() helper, (dna_check) starts no dev server for render, and reads JS/TS with the typescript of dna's own install, never the project's (named in `typescript.notImported`). Every other token source is read as before. Omitted: the server's setting, which runs the config unless the server was started with `--no-exec-config`. That server flag is a ceiling: on such a server nothing from the project's config runs whatever this is set to, and a call that sets true is run with execution off and its result says so in one extra line. Running it prints `dna: loading <file> (this runs the file's code)` once per file on the server's stderr, never on the protocol stream."
