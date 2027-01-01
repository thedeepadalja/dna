/**
 * Issue #694 — `learned` is dna's default engine. A test about the OLD engine's behaviour pins it:
 * in process with `setEngine('old')` (core/engine.mjs), and for a dna it runs as a child with
 * `--engine=old` on each command that takes the flag (`oldEngine(args)`). A config the test writes
 * pins it with `"engine": "old"` (needed where dna runs from a git hook, which passes no flag).
 */
import fs from 'node:fs'
import path from 'node:path'

const TAKES_ENGINE = new Set(['check', 'start', 'doctor', 'resolve', 'mcp'])
/** `args` with `--engine=old` added right after the command when it takes `--engine` and none is
 *  given (after the command, so a test about the LAST argument still has it last). */
export const oldEngine = (args) => (TAKES_ENGINE.has(args[0]) && !args.some((a) => String(a).startsWith('--engine')) ? [args[0], '--engine=old', ...args.slice(1)] : args)

/** Write `"engine": "old"` into the project's ds-lint config (made by `dna start`, or none yet), first
 *  among its keys, the rest as they were: for a dna a git hook runs, which passes no flag. */
export function pinOldConfig(root, file = 'ds-lint.config.json') {
  const p = path.join(root, file)
  const c = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {}
  fs.writeFileSync(p, `${JSON.stringify({ engine: 'old', ...c })}\n`)
}
