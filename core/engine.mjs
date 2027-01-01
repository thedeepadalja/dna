/**
 * Issue #544 (M3, ADR-0006 §7) — which engine judges a value: `learned` (core/judge.mjs: #540's
 * verdict; the default since #694) or `old` (the rules of core/rules.mjs, the default before #694,
 * still selectable and unchanged: `"engine": "old"` or `--engine=old`).
 *
 * Where the choice comes from, strongest first:
 *   1. one MCP call's `engine` input (`withEngine`, keyed on the async context like
 *      core/exec-config.mjs's `withExecConfig`, so overlapping calls each get their own);
 *   2. the process default the CLI sets from `--engine=<name>` (`setEngine`; `dna mcp --engine=…`
 *      sets the server's);
 *   3. `"engine"` in ds-lint.config.json (`loadConfig` validates it: a bad value is an
 *      `EngineError`, exit 1);
 *   4. `learned` (DEFAULT_ENGINE, #694).
 * Nothing here imports another dna module, so judge.mjs and lint.mjs can both use it.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

export const ENGINES = ['old', 'learned']
export const DEFAULT_ENGINE = 'learned'

const scope = new AsyncLocalStorage()
let processDefault // undefined = not given on the command line

/** `null` when `value` is an engine name, else the sentence naming what was given and what is allowed. */
export function engineProblem(value) {
  if (typeof value === 'string' && ENGINES.includes(value)) return null
  return `engine is ${JSON.stringify(value)}, which is not an engine — write one of ${ENGINES.map((v) => JSON.stringify(v)).join(', ')}`
}

/** The process-wide override (the CLI's `--engine`); `undefined` clears it. The value must be valid. */
export function setEngine(name) { processDefault = name }

/** The engine in force for a judgement: the call's, else the process's, else the config's, else `learned`. */
export function currentEngine(cfg) {
  return scope.getStore() ?? processDefault ?? (typeof cfg?.engine === 'string' && ENGINES.includes(cfg.engine) ? cfg.engine : DEFAULT_ENGINE)
}

/** Whether an engine was chosen at all (a call's `engine`, `--engine`, or `"engine"` in the config).
 *  `dna doctor` always names the engine, and says `(the default)` when none was chosen (#694). */
export function engineChosen(cfg) {
  return scope.getStore() !== undefined || processDefault !== undefined || (typeof cfg?.engine === 'string' && ENGINES.includes(cfg.engine))
}

/** Run `fn` with `name` as the engine for everything in its async context. `undefined` (an MCP call
 *  that gave no `engine`) leaves what is in force. */
export function withEngine(name, fn) {
  return name === undefined ? fn() : scope.run(name, fn)
}

/** The MCP tools' `engine` input (check, doctor, start preview, resolve). */
export const ENGINE_DESCRIPTION = 'Which engine judges values: "learned" (the default since 0.2.43, #694: one verdict against the project\'s learned system — declared and convention values are legal, a near miss is `off-system-near-miss`, any other value `unusual-value`, a convention that bypasses a declared token `raw-value` when the config turns it on (off by default, #697); ghost-tokens moves to dna_doctor) or "old" (the rules dna ran by default before; selectable and unchanged). Overrides the `engine` of ds-lint.config.json for this call. Anything else is an error ("status": "error"), nothing run. Omitted: the server\'s `--engine`, else the config\'s, else "learned".'
