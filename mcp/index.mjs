/**
 * Entry point for dna's standalone MCP server. Registers every tool group, then
 * starts the stdio server. Called by `bin/dna.mjs`'s `mcp` subcommand.
 */
import { registerMCPToolGroup, getAllToolGroups } from './registry.mjs'
import { startMCPServer } from './server.mjs'
import { checkToolGroup } from './tools/check-tools.mjs'
import { inventoryToolGroup } from './tools/inventory-tools.mjs'
import { similarToolGroup } from './tools/similar-tools.mjs'
import { startToolGroup } from './tools/start-tools.mjs'
import { resolveToolGroup } from './tools/resolve-tools.mjs'
import { doctorToolGroup } from './tools/doctor-tools.mjs'
import { reloadThemeConfigOnEdit, loadThemeConfigInItsRoot } from '../core/index.mjs'

registerMCPToolGroup(checkToolGroup)
registerMCPToolGroup(inventoryToolGroup)
registerMCPToolGroup(similarToolGroup)
registerMCPToolGroup(startToolGroup)
registerMCPToolGroup(resolveToolGroup)
registerMCPToolGroup(doctorToolGroup)

/**
 * @param {Object} [opts]
 * @param {string} [opts.cwd] - explicit project root, overrides MCP client roots / process.cwd()
 * @param {string} [opts.version]
 */
export async function runMCPServer({ cwd, version = '0.0.0' } = {}) {
  // Issue #261 — this process answers many calls; the CLI answers one. Node evaluates an
  // imported file once per process, so without this an edit to the project's theme config
  // was never seen by a running server. On only here: the one-shot CLI is untouched.
  reloadThemeConfigOnEdit(true)
  // Issue #448 — a theme config is project code, and one that reads a file by a relative path
  // reads it from the process's directory. A call's root that is not this server's directory
  // has its config loaded in a child process started there, never by changing this process's
  // directory (calls overlap).
  loadThemeConfigInItsRoot(true)
  await startMCPServer(getAllToolGroups(), version, cwd)
}
