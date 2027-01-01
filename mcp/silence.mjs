/**
 * dna's core library calls (runLint/runInventory/...) are shared with the `dna` CLI
 * and print human-readable progress — that's correct for a terminal, but fatal over
 * MCP's stdio transport, where stdout IS the JSON-RPC channel: any interleaved
 * plain-text line corrupts the protocol stream for every tool call, not just this one.
 *
 * Rather than fork the core functions into a printing CLI copy and a silent library
 * copy (two implementations that could drift), tool handlers call the exact same
 * runLint/runInventory the CLI uses, wrapped in `silently()`, which discards the
 * output those functions print for THIS call only.
 *
 * Issue #326 — how: the core functions print through `dnaLog` (core/output.mjs), and
 * `silently()` runs `fn` with a sink that drops each line, keyed on the call's async
 * context. Until #326 it replaced the global `console.log` and put it back afterwards,
 * which also dropped the project's own `console.log` (a theme config, a timer it starts)
 * and, with overlapping calls, could leave `console.log` replaced for the rest of the
 * server's life. `console.log` is no longer touched here: project output goes to stderr
 * (`reserveStdoutForProtocol`, mcp/server.mjs), whatever calls are running.
 *
 * `dna check`/`dna inventory` run from the CLI are completely unaffected — this only
 * wraps calls made from within this MCP server process.
 */
import { withOutputSink } from '../core/output.mjs'

const discard = () => {}

/**
 * @template T
 * @param {() => Promise<T> | T} fn
 * @returns {Promise<T>}
 */
export async function silently(fn) {
  return await withOutputSink(discard, fn)
}
